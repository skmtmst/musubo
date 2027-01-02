import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../../worker-env.js';
import { createTestD1, insertFriend, type SqliteD1 } from '../../test-utils/d1-sqlite.js';

const line = vi.hoisted(() => ({ broadcasts: [] as unknown[][] }));

vi.mock('@line-crm/line-sdk', () => ({
  LineClient: class {
    async broadcast(messages: unknown[]) {
      line.broadcasts.push(messages);
      return { requestId: 'request-1' };
    }
    async multicast() {}
    async pushMessage() {}
  },
}));

// 予約した配信を変える本人確認は、この試験の対象外として通す。
vi.mock('../../lib/step-up.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/step-up.js')>(),
  sensitiveStepUpSatisfied: async () => true,
}));

const { processScheduledBroadcasts, processQueuedBroadcasts } = await import('./broadcast.js');
const { holdLimitedBroadcast } = await import('./broadcast-delivery-limit.js');
const { getBroadcastById } = await import('@line-crm/db');
const { broadcasts } = await import('../../routes/broadcasts.js');

const NOW = '2026-09-16T00:00:00.000Z';
const SCHEDULED_AT = '2026-09-16T03:00:00.000Z';
const CONTENT = '店舗={{var.shop_name}}';
const CREATED_ID = '00000000-0000-4000-8000-000000000001';
const DRAFT_ID = '00000000-0000-4000-8000-000000000002';

type Route = 'create' | 'edit' | 'send';

function app(db: D1Database) {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.env = { DB: db, WORKER_URL: 'https://worker.example' } as Env['Bindings'];
    c.set('staff', { id: 'owner-1', name: 'Owner', role: 'owner', readOnly: false });
    await next();
  });
  instance.route('/', broadcasts);
  return instance;
}

function json(method: string, body: unknown, headers: Record<string, string> = {}) {
  return { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) };
}

function seed(store: SqliteD1): void {
  store.raw.prepare(`
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active)
    VALUES ('account-a', 'channel-a', '店舗A', 'token-a', 'secret', 1)
  `).run();
  store.raw.prepare(`
    INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version)
    VALUES ('var-shop', 'account-a', '店舗名', 'shop_name', 'text', '予約時の店名', 3)
  `).run();
  insertFriend(store.raw, 'friend-1', { line_account_id: 'account-a' });
}

function seedDraft(store: SqliteD1, id: string): void {
  store.raw.prepare(`
    INSERT INTO broadcasts (id, title, message_type, message_content, target_type, status, line_account_id, track_links)
    VALUES (?, '案内', 'text', ?, 'all', 'draft', 'account-a', 0)
  `).run(id, CONTENT);
}

/** 経路ごとに予約する。作るときは新しい配信のIDを返す。 */
async function reserve(db: D1Database, store: SqliteD1, route: Route): Promise<{ status: number; id: string; body: unknown }> {
  if (route === 'create') {
    const res = await app(db).request('/api/broadcasts', json('POST', {
      title: '案内', messageType: 'text', messageContent: CONTENT, targetType: 'all',
      lineAccountId: 'account-a', trackLinks: false, scheduledAt: SCHEDULED_AT,
    }, { 'Idempotency-Key': CREATED_ID }));
    return { status: res.status, id: CREATED_ID, body: await res.json().catch(() => null) };
  }
  seedDraft(store, `broadcast-${route}`);
  const id = `broadcast-${route}`;
  if (route === 'edit') {
    const res = await app(db).request(`/api/broadcasts/${id}`, json('PUT', {
      scheduledAt: SCHEDULED_AT, expectedVersion: 1,
    }));
    return { status: res.status, id, body: await res.json().catch(() => null) };
  }
  const res = await app(db).request(`/api/broadcasts/${id}/send`, json('POST', {
    expectedVersion: 1, confirmedRecipientCount: 1, scheduledAt: SCHEDULED_AT,
  }, { 'X-Confirm-Irreversible': 'broadcast-send' }));
  return { status: res.status, id, body: await res.json().catch(() => null) };
}

function row(store: SqliteD1, id: string) {
  return store.raw.prepare(`
    SELECT status, scheduled_at, common_var_snapshot, common_var_snapshot_at FROM broadcasts WHERE id = ?
  `).get(id) as {
    status: string; scheduled_at: string | null;
    common_var_snapshot: string | null; common_var_snapshot_at: string | null;
  } | undefined;
}

/** batch の直前に別の更新を割り込ませる。 */
function racingDb(store: SqliteD1, interrupt: () => void): D1Database {
  let pending = true;
  return new Proxy(store.db, {
    get(target, property, receiver) {
      if (property === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          if (pending) { pending = false; interrupt(); }
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function sentText(): string | undefined {
  return (line.broadcasts.at(-1)?.[0] as { text?: string } | undefined)?.text;
}

/** 送信権を取った直後に、送信準備が最初に流す更新。失敗や停止をここで起こす。 */
const SEND_PREP_SQL = "UPDATE broadcasts SET status='sending' WHERE id=? AND status='sending' AND stopped_at IS NULL AND lock_version=?";

describe('予約配信の共通情報は予約したときの版で送る', () => {
  let store: SqliteD1;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
    line.broadcasts = [];
    store = createTestD1();
    seed(store);
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/quota')) return Response.json({ type: 'limited', value: 1000 });
      if (url.endsWith('/quota/consumption')) return Response.json({ totalUsage: 0 });
      return Response.json({});
    }));
  });

  afterEach(() => {
    store.raw.close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each<Route>(['create', 'edit', 'send'])('%s: 予約の保存と同時に版を固定し、あとで共通情報を変えても予約時の値で送る', async (route) => {
    const reserved = await reserve(store.db, store, route);
    expect(reserved.status).toBeLessThan(300);
    const saved = row(store, reserved.id)!;
    expect(saved).toMatchObject({ status: 'scheduled', common_var_snapshot_at: SCHEDULED_AT });
    expect(JSON.parse(saved.common_var_snapshot!)).toMatchObject({
      executionAt: SCHEDULED_AT,
      fixedAt: 'reservation',
      accounts: { 'account-a': { values: { shop_name: '予約時の店名' }, entries: [{ id: 'var-shop', version: 3 }] } },
    });

    store.raw.prepare(`UPDATE common_vars SET value = '予約後の店名', version = 4 WHERE id = 'var-shop'`).run();
    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    await processScheduledBroadcasts(store.db, {} as never);

    expect(sentText()).toBe('店舗=予約時の店名');
    const sent = row(store, reserved.id)!;
    expect(sent.status).toBe('sent');
    const started = JSON.parse(sent.common_var_snapshot!);
    expect(started.fixedAt).toBeUndefined();
    expect(started.accounts['account-a'].entries).toEqual([expect.objectContaining({ version: 3 })]);
  });

  it.each<Route>(['create', 'edit', 'send'])('%s: 固定の確認が保存の直前に落ちたら409を返し予約も固定も残らない', async (route) => {
    const db = racingDb(store, () => {
      store.raw.prepare(`UPDATE common_vars SET version = 9 WHERE id = 'var-shop'`).run();
    });
    const reserved = await reserve(db, store, route);
    expect(reserved.status).toBe(409);
    expect(reserved.body).toMatchObject({
      success: false,
      code: 'COMMON_VAR_VERSION_CONFLICT',
      error: '共通情報がほかの人に変えられました。確かめ直してください。',
    });
    const saved = row(store, route === 'create' ? CREATED_ID : reserved.id);
    if (route === 'create') {
      expect(saved).toBeUndefined();
    } else {
      expect(saved).toEqual({ status: 'draft', scheduled_at: null, common_var_snapshot: null, common_var_snapshot_at: null });
    }
  });

  it.each<Exclude<Route, 'create'>>(['edit', 'send'])('%s: 予約の保存が競合で落ちたら固定も残らない', async (route) => {
    const db = racingDb(store, () => {
      store.raw.prepare(`UPDATE broadcasts SET lock_version = 7 WHERE id = ?`).run(`broadcast-${route}`);
    });
    const reserved = await reserve(db, store, route);
    expect(reserved.status).toBe(409);
    expect(row(store, reserved.id)).toEqual({
      status: 'draft', scheduled_at: null, common_var_snapshot: null, common_var_snapshot_at: null,
    });
  });

  it.each<Route>(['create', 'edit', 'send'])('%s: 予約の日時に使えない共通情報なら予約しない', async (route) => {
    store.raw.prepare(`UPDATE common_vars SET valid_until = '2026-09-16T02:00:00.000Z' WHERE id = 'var-shop'`).run();
    const reserved = await reserve(store.db, store, route);
    expect(reserved.status).toBe(409);
    const saved = row(store, reserved.id);
    if (route === 'create') expect(saved).toBeUndefined();
    else expect(saved).toEqual({ status: 'draft', scheduled_at: null, common_var_snapshot: null, common_var_snapshot_at: null });
  });

  it('予約のあとで共通情報を止めたら、予約時の値でも送らず理由を残す', async () => {
    const reserved = await reserve(store.db, store, 'edit');
    expect(reserved.status).toBe(200);
    store.raw.prepare(`UPDATE common_vars SET status = 'stopped' WHERE id = 'var-shop'`).run();
    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    await processScheduledBroadcasts(store.db, {} as never);

    expect(line.broadcasts).toHaveLength(0);
    expect(row(store, reserved.id)).toEqual({
      status: 'draft', scheduled_at: null, common_var_snapshot: null, common_var_snapshot_at: null,
    });
    expect(store.raw.prepare(`
      SELECT var_key, reason, execution_at FROM common_var_resolution_failures WHERE source_id = ?
    `).all(reserved.id)).toEqual([{ var_key: 'shop_name', reason: 'stopped', execution_at: SCHEDULED_AT }]);
  });

  it('予約のあとで差し込み名が差し替えられた分は、送り始めの値で足して送る', async () => {
    const reserved = await reserve(store.db, store, 'edit');
    store.raw.prepare(`
      INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version)
      VALUES ('var-new', 'account-a', '新しい店名', 'shop_title', 'text', '差し替え後の店名', 1)
    `).run();
    store.raw.prepare(`UPDATE common_vars SET archived_at = '2026-09-16T01:00:00.000Z' WHERE id = 'var-shop'`).run();
    store.raw.prepare(`UPDATE broadcasts SET message_content = '店舗={{var.shop_title}}' WHERE id = ?`).run(reserved.id);
    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    await processScheduledBroadcasts(store.db, {} as never);

    expect(sentText()).toBe('店舗=差し替え後の店名');
  });

  it('日時を決め直すと、その日時の予約として固定し直す', async () => {
    const reserved = await reserve(store.db, store, 'edit');
    store.raw.prepare(`UPDATE common_vars SET value = '決め直した店名', version = 4 WHERE id = 'var-shop'`).run();
    const moved = await app(store.db).request(`/api/broadcasts/${reserved.id}`, json('PUT', {
      scheduledAt: '2026-09-16T04:00:00.000Z', expectedVersion: 2,
    }));
    expect(moved.status).toBe(200);
    const saved = row(store, reserved.id)!;
    expect(saved.common_var_snapshot_at).toBe('2026-09-16T04:00:00.000Z');
    expect(JSON.parse(saved.common_var_snapshot!).accounts['account-a'].values.shop_name).toBe('決め直した店名');
  });

  it('日時を変えない保存では、予約時の固定を保つ', async () => {
    const reserved = await reserve(store.db, store, 'edit');
    const before = row(store, reserved.id)!.common_var_snapshot;
    store.raw.prepare(`UPDATE common_vars SET value = '保存後の店名', version = 4 WHERE id = 'var-shop'`).run();
    const renamed = await app(store.db).request(`/api/broadcasts/${reserved.id}`, json('PUT', {
      title: '名前だけ変える', messageContent: CONTENT, scheduledAt: SCHEDULED_AT, expectedVersion: 2,
    }));
    expect(renamed.status).toBe(200);
    expect(row(store, reserved.id)!.common_var_snapshot).toBe(before);
  });

  it.each([
    ['アカウントを止めている', () => {
      store.raw.prepare(`UPDATE line_accounts SET is_active = 0 WHERE id = 'account-a'`).run();
    }],
    ['統括を止めている', () => {
      store.raw.prepare(`INSERT INTO tenants (id, name, status) VALUES ('tenant-stopped', '統括', 'suspended')`).run();
      store.raw.prepare(`UPDATE line_accounts SET tenant_id = 'tenant-stopped' WHERE id = 'account-a'`).run();
    }],
  ] as const)('%sので予約が自動で外れたときも、予約の固定を捨てる', async (_label, stop) => {
    const reserved = await reserve(store.db, store, 'edit');
    stop();
    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    await processScheduledBroadcasts(store.db, {} as never);

    expect(line.broadcasts).toHaveLength(0);
    expect(row(store, reserved.id)).toEqual({
      status: 'draft', scheduled_at: null, common_var_snapshot: null, common_var_snapshot_at: null,
    });
  });

  it('下書きに予約の固定が残っていても、送る口で予約し直すと今の版で固定し直す', async () => {
    seedDraft(store, 'broadcast-send');
    store.raw.prepare(`
      UPDATE broadcasts SET common_var_snapshot = ?, common_var_snapshot_at = '2026-09-15T03:00:00.000Z'
       WHERE id = 'broadcast-send'
    `).run(JSON.stringify({
      executionAt: '2026-09-15T03:00:00.000Z', fixedAt: 'reservation',
      accounts: { 'account-a': { values: { shop_name: '古い店名' }, entries: [{ id: 'var-shop', varKey: 'shop_name', version: 1, value: '古い店名', source: 'primary' }] } },
    }));
    const res = await app(store.db).request('/api/broadcasts/broadcast-send/send', json('POST', {
      expectedVersion: 1, confirmedRecipientCount: 1, scheduledAt: SCHEDULED_AT,
    }, { 'X-Confirm-Irreversible': 'broadcast-send' }));
    expect(res.status).toBe(200);
    const saved = row(store, 'broadcast-send')!;
    expect(saved.common_var_snapshot_at).toBe(SCHEDULED_AT);
    expect(JSON.parse(saved.common_var_snapshot!).accounts['account-a'].values.shop_name).toBe('予約時の店名');
  });

  it('予約を外すと固定を捨て、予約の無い配信は保存しても固定しない', async () => {
    const reserved = await reserve(store.db, store, 'edit');
    const unscheduled = await app(store.db).request(`/api/broadcasts/${reserved.id}`, json('PUT', {
      scheduledAt: null, expectedVersion: 2,
    }));
    expect(unscheduled.status).toBe(200);
    expect(row(store, reserved.id)).toEqual({
      status: 'draft', scheduled_at: null, common_var_snapshot: null, common_var_snapshot_at: null,
    });

    const draft = await app(store.db).request('/api/broadcasts', json('POST', {
      title: '下書き', messageType: 'text', messageContent: CONTENT, targetType: 'all', lineAccountId: 'account-a',
    }, { 'Idempotency-Key': DRAFT_ID }));
    expect(draft.status).toBe(201);
    expect(row(store, DRAFT_ID)).toMatchObject({ status: 'draft', common_var_snapshot: null, common_var_snapshot_at: null });
  });

  it.each([
    ['契約停止', () => {
      store.raw.prepare(`INSERT INTO tenants (id, name, status, plan_status) VALUES ('tenant-canceled', '解約', 'active', 'canceled')`).run();
      store.raw.prepare(`UPDATE line_accounts SET tenant_id = 'tenant-canceled' WHERE id = 'account-a'`).run();
      store.raw.prepare(`UPDATE broadcasts SET line_account_id = NULL WHERE id = 'broadcast-edit'`).run();
      store.raw.prepare(`UPDATE tenants SET plan_status = 'canceled' WHERE id = '00000000-0000-4000-8000-000000000001'`).run();
    }],
    ['送信枠不足', () => {
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/quota')) return Response.json({ type: 'limited', value: 1 });
        if (url.endsWith('/quota/consumption')) return Response.json({ totalUsage: 1 });
        return Response.json({});
      }));
    }],
    ['一時対象者の期限切れ', (broadcastId: string) => {
      const expiredCondition = JSON.stringify({
        operator: 'AND',
        rules: [{ type: 'analytics_audience', value: { audienceId: 'aud-missing' } }],
      });
      store.raw.prepare(`UPDATE broadcasts SET target_type = 'segment', segment_conditions = ? WHERE id = ?`).run(expiredCondition, broadcastId);
    }],
  ] as const)('%sで予約が下書きに戻るときも、予約の固定を捨てる', async (_label, trigger) => {
    const reserved = await reserve(store.db, store, 'edit');
    expect(row(store, reserved.id)?.common_var_snapshot).not.toBeNull();
    trigger(reserved.id);
    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    await processScheduledBroadcasts(store.db, {} as never);

    expect(line.broadcasts).toHaveLength(0);
    expect(row(store, reserved.id)).toEqual({
      status: 'draft', scheduled_at: null, common_var_snapshot: null, common_var_snapshot_at: null,
    });
  });

  it('送信待ちキューで統括停止により下書きへ戻るとき、予約の固定を捨てる', async () => {
    const reserved = await reserve(store.db, store, 'edit');
    const cond = JSON.stringify({ operator: 'AND', rules: [{ type: 'is_following', value: true }] });
    store.raw.prepare(`UPDATE broadcasts SET status = 'sending', target_type = 'segment', segment_conditions = ?, batch_offset = 0 WHERE id = ?`).run(cond, reserved.id);
    store.raw.prepare(`INSERT INTO tenants (id, name, status) VALUES ('tenant-stopped-q', '統括停止', 'suspended')`).run();
    store.raw.prepare(`UPDATE line_accounts SET tenant_id = 'tenant-stopped-q' WHERE id = 'account-a'`).run();

    await processQueuedBroadcasts(store.db, {} as never);

    expect(row(store, reserved.id)).toEqual({
      status: 'draft', scheduled_at: null, common_var_snapshot: null, common_var_snapshot_at: null,
    });
  });

  it('送信待ちキューで一時対象者の期限切れにより下書きへ戻るとき、予約の固定を捨てる', async () => {
    const reserved = await reserve(store.db, store, 'edit');
    const expiredCondition = JSON.stringify({
      operator: 'AND',
      rules: [{ type: 'analytics_audience', value: { audienceId: 'aud-missing' } }],
    });
    store.raw.prepare(`
      UPDATE broadcasts SET status = 'sending', target_type = 'segment', segment_conditions = ?, batch_offset = 0
       WHERE id = ?
    `).run(expiredCondition, reserved.id);

    await processQueuedBroadcasts(store.db, {} as never);

    expect(row(store, reserved.id)).toEqual({
      status: 'draft', scheduled_at: null, common_var_snapshot: null, common_var_snapshot_at: null,
    });
  });

  it('上限配信の保留で未送信のまま下書きへ戻るとき、予約の固定を捨てる', async () => {
    const reserved = await reserve(store.db, store, 'edit');
    const saved = (await getBroadcastById(store.db, reserved.id))!;

    await holdLimitedBroadcast(store.db, saved, '送信枠不足');

    expect(row(store, reserved.id)).toEqual({
      status: 'draft', scheduled_at: null, common_var_snapshot: null, common_var_snapshot_at: null,
    });
  });

  const STALE_PIN = JSON.stringify({
    executionAt: '2026-09-15T03:00:00.000Z',
    fixedAt: 'reservation',
    accounts: {
      'account-a': {
        values: { shop_name: '古い予約の店名' },
        entries: [{ id: 'var-shop', varKey: 'shop_name', version: 1, value: '古い予約の店名', source: 'primary' }],
      },
    },
  });

  it.each(['draft', 'scheduled'] as const)('すぐ送る（全員・%s）では予約の固定を使わず今の値で送る', async (initialStatus) => {
    seedDraft(store, 'bc-now');
    store.raw.prepare(`
      UPDATE broadcasts
         SET status = ?, scheduled_at = ?, common_var_snapshot = ?, common_var_snapshot_at = '2026-09-15T03:00:00.000Z'
       WHERE id = 'bc-now'
    `).run(initialStatus, initialStatus === 'scheduled' ? SCHEDULED_AT : null, STALE_PIN);
    store.raw.prepare(`UPDATE common_vars SET value = '今の店名', version = 4 WHERE id = 'var-shop'`).run();

    const res = await app(store.db).request('/api/broadcasts/bc-now/send', json('POST', {}, {
      'X-Confirm-Irreversible': 'broadcast-send',
    }));
    expect(res.status).toBe(200);
    expect(sentText()).toBe('店舗=今の店名');
    expect(JSON.parse(row(store, 'bc-now')!.common_var_snapshot!).accounts['account-a'].values.shop_name).toBe('今の店名');
  });

  it.each([
    ['絞り込み', (id: string) => {
      const cond = JSON.stringify({ operator: 'AND', rules: [{ type: 'is_following', value: true }] });
      store.raw.prepare(`UPDATE broadcasts SET target_type = 'segment', segment_conditions = ? WHERE id = ?`).run(cond, id);
    }],
    ['差し込み個人化', (id: string) => {
      store.raw.prepare(`UPDATE friends SET display_name = '太郎' WHERE id = 'friend-1'`).run();
      store.raw.prepare(`UPDATE broadcasts SET message_content = '{{name}}さん {{var.shop_name}}' WHERE id = ?`).run(id);
    }],
    ['複数アカウント重複排除', (id: string) => {
      store.raw.prepare(`UPDATE broadcasts SET target_type = 'multi-account-dedup', account_ids = '["account-a"]', dedup_priority = '["account-a"]' WHERE id = ?`).run(id);
    }],
    ['タグ500人超', (id: string) => {
      store.raw.prepare(`INSERT INTO tags (id, name, line_account_id) VALUES ('tag-big', '大勢', 'account-a')`).run();
      const insertF = store.raw.prepare(`INSERT INTO friends (id, line_user_id, display_name, is_following, line_account_id) VALUES (?, ?, '客', 1, 'account-a')`);
      const insertFT = store.raw.prepare(`INSERT INTO friend_tags (friend_id, tag_id) VALUES (?, 'tag-big')`);
      for (let i = 0; i < 501; i++) {
        insertF.run(`f-big-${i}`, `U-big-${i}`);
        insertFT.run(`f-big-${i}`);
      }
      store.raw.prepare(`UPDATE broadcasts SET target_type = 'tag', target_tag_id = 'tag-big' WHERE id = ?`).run(id);
    }],
  ] as const)('すぐ送る（%s）のキュー登録時に予約の固定を捨てる', async (_label, configure) => {
    const id = 'bc-queue-now';
    seedDraft(store, id);
    configure(id);
    store.raw.prepare(`
      UPDATE broadcasts SET common_var_snapshot = ?, common_var_snapshot_at = '2026-09-15T03:00:00.000Z' WHERE id = ?
    `).run(STALE_PIN, id);

    const res = await app(store.db).request(`/api/broadcasts/${id}/send`, json('POST', {}, {
      'X-Confirm-Irreversible': 'broadcast-send',
    }));
    expect(res.status).toBe(202);
    expect(row(store, id)).toMatchObject({
      status: 'sending',
      common_var_snapshot: null,
      common_var_snapshot_at: null,
    });
  });

  it('send-segment で送り始めるときも予約の固定を捨てる', async () => {
    seedDraft(store, 'bc-send-seg');
    store.raw.prepare(`
      UPDATE broadcasts SET common_var_snapshot = ?, common_var_snapshot_at = '2026-09-15T03:00:00.000Z' WHERE id = 'bc-send-seg'
    `).run(STALE_PIN);

    const res = await app(store.db).request('/api/broadcasts/bc-send-seg/send-segment', json('POST', {
      conditions: { operator: 'AND', rules: [{ type: 'is_following', value: true }] },
    }, { 'X-Confirm-Irreversible': 'broadcast-send' }));
    expect(res.status).toBe(202);
    expect(row(store, 'bc-send-seg')).toMatchObject({
      status: 'sending',
      common_var_snapshot: null,
      common_var_snapshot_at: null,
    });
  });

  it('送る口で再予約したとき本文に共通情報が無ければ予約の固定を消し、開始済みの固定は残す', async () => {
    seedDraft(store, 'bc-clear-pin');
    store.raw.prepare(`
      UPDATE broadcasts
         SET message_content = '共通情報なし', common_var_snapshot = ?, common_var_snapshot_at = '2026-09-15T03:00:00.000Z'
       WHERE id = 'bc-clear-pin'
    `).run(STALE_PIN);

    const cleared = await app(store.db).request('/api/broadcasts/bc-clear-pin/send', json('POST', {
      expectedVersion: 1, confirmedRecipientCount: 1, scheduledAt: SCHEDULED_AT,
    }, { 'X-Confirm-Irreversible': 'broadcast-send' }));
    expect(cleared.status).toBe(200);
    expect(row(store, 'bc-clear-pin')).toEqual({
      status: 'scheduled', scheduled_at: SCHEDULED_AT, common_var_snapshot: null, common_var_snapshot_at: null,
    });

    const startedSnapshot = JSON.stringify({
      executionAt: '2026-09-15T03:00:00.000Z',
      accounts: { 'account-a': { values: { shop_name: '開始時の店名' }, entries: [] } },
    });
    seedDraft(store, 'bc-keep-started');
    store.raw.prepare(`
      UPDATE broadcasts
         SET message_content = '共通情報なし', common_var_snapshot = ?, common_var_snapshot_at = '2026-09-15T03:00:00.000Z'
       WHERE id = 'bc-keep-started'
    `).run(startedSnapshot);

    const kept = await app(store.db).request('/api/broadcasts/bc-keep-started/send', json('POST', {
      expectedVersion: 1, confirmedRecipientCount: 1, scheduledAt: SCHEDULED_AT,
    }, { 'X-Confirm-Irreversible': 'broadcast-send' }));
    expect(kept.status).toBe(200);
    expect(row(store, 'bc-keep-started')).toEqual({
      status: 'scheduled', scheduled_at: SCHEDULED_AT, common_var_snapshot: startedSnapshot, common_var_snapshot_at: '2026-09-15T03:00:00.000Z',
    });
  });

  it.each([
    ['停止中', () => {
      store.raw.prepare(`UPDATE common_vars SET status = 'stopped' WHERE id = 'var-shop'`).run();
    }],
    ['アーカイブ済み', () => {
      store.raw.prepare(`UPDATE common_vars SET archived_at = '2026-09-16T03:00:30.000Z' WHERE id = 'var-shop'`).run();
    }],
    ['期限切れ', () => {
      store.raw.prepare(`UPDATE common_vars SET valid_until = '2026-09-16T03:01:00.000Z' WHERE id = 'var-shop'`).run();
    }],
    ['開始前', () => {
      store.raw.prepare(`UPDATE common_vars SET valid_from = '2026-09-16T04:00:00.000Z' WHERE id = 'var-shop'`).run();
    }],
  ] as const)('送り始めの確定直前に共通情報が%sへ変わったら batch の守りで止め、送信しない', async (_label, interrupt) => {
    const reserved = await reserve(store.db, store, 'edit');
    expect(reserved.status).toBe(200);
    const beforeSnapshot = row(store, reserved.id)!.common_var_snapshot;
    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));

    const db = racingDb(store, interrupt);
    await processScheduledBroadcasts(db, {} as never);

    expect(line.broadcasts).toHaveLength(0);
    expect(row(store, reserved.id)).toMatchObject({
      status: 'scheduled',
      common_var_snapshot: beforeSnapshot,
    });
  });

  it.each([
    ['期限切れ', `UPDATE common_vars SET valid_until = '2026-09-16T03:00:30.000Z' WHERE id = 'var-shop'`, 'expired'],
    ['開始前', `UPDATE common_vars SET valid_from = '2026-09-16T04:00:00.000Z' WHERE id = 'var-shop'`, 'not_started'],
  ] as const)('予約のあとで有効期限が変わり送る時に%sになっていたら、送らず下書きへ戻し理由を残す', async (_label, sql, expectedReason) => {
    const reserved = await reserve(store.db, store, 'edit');
    expect(reserved.status).toBe(200);
    store.raw.prepare(sql).run();

    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    await processScheduledBroadcasts(store.db, {} as never);

    expect(line.broadcasts).toHaveLength(0);
    expect(row(store, reserved.id)).toEqual({
      status: 'draft',
      scheduled_at: null,
      common_var_snapshot: null,
      common_var_snapshot_at: null,
    });
    expect(store.raw.prepare(`
      SELECT var_key, reason, execution_at FROM common_var_resolution_failures WHERE source_id = ?
    `).all(reserved.id)).toEqual([{ var_key: 'shop_name', reason: expectedReason, execution_at: SCHEDULED_AT }]);
  });

  it('予約済みの配信をすぐ送ろうとして送信準備が失敗したら、予約と固定を元に戻し予約時刻に予約時の値で送る', async () => {
    const reserved = await reserve(store.db, store, 'edit');
    expect(reserved.status).toBe(200);
    const pinnedBefore = row(store, reserved.id)!;
    store.raw.prepare(`UPDATE common_vars SET value = '予約後の店名', version = 4 WHERE id = 'var-shop'`).run();

    // 送信権を取った直後の送信準備で失敗させる。
    let failOnce = true;
    const failingDb = new Proxy(store.db, {
      get(target, property, receiver) {
        if (property === 'prepare') {
          return (sql: string) => {
            const stmt = target.prepare(sql);
            if (failOnce && sql.trim() === SEND_PREP_SQL) {
              failOnce = false;
              return new Proxy(stmt, {
                get(sTarget, sProp, sReceiver) {
                  if (sProp === 'bind') {
                    return (...args: unknown[]) => {
                      const bound = sTarget.bind(...args);
                      return new Proxy(bound, {
                        get(bTarget, bProp, bReceiver) {
                          if (bProp === 'run') return async () => { throw new Error('send prep failed'); };
                          const bv = Reflect.get(bTarget, bProp, bReceiver);
                          return typeof bv === 'function' ? bv.bind(bTarget) : bv;
                        },
                      });
                    };
                  }
                  const sv = Reflect.get(sTarget, sProp, sReceiver);
                  return typeof sv === 'function' ? sv.bind(sTarget) : sv;
                },
              });
            }
            return stmt;
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const failed = await app(failingDb).request(`/api/broadcasts/${reserved.id}/send`, json('POST', {}, {
      'X-Confirm-Irreversible': 'broadcast-send',
    }));
    expect(failed.status).toBe(500);
    expect(failOnce).toBe(false);
    expect(row(store, reserved.id)).toEqual(pinnedBefore);

    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    await processScheduledBroadcasts(store.db, {} as never);
    expect(sentText()).toBe('店舗=予約時の店名');
    expect(row(store, reserved.id)?.status).toBe('sent');
  });

  it('予約の共通情報が止まって下書きに戻ったあと、再開してすぐ送ると今の時刻の値で送る', async () => {
    const reserved = await reserve(store.db, store, 'edit');
    expect(reserved.status).toBe(200);
    store.raw.prepare(`UPDATE common_vars SET status = 'stopped' WHERE id = 'var-shop'`).run();

    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    await processScheduledBroadcasts(store.db, {} as never);
    expect(line.broadcasts).toHaveLength(0);
    expect(row(store, reserved.id)).toEqual({
      status: 'draft',
      scheduled_at: null,
      common_var_snapshot: null,
      common_var_snapshot_at: null,
    });

    // 再開後の値は 04:00 以降だけ有効。予約時の 03:00 が残っていると解決に失敗し送れない。
    store.raw.prepare(`
      UPDATE common_vars
         SET status = 'active', value = '再開後の店名', valid_from = '2026-09-16T04:00:00.000Z', version = 4
       WHERE id = 'var-shop'
    `).run();
    vi.setSystemTime(new Date('2026-09-16T05:00:00.000Z'));

    const resent = await app(store.db).request(`/api/broadcasts/${reserved.id}/send`, json('POST', {}, {
      'X-Confirm-Irreversible': 'broadcast-send',
    }));
    expect(resent.status).toBe(200);
    expect(sentText()).toBe('店舗=再開後の店名');
    expect(row(store, reserved.id)).toMatchObject({
      status: 'sent',
      common_var_snapshot_at: '2026-09-16T05:00:00.000Z',
    });
  });

  it('予約済みの配信をすぐ送る準備の途中で停止と失敗が重なっても、予約や固定を復活させない', async () => {
    const reserved = await reserve(store.db, store, 'edit');
    expect(reserved.status).toBe(200);

    let intervened = false;
    const racingSendDb = new Proxy(store.db, {
      get(target, property, receiver) {
        if (property === 'prepare') {
          return (sql: string) => {
            const stmt = target.prepare(sql);
            if (!intervened && sql.trim() === SEND_PREP_SQL) {
              intervened = true;
              return new Proxy(stmt, {
                get(sTarget, sProp, sReceiver) {
                  if (sProp === 'bind') {
                    return (...args: unknown[]) => {
                      const bound = sTarget.bind(...args);
                      return new Proxy(bound, {
                        get(bTarget, bProp, bReceiver) {
                          if (bProp === 'run') {
                            return async () => {
                              // 送信準備中に別経路で停止が入り、予約日時と固定を消して停止時刻と版を更新する。
                              store.raw.prepare(`
                                UPDATE broadcasts
                                   SET scheduled_at = NULL, common_var_snapshot = NULL, common_var_snapshot_at = NULL,
                                       stopped_at = '2026-09-16T00:00:01.000Z', stopped_by = 'hq-admin',
                                       lock_version = lock_version + 1
                                 WHERE id = ?
                              `).run(reserved.id);
                              throw new Error('send prep failed after stop');
                            };
                          }
                          const bv = Reflect.get(bTarget, bProp, bReceiver);
                          return typeof bv === 'function' ? bv.bind(bTarget) : bv;
                        },
                      });
                    };
                  }
                  const sv = Reflect.get(sTarget, sProp, sReceiver);
                  return typeof sv === 'function' ? sv.bind(sTarget) : sv;
                },
              });
            }
            return stmt;
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const res = await app(racingSendDb).request(`/api/broadcasts/${reserved.id}/send`, json('POST', {}, {
      'X-Confirm-Irreversible': 'broadcast-send',
    }));
    expect(res.status).toBe(500);
    expect(intervened).toBe(true);
    expect(store.raw.prepare(`
      SELECT status, scheduled_at, stopped_at, common_var_snapshot, common_var_snapshot_at, lock_version
        FROM broadcasts WHERE id = ?
    `).get(reserved.id)).toEqual({
      status: 'sending',
      scheduled_at: null,
      stopped_at: '2026-09-16T00:00:01.000Z',
      common_var_snapshot: null,
      common_var_snapshot_at: null,
      lock_version: 3,
    });
  });

  it('下書きからすぐ送る準備の途中で停止と失敗が重なっても、停止を上書きして下書きへ戻さない', async () => {
    seedDraft(store, 'bc-draft-stop-race');
    let intervened = false;
    const racingSendDb = new Proxy(store.db, {
      get(target, property, receiver) {
        if (property === 'prepare') {
          return (sql: string) => {
            const stmt = target.prepare(sql);
            if (!intervened && sql.trim() === SEND_PREP_SQL) {
              intervened = true;
              return new Proxy(stmt, {
                get(sTarget, sProp, sReceiver) {
                  if (sProp === 'bind') {
                    return (...args: unknown[]) => {
                      const bound = sTarget.bind(...args);
                      return new Proxy(bound, {
                        get(bTarget, bProp, bReceiver) {
                          if (bProp === 'run') {
                            return async () => {
                              store.raw.prepare(`
                                UPDATE broadcasts
                                   SET stopped_at = '2026-09-16T00:00:01.000Z', stopped_by = 'owner-1',
                                       lock_version = lock_version + 1
                                 WHERE id = 'bc-draft-stop-race'
                              `).run();
                              throw new Error('draft send prep failed after stop');
                            };
                          }
                          const bv = Reflect.get(bTarget, bProp, bReceiver);
                          return typeof bv === 'function' ? bv.bind(bTarget) : bv;
                        },
                      });
                    };
                  }
                  const sv = Reflect.get(sTarget, sProp, sReceiver);
                  return typeof sv === 'function' ? sv.bind(sTarget) : sv;
                },
              });
            }
            return stmt;
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const res = await app(racingSendDb).request('/api/broadcasts/bc-draft-stop-race/send', json('POST', {}, {
      'X-Confirm-Irreversible': 'broadcast-send',
    }));
    expect(res.status).toBe(500);
    expect(intervened).toBe(true);
    expect(store.raw.prepare(`
      SELECT status, stopped_at, lock_version FROM broadcasts WHERE id = 'bc-draft-stop-race'
    `).get()).toEqual({
      status: 'sending',
      stopped_at: '2026-09-16T00:00:01.000Z',
      lock_version: 2,
    });
  });

  function googleProfileJson(open: string, close: string): string {
    return JSON.stringify({
      profile: {
        name: 'locations/2',
        openStatus: 'OPEN',
        regularHours: {
          SUNDAY: [],
          MONDAY: [{ open, close }],
          TUESDAY: [],
          WEDNESDAY: [],
          THURSDAY: [],
          FRIDAY: [],
          SATURDAY: [],
        },
        specialHours: [],
      },
    });
  }

  function connectGoogleBusinessHours(open: string, close: string): void {
    store.raw.prepare(`INSERT OR IGNORE INTO rt_organizations (id, account_id, name, status) VALUES ('org-a', 'account-a', '店舗A', 'active')`).run();
    store.raw.prepare(`INSERT OR IGNORE INTO rt_stores (id, organization_id, name, code, line_account_id) VALUES ('store-a', 'org-a', '店舗A', 'SA', 'account-a')`).run();
    store.raw.prepare(`
      INSERT INTO rt_google_connections (id, store_id, line_account_id, location_name, status)
      VALUES ('gconn-a', 'store-a', 'account-a', 'accounts/1/locations/2', 'connected')
    `).run();
    store.raw.prepare(`
      INSERT INTO rt_google_profiles (store_id, location_name, profile_json, fingerprint, fetched_at)
      VALUES ('store-a', 'accounts/1/locations/2', ?, 'fp-1', '2026-09-16T00:00:00.000Z')
    `).run(googleProfileJson(open, close));
  }

  function seedGoogleBusinessHours(open: string, close: string): void {
    store.raw.prepare(`
      INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version)
      VALUES ('var-hours', 'account-a', '営業時間', 'business_hours', 'text', '手入力の時間', 1)
    `).run();
    connectGoogleBusinessHours(open, close);
  }

  it('Google連携の営業時間だけを使う予約では固定を作らず、送る時のGoogle営業時間で送る', async () => {
    seedGoogleBusinessHours('10:00', '18:00');
    const created = await app(store.db).request('/api/broadcasts', json('POST', {
      title: '営業時間案内', messageType: 'text', messageContent: '営業時間\n{{var.business_hours}}',
      targetType: 'all', lineAccountId: 'account-a', trackLinks: false, scheduledAt: SCHEDULED_AT,
    }, { 'Idempotency-Key': CREATED_ID }));
    expect(created.status).toBe(201);
    expect(row(store, CREATED_ID)).toEqual({
      status: 'scheduled',
      scheduled_at: SCHEDULED_AT,
      common_var_snapshot: null,
      common_var_snapshot_at: null,
    });

    store.raw.prepare(`
      UPDATE rt_google_profiles SET profile_json = ?, fingerprint = 'fp-2', fetched_at = '2026-09-16T02:00:00.000Z'
       WHERE store_id = 'store-a'
    `).run(googleProfileJson('11:00', '20:00'));
    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    await processScheduledBroadcasts(store.db, {} as never);

    expect(sentText()).toContain('月：11:00〜20:00');
    expect(sentText()).not.toContain('月：10:00〜18:00');
    expect(row(store, CREATED_ID)?.status).toBe('sent');
  });

  it('通常の共通情報とGoogle連携の営業時間を併用する予約は、通常項目だけ固定し営業時間は送る時の値で送る', async () => {
    seedGoogleBusinessHours('10:00', '18:00');
    const created = await app(store.db).request('/api/broadcasts', json('POST', {
      title: '併用案内', messageType: 'text', messageContent: '店舗={{var.shop_name}}\n{{var.business_hours}}',
      targetType: 'all', lineAccountId: 'account-a', trackLinks: false, scheduledAt: SCHEDULED_AT,
    }, { 'Idempotency-Key': CREATED_ID }));
    expect(created.status).toBe(201);

    const saved = row(store, CREATED_ID)!;
    const pinned = JSON.parse(saved.common_var_snapshot!);
    expect(pinned.fixedAt).toBe('reservation');
    expect(pinned.accounts['account-a'].values).toEqual({ shop_name: '予約時の店名' });
    expect(pinned.accounts['account-a'].entries.map((entry: { varKey: string }) => entry.varKey)).toEqual(['shop_name']);

    store.raw.prepare(`UPDATE common_vars SET value = '予約後の店名', version = 4 WHERE id = 'var-shop'`).run();
    store.raw.prepare(`
      UPDATE rt_google_profiles SET profile_json = ?, fingerprint = 'fp-2', fetched_at = '2026-09-16T02:00:00.000Z'
       WHERE store_id = 'store-a'
    `).run(googleProfileJson('12:00', '21:00'));
    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    await processScheduledBroadcasts(store.db, {} as never);

    expect(sentText()).toContain('店舗=予約時の店名');
    expect(sentText()).not.toContain('予約後の店名');
    expect(sentText()).toContain('月：12:00〜21:00');
    expect(sentText()).not.toContain('月：10:00〜18:00');
  });

  it('Google未連携の手入力の営業時間は、予約したときの値で固定して送る', async () => {
    store.raw.prepare(`
      INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version)
      VALUES ('var-hours', 'account-a', '営業時間', 'business_hours', 'text', '予約時の手入力時間', 1)
    `).run();
    const created = await app(store.db).request('/api/broadcasts', json('POST', {
      title: '手入力営業時間案内', messageType: 'text', messageContent: '営業時間={{var.business_hours}}',
      targetType: 'all', lineAccountId: 'account-a', trackLinks: false, scheduledAt: SCHEDULED_AT,
    }, { 'Idempotency-Key': CREATED_ID }));
    expect(created.status).toBe(201);
    expect(JSON.parse(row(store, CREATED_ID)!.common_var_snapshot!).accounts['account-a'].values).toEqual({
      business_hours: '予約時の手入力時間',
    });

    store.raw.prepare(`UPDATE common_vars SET value = '予約後の手入力時間', version = 2 WHERE id = 'var-hours'`).run();
    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    await processScheduledBroadcasts(store.db, {} as never);

    expect(sentText()).toBe('営業時間=予約時の手入力時間');
  });

  it('予約の確定直前にGoogle連携へ切り替わったら409で止め、やり直し後は送信時のGoogle営業時間で送る', async () => {
    store.raw.prepare(`
      INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version)
      VALUES ('var-hours', 'account-a', '営業時間', 'business_hours', 'text', '手入力の時間', 1)
    `).run();
    const db = racingDb(store, () => connectGoogleBusinessHours('11:00', '20:00'));
    const conflicted = await app(db).request('/api/broadcasts', json('POST', {
      title: '営業時間案内', messageType: 'text', messageContent: '営業時間\n{{var.business_hours}}',
      targetType: 'all', lineAccountId: 'account-a', trackLinks: false, scheduledAt: SCHEDULED_AT,
    }, { 'Idempotency-Key': CREATED_ID }));
    expect(conflicted.status).toBe(409);
    expect(await conflicted.json()).toMatchObject({ success: false, code: 'COMMON_VAR_VERSION_CONFLICT' });
    expect(row(store, CREATED_ID)).toBeUndefined();

    const retried = await app(store.db).request('/api/broadcasts', json('POST', {
      title: '営業時間案内', messageType: 'text', messageContent: '営業時間\n{{var.business_hours}}',
      targetType: 'all', lineAccountId: 'account-a', trackLinks: false, scheduledAt: SCHEDULED_AT,
    }, { 'Idempotency-Key': CREATED_ID }));
    expect(retried.status).toBe(201);
    expect(row(store, CREATED_ID)).toEqual({
      status: 'scheduled',
      scheduled_at: SCHEDULED_AT,
      common_var_snapshot: null,
      common_var_snapshot_at: null,
    });

    store.raw.prepare(`
      UPDATE rt_google_profiles SET profile_json = ?, fingerprint = 'fp-2', fetched_at = '2026-09-16T02:00:00.000Z'
       WHERE store_id = 'store-a'
    `).run(googleProfileJson('13:00', '21:00'));
    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    await processScheduledBroadcasts(store.db, {} as never);

    expect(sentText()).toContain('月：13:00〜21:00');
    expect(sentText()).not.toContain('手入力の時間');
  });

  it('手入力の営業時間を固定した予約で、送り始め確定直前にGoogle連携へ切り替わったら止めて次回はGoogle営業時間で送る', async () => {
    store.raw.prepare(`
      INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version)
      VALUES ('var-hours', 'account-a', '営業時間', 'business_hours', 'text', '予約時の手入力時間', 1)
    `).run();
    const created = await app(store.db).request('/api/broadcasts', json('POST', {
      title: '手入力からGoogle切替', messageType: 'text', messageContent: '営業時間\n{{var.business_hours}}',
      targetType: 'all', lineAccountId: 'account-a', trackLinks: false, scheduledAt: SCHEDULED_AT,
    }, { 'Idempotency-Key': CREATED_ID }));
    expect(created.status).toBe(201);
    const beforeSnapshot = row(store, CREATED_ID)!.common_var_snapshot;
    expect(JSON.parse(beforeSnapshot!).accounts['account-a'].values.business_hours).toBe('予約時の手入力時間');

    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    const db = racingDb(store, () => connectGoogleBusinessHours('11:00', '20:00'));
    await processScheduledBroadcasts(db, {} as never);

    expect(line.broadcasts).toHaveLength(0);
    expect(row(store, CREATED_ID)).toMatchObject({
      status: 'scheduled',
      common_var_snapshot: beforeSnapshot,
    });

    await processScheduledBroadcasts(store.db, {} as never);
    expect(sentText()).toContain('月：11:00〜20:00');
    expect(sentText()).not.toContain('予約時の手入力時間');
    expect(row(store, CREATED_ID)?.status).toBe('sent');
  });

  it('有効期間が不正でも使える代替値があれば、予約時と同じく送り始めでも代替値のまま送る', async () => {
    store.raw.prepare(`
      UPDATE common_vars
         SET valid_from = '2026-09-16T05:00:00.000Z',
             valid_until = '2026-09-16T01:00:00.000Z',
             expiry_behavior = 'fallback',
             fallback_value = '期間不正時の代替店名'
       WHERE id = 'var-shop'
    `).run();

    const reserved = await reserve(store.db, store, 'edit');
    expect(reserved.status).toBe(200);
    const saved = row(store, reserved.id)!;
    expect(JSON.parse(saved.common_var_snapshot!).accounts['account-a']).toMatchObject({
      values: { shop_name: '期間不正時の代替店名' },
      entries: [{ id: 'var-shop', source: 'fallback', value: '期間不正時の代替店名' }],
    });

    vi.setSystemTime(new Date('2026-09-16T03:01:00.000Z'));
    await processScheduledBroadcasts(store.db, {} as never);

    expect(sentText()).toBe('店舗=期間不正時の代替店名');
    expect(row(store, reserved.id)?.status).toBe('sent');
  });
});
