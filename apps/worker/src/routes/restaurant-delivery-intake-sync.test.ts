/**
 * 受付の停止・再開を、版つきの台帳と DB の時刻でそろえる決まり。実 SQLite で状態と台帳を確かめ、外部通信だけを差し替える。
 * 相手の受付（remote）は、届いた順に最後の操作が勝つ相手として真似る。
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { Miniflare } from 'miniflare';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { restaurantDelivery } from './restaurant-delivery.js';
import { analyzeIntake, intakeViews, sendManualIntake, sweepIntakeSync, syncIntake } from '../services/restaurant-delivery-intake-sync.js';

const TENANT = '00000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-10-09T03:00:00.000Z');
const NOW_SEC = Math.floor(NOW.getTime() / 1000);
const STOP_CONFIRM = 'delivery-intake-stop';
const EXPIRES = NOW_SEC + 30 * 60;
type Service = 'demaecan' | 'rocketnow';
type Reply = () => Promise<Response>;

let testDb: SqliteD1;
let env: Env['Bindings'];
let role: 'owner' | 'admin' | 'staff';
let readOnly: boolean;
/** 相手に届いた操作（返事を返す前に記録する）。 */
let sent: Array<{ service: Service; action: 'stop' | 'resume'; stopUntil?: number }>;
let remote: Record<Service, 'open' | 'stopped'>;
/** 次の送信への返し方。先頭から1つずつ使う。空なら 200。 */
let replies: Reply[];

const ok: Reply = async () => new Response('{}', { status: 200 });
const busy: Reply = async () => new Response('{}', { status: 503 });
const refused: Reply = async () => new Response('{}', { status: 400 });
const timeout: Reply = async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
function gated(): { reply: Reply; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return { reply: async () => { await gate; return new Response('{}', { status: 200 }); }, release };
}

function setUp(options?: { now?: () => Date }) {
  testDb = createTestD1({ loginPolicy: 'off', ...(options?.now ? { now: options.now } : {}) });
  testDb.raw.prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = ?`).run(TENANT);
  testDb.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
    VALUES ('account-2', 'ch-account-2', '渋谷店', 'token', 'secret', 1, ?)`).run(TENANT);
  testDb.raw.prepare(`INSERT INTO rt_organizations (id, account_id, tenant_id, name) VALUES ('org-1', 'account-2', ?, '飲食店LAB')`).run(TENANT);
  testDb.raw.prepare(`INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id)
    VALUES ('store-shibuya', 'org-1', 'こもれび食堂 渋谷店', 'SHIBUYA', '東京', 20, 'active', 'account-2')`).run();
  env = {
    DB: testDb.db,
    DEPLOY_ENV: 'test',
    RESTAURANT_TEST_ENABLED: 'true',
    RT_DELIVERY_SEND_ENABLED: 'true',
    RT_DELIVERY_DEMAECAN_API_BASE_URL: 'https://demaecan.example.test',
    RT_DELIVERY_DEMAECAN_API_TOKEN: 'demaecan-token',
    RT_DELIVERY_ROCKETNOW_API_BASE_URL: 'https://rocketnow.example.test',
    RT_DELIVERY_ROCKETNOW_API_TOKEN: 'rocketnow-token',
  } as unknown as Env['Bindings'];
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  role = 'owner';
  readOnly = false;
  sent = [];
  remote = { demaecan: 'open', rocketnow: 'open' };
  replies = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const service: Service = url.hostname.startsWith('demaecan') ? 'demaecan' : 'rocketnow';
    const reply = replies.shift() ?? ok;
    if (url.pathname === '/intake/stop') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { stop_until?: number };
      sent.push({ service, action: 'stop', stopUntil: body.stop_until });
      const response = await reply();
      if (response.ok) remote[service] = 'stopped';
      return response;
    }
    if (url.pathname === '/intake/resume') {
      sent.push({ service, action: 'resume' });
      const response = await reply();
      if (response.ok) remote[service] = 'open';
      return response;
    }
    return ok();
  }));
  setUp();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  testDb.raw.close();
});

function app() {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.set('staff', { id: 'owner-1', name: '運営', role, readOnly, tenantId: TENANT });
    return next();
  });
  instance.route('/', restaurantDelivery);
  return instance;
}
function backgroundCtx() {
  const tasks: Promise<unknown>[] = [];
  const ctx = { waitUntil: (task: Promise<unknown>) => { tasks.push(task); }, passThroughOnException: () => {} } as unknown as ExecutionContext;
  return { ctx, done: () => Promise.all(tasks) };
}
function post(path: string, body: unknown, confirm?: string, ctx?: ExecutionContext) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (confirm) headers['x-confirm-irreversible'] = confirm;
  return app().request(`/api/restaurant-test/delivery${path}?account_id=account-2`, { method: 'POST', headers, body: JSON.stringify(body) }, env, ctx);
}
type ListedService = { service: string; intakeStatus: string; version: number; sync?: string; checkMark?: number };
async function list(ctx?: ExecutionContext): Promise<Record<string, ListedService>> {
  const response = await app().request('/api/restaurant-test/delivery/orders?account_id=account-2', {}, env, ctx);
  expect(response.status).toBe(200);
  const body = await response.json() as { services: ListedService[] };
  return Object.fromEntries(body.services.map((entry) => [entry.service, entry]));
}
function at(seconds: number): void {
  vi.setSystemTime(new Date(seconds * 1000));
}
function stop(services: Service[], preset = '30m', ctx?: ExecutionContext) {
  return post('/intake/stop', { preset, services }, STOP_CONFIRM, ctx);
}
function resume(services: Service[], ctx?: ExecutionContext) {
  return post('/intake/resume', { services }, undefined, ctx);
}
/** checkMark を渡さなければ、今の一覧の印（画面が今見ている物）を使う。 */
async function ack(service: Service, expectedVersion: number, checkMark?: number) {
  const mark = checkMark ?? (await list())[service]?.checkMark;
  return post('/intake/check-confirmed', { service, expectedVersion, checkMark: mark });
}
function state(service: Service) {
  return testDb.raw.prepare(`SELECT intake_status, stop_until, version, needs_check_since, checked_through_version
      FROM rt_delivery_service_states WHERE store_id = 'store-shibuya' AND service = ?`)
    .get(service) as { intake_status: string; stop_until: number | null; version: number; needs_check_since: number | null; checked_through_version: number | null } | undefined;
}
function syncOf(listed: Record<string, ListedService>, service: Service) {
  return listed[service]?.sync;
}
/** 最後に相手へ届いた（200 を返した）操作は remote を見る。ここでは送った順の最後の操作。 */
function lastSent(service: Service) {
  return sent.filter((entry) => entry.service === service).at(-1);
}

describe('手動と自動が重なった時', () => {
  it('再開を送る → 停止を送る → 停止が200 → 再開が200 の順でも、最後は停止にそろう（手動どうし）', async () => {
    await (await stop(['demaecan'])).json();
    const slow = gated();
    replies = [slow.reply];
    const resuming = resume(['demaecan']);
    await vi.waitFor(() => expect(sent.filter((entry) => entry.action === 'resume')).toHaveLength(1));
    at(NOW_SEC + 5);
    const stopped = await stop(['demaecan'], '60m');
    expect(stopped.status).toBe(200);
    slow.release();
    const resumed = await resuming;
    expect(resumed.status).toBe(409);
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', stop_until: NOW_SEC + 5 + 3600 });
    expect(remote.demaecan).toBe('stopped');
    expect(lastSent('demaecan')).toMatchObject({ action: 'stop', stopUntil: NOW_SEC + 5 + 3600 });
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
  });

  it('自動の再開を送っている同じ秒に延長（止め直し）しても、延長は消えない', async () => {
    await stop(['demaecan']);
    const slow = gated();
    replies = [slow.reply];
    const background = backgroundCtx();
    at(EXPIRES);
    await list(background.ctx);
    await vi.waitFor(() => expect(sent.filter((entry) => entry.action === 'resume')).toHaveLength(1));
    expect((await stop(['demaecan'], '60m')).status).toBe(200);
    slow.release();
    await background.done();
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', stop_until: EXPIRES + 3600 });
    expect(remote.demaecan).toBe('stopped');
    expect(lastSent('demaecan')).toMatchObject({ action: 'stop', stopUntil: EXPIRES + 3600 });
  });

  for (const next of ['resume', 'extend', 'stop again'] as const) {
    it(`補正の停止を送っている間に手動で ${next} しても、最後は押した方にそろう`, async () => {
      await stop(['demaecan']);
      const autoResume = gated();
      replies = [autoResume.reply];
      const background = backgroundCtx();
      at(EXPIRES);
      await list(background.ctx);
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      at(EXPIRES + 5);
      expect((await stop(['demaecan'], '60m')).status).toBe(200);
      // 遅れて届いた再開の後、送った処理が停止を送り直す（補正）。その補正の送信を止めておく。
      const correcting = gated();
      replies = [correcting.reply];
      autoResume.release();
      await vi.waitFor(() => expect(sent).toHaveLength(4));
      expect(sent[3]).toMatchObject({ action: 'stop', stopUntil: EXPIRES + 5 + 3600 });
      at(EXPIRES + 10);
      const pressed = next === 'resume' ? await resume(['demaecan'])
        : await stop(['demaecan'], next === 'extend' ? '90m' : '60m');
      expect(pressed.status).toBe(200);
      correcting.release();
      await background.done();
      await list();
      const expected = next === 'resume' ? { intake_status: 'open' }
        : { intake_status: 'stopped', stop_until: EXPIRES + 10 + (next === 'extend' ? 5400 : 3600) };
      expect(state('demaecan')).toMatchObject(expected);
      expect(remote.demaecan).toBe(next === 'resume' ? 'open' : 'stopped');
      const last = lastSent('demaecan');
      expect(last?.action).toBe(next === 'resume' ? 'resume' : 'stop');
      if (next !== 'resume') expect(last?.stopUntil).toBe(expected.stop_until);
    });
  }

  it('手動の再開が断られた同じ秒に2つの画面が読んでも、自動の再開は1回だけ送る', async () => {
    await stop(['demaecan']);
    at(EXPIRES);
    replies = [refused];
    expect((await resume(['demaecan'])).status).toBe(502);
    const background = backgroundCtx();
    await Promise.all([list(background.ctx), list(background.ctx)]);
    await background.done();
    expect(sent.filter((entry) => entry.action === 'resume')).toHaveLength(2);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
  });

  it('自動も手動も送る権利を取れなかった時も、次の読み込みでそろう', async () => {
    await stop(['demaecan']);
    at(EXPIRES);
    // 自動の送る権利の行を書く直前に、ほかの試みが先に行を書いた（送る権利を取れない）。
    const original = testDb.db.prepare.bind(testDb.db);
    let fired = false;
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (!fired && sql.startsWith('INSERT INTO rt_delivery_dispatches') && sql.includes("'intake_resume'") && sql.includes('NOT EXISTS')) {
        fired = true;
        testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
          (id, account_id, store_id, service, action, target_kind, target_id, status, error_code, reach, attempts,
           requested_at, created_at, updated_at, completed_at, target_version, started_at_ms, completed_at_ms)
          VALUES ('other', 'account-2', 'store-shibuya', 'demaecan', 'intake_resume', 'service', 'demaecan', 'failed', 'delivery_rejected', 'rejected', 1, ?, ?, ?, ?, 2, 1, 2)`)
          .run(EXPIRES, EXPIRES, EXPIRES, EXPIRES);
      }
      return original(sql);
    });
    try {
      await Promise.all([list(), list()]);
    } finally { spy.mockRestore(); }
    expect(sent.filter((entry) => entry.action === 'resume')).toHaveLength(0);
    at(EXPIRES + 60);
    await sweepIntakeSync(env, async () => true);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
    expect(remote.demaecan).toBe('open');
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
  });
});

describe('結果が分からない・送信者が落ちた・DB の記録が書けない', () => {
  it('返事の記録が書けなかった手動の停止は結果が分からない扱い（202・確認中）で、60秒後に閉じて送り直す', async () => {
    const original = testDb.db.prepare.bind(testDb.db);
    let failed = false;
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (!failed && sql.includes("WHERE id = ? AND status = 'pending'")) {
        failed = true;
        throw new Error('D1_ERROR: timeout');
      }
      return original(sql);
    });
    let response: Response;
    try {
      response = await stop(['demaecan']);
    } finally { spy.mockRestore(); }
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ stopped: ['demaecan'], sync: { demaecan: 'sending' } });
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped' });
    at(NOW_SEC + 59);
    await list();
    expect(sent).toHaveLength(1);
    at(NOW_SEC + 60);
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ action: 'stop', stopUntil: NOW_SEC + 30 * 60 });
  });

  it('時間切れの手動の停止は 202 で返し、一覧を読んだ時にすぐ送り直す（手動は自動の間隔に数えない）', async () => {
    replies = [timeout];
    const response = await stop(['demaecan']);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ sync: { demaecan: 'sending' } });
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
    expect(sent).toHaveLength(2);
  });

  it('送信者が落ちて送信中の行が残った後、2つの画面が同時に開いても送り直しは1回', async () => {
    await stop(['demaecan']);
    at(EXPIRES);
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at, target_version, started_at_ms)
      VALUES ('crashed', 'account-2', 'store-shibuya', 'demaecan', 'intake_resume', 'service', 'demaecan', 'pending', 0, ?, ?, ?, 2, 1)`)
      .run(EXPIRES, EXPIRES, EXPIRES);
    at(EXPIRES + 59);
    await list();
    expect(sent).toHaveLength(1);
    at(EXPIRES + 60);
    const background = backgroundCtx();
    await Promise.all([list(background.ctx), list(background.ctx)]);
    await background.done();
    expect(sent.filter((entry) => entry.action === 'resume')).toHaveLength(1);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
  });
});

describe('要確認と［確かめました］', () => {
  /** 自動の再開が時間切れ（相手で開いたか分からない）になった後に、手動で止め直す。 */
  async function unknownResumeThenStop(): Promise<number> {
    await stop(['demaecan']);
    at(EXPIRES);
    replies = [timeout];
    await list();
    at(EXPIRES + 10);
    expect((await stop(['demaecan'], '60m')).status).toBe(200);
    return state('demaecan')!.version;
  }

  it('止め直しが200でも、開いたか分からない再開が残る間は要確認のまま（押し直し・時間がたっても消えない）', async () => {
    await unknownResumeThenStop();
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
    expect(state('demaecan')?.needs_check_since).not.toBeNull();
    at(EXPIRES + 20);
    const again = await stop(['demaecan'], '60m');
    expect(await again.json()).toMatchObject({ sync: { demaecan: 'needs_check' } });
    at(EXPIRES + 20 + 50 * 60);
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
    // 期限が過ぎて自動の再開を送る番になっても（相手に断られて停止のまま）、それだけでは消えない。
    at(EXPIRES + 20 + 60 * 60);
    replies = [refused];
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
    expect(sent.at(-1)).toMatchObject({ action: 'resume' });
  });

  it('［確かめました］で要確認が消え、誰がいつ押したかを監査に残す', async () => {
    const version = await unknownResumeThenStop();
    const response = await ack('demaecan', version);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, sync: 'confirmed', version: version + 1 });
    expect(state('demaecan')).toMatchObject({ needs_check_since: null, checked_through_version: version + 1 });
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
    await vi.waitFor(() => expect(testDb.raw.prepare(`SELECT actor_principal_id, created_at FROM audit_events WHERE action = 'restaurant.delivery.intake.check_confirmed'`).all())
      .toEqual([expect.objectContaining({ actor_principal_id: 'owner-1' })]));
  });

  it('望む状態が変わって、分からない操作と同じ結果になったら要確認は消える（押さなくてよい）', async () => {
    await unknownResumeThenStop();
    expect((await resume(['demaecan'])).status).toBe(200);
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
  });

  it('期限の違う停止は違う結果として要確認にする（期限を相手へ送っているため）', async () => {
    replies = [timeout];
    expect((await stop(['demaecan'])).status).toBe(202);
    replies = [ok, ok];
    at(NOW_SEC + 5);
    const extended = await stop(['demaecan'], '60m');
    expect(await extended.json()).toMatchObject({ sync: { demaecan: 'needs_check' } });
  });

  it('送っている途中は確かめられない（409）。見ていた版が変わった・確かめる物が無い時も 409', async () => {
    const version = await unknownResumeThenStop();
    const slow = gated();
    replies = [slow.reply];
    const before = sent.length;
    const pressing = stop(['demaecan'], '60m');
    await vi.waitFor(() => expect(sent).toHaveLength(before + 1));
    const during = await ack('demaecan', version);
    expect(during.status).toBe(409);
    expect(await during.json()).toMatchObject({ code: 'INTAKE_SENDING' });
    expect(state('demaecan')?.checked_through_version).toBeNull();
    slow.release();
    await pressing;
    const stale = await ack('demaecan', version);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'STALE_INTAKE' });
    const current = state('demaecan')!.version;
    expect((await ack('demaecan', current)).status).toBe(200);
    const nothing = await ack('demaecan', current + 1);
    expect(nothing.status).toBe(409);
    expect(await nothing.json()).toMatchObject({ code: 'NOTHING_TO_CHECK' });
  });

  it('［確かめました］は停止・再開と同じ権限（店舗管理者以上）', async () => {
    const version = await unknownResumeThenStop();
    role = 'staff';
    expect((await ack('demaecan', version)).status).toBe(403);
    expect(state('demaecan')?.checked_through_version).toBeNull();
  });

  it('確かめた後に新しく分からない操作ができたら、また要確認になる', async () => {
    const version = await unknownResumeThenStop();
    expect((await ack('demaecan', version)).status).toBe(200);
    at(EXPIRES + 10 + 3600);
    replies = [timeout];
    await list();
    at(EXPIRES + 10 + 3600 + 5);
    expect((await stop(['demaecan'], '60m')).status).toBe(200);
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
  });
});

describe('両方のサービス', () => {
  it('片方が届き、片方が分からない時は 202 で、サービスごとにそろい具合を返す', async () => {
    replies = [ok, busy];
    const response = await stop(['demaecan', 'rocketnow']);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ stopped: ['demaecan', 'rocketnow'], sync: { demaecan: 'confirmed', rocketnow: 'sending' } });
    const listed = await list();
    expect(syncOf(listed, 'demaecan')).toBe('confirmed');
    expect(syncOf(listed, 'rocketnow')).toBe('confirmed');
    expect(remote).toEqual({ demaecan: 'stopped', rocketnow: 'stopped' });
  });

  it('停止→再開→停止を両方へ送ると、どちらも最後の操作にそろう', async () => {
    for (const [press, when] of [[() => stop(['demaecan', 'rocketnow']), 0], [() => resume(['demaecan', 'rocketnow']), 10], [() => stop(['demaecan', 'rocketnow'], '60m'), 20]] as const) {
      at(NOW_SEC + when);
      const response = await press();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ sync: { demaecan: 'confirmed', rocketnow: 'confirmed' } });
    }
    expect(remote).toEqual({ demaecan: 'stopped', rocketnow: 'stopped' });
    expect(sent).toHaveLength(6);
    expect(state('rocketnow')).toMatchObject({ intake_status: 'stopped', stop_until: NOW_SEC + 20 + 3600 });
  });
});

describe('閲覧のみ', () => {
  it('閲覧のみの人が一覧を読んでも、期限の過ぎた停止を送らない（そろい具合は見える）', async () => {
    await stop(['demaecan']);
    at(EXPIRES);
    readOnly = true;
    const listed = await list();
    expect(listed.demaecan).toMatchObject({ intakeStatus: 'stopped', sync: 'sending' });
    expect(sent).toHaveLength(1);
  });
});

describe('毎分の処理', () => {
  /** 接続は環境×サービスで1つ。自動で送れるよう、店ごとに別のサービスを使う（同じサービスを2店が使うと自動では送らない）。 */
  function addStore(id: string, account: string, tenantPack: boolean, service: 'ubereats' | Service) {
    const tenant = tenantPack ? '00000000-0000-4000-8000-000000000008' : '00000000-0000-4000-8000-000000000009';
    testDb.raw.prepare(`INSERT OR IGNORE INTO tenants (id, name, feature_packs) VALUES (?, '別の統括', ?)`).run(tenant, tenantPack ? '["restaurant"]' : '[]');
    testDb.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
      VALUES (?, ?, '別の店', 'token', 'secret', 1, ?)`).run(account, `ch-${account}`, tenant);
    testDb.raw.prepare(`INSERT INTO rt_organizations (id, account_id, tenant_id, name) VALUES (?, ?, ?, '別の会社')`).run(`org-${id}`, account, tenant);
    testDb.raw.prepare(`INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id)
      VALUES (?, ?, '別の店', ?, '東京', 20, 'active', ?)`).run(id, `org-${id}`, id.toUpperCase(), account);
    testDb.raw.prepare(`INSERT INTO rt_delivery_service_states (account_id, store_id, service, intake_status, stop_until, version, created_at, updated_at)
      VALUES (?, ?, ?, 'stopped', ?, 1, ?, ?)`).run(account, id, service, EXPIRES, NOW_SEC, NOW_SEC);
  }

  it('対象が無い時は何も送らずに終わる', async () => {
    expect(await sweepIntakeSync(env, async () => true)).toEqual({ checked: 0, attempted: 0, failed: 0 });
    expect(sent).toHaveLength(0);
  });

  it('期限の過ぎた停止を拾い、1回の件数の上限を守り、使っていない店は外し、1店の失敗はほかへ広げない', async () => {
    const { restaurantDeliveryAllowedForAccount } = await import('../services/tenant-features.js');
    await stop(['demaecan']);
    addStore('store-b', 'account-b', true, 'rocketnow');
    addStore('store-off', 'account-off', false, 'ubereats');
    at(EXPIRES);
    const first = await sweepIntakeSync(env, (account) => restaurantDeliveryAllowedForAccount(env, account), { limit: 1 });
    // 上限は実際に送った数で数える（対象外の店は数えない）。上限に達したら残りは次の回。
    expect(first).toMatchObject({ attempted: 1 });
    expect(testDb.raw.prepare(`SELECT COUNT(*) AS n FROM rt_delivery_dispatches WHERE action = 'intake_resume'`).get()).toEqual({ n: 1 });
    let calls = 0;
    const result = await sweepIntakeSync(env, async (account) => {
      calls += 1;
      if (calls === 1) throw new Error('boom');
      return restaurantDeliveryAllowedForAccount(env, account);
    });
    expect(result.failed).toBe(1);
    await sweepIntakeSync(env, (account) => restaurantDeliveryAllowedForAccount(env, account));
    const resumedStores = testDb.raw.prepare(`SELECT DISTINCT store_id FROM rt_delivery_dispatches WHERE action = 'intake_resume' ORDER BY store_id`).all();
    expect(resumedStores).toEqual([{ store_id: 'store-b' }, { store_id: 'store-shibuya' }]);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
  });
});

describe('記録の列より前の行（DB の更新の前に書かれた行）', () => {
  function insertLegacy(id: string, status: string, createdAt: number) {
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at)
      VALUES (?, 'account-2', 'store-shibuya', 'demaecan', 'intake_stop', 'service', 'demaecan', ?, 0, ?, ?, ?)`)
      .run(id, status, createdAt, createdAt, createdAt);
  }

  it('前からの送信中・失敗の行は、当てた後に送り直さない（一斉の送り直しは起きない）', async () => {
    testDb.raw.prepare(`INSERT INTO rt_delivery_service_states (account_id, store_id, service, intake_status, version, created_at, updated_at)
      VALUES ('account-2', 'store-shibuya', 'demaecan', 'open', 3, 1, 1)`).run();
    insertLegacy('legacy-pending', 'pending', NOW_SEC - 3600);
    insertLegacy('legacy-failed', 'retryable_failed', NOW_SEC - 7200);
    const listed = await list();
    expect(syncOf(listed, 'demaecan')).toBe('confirmed');
    expect(await sweepIntakeSync(env, async () => true)).toEqual({ checked: 0, attempted: 0, failed: 0 });
    expect(sent).toHaveLength(0);
    expect(testDb.raw.prepare(`SELECT id, status, target_version FROM rt_delivery_dispatches ORDER BY id`).all()).toEqual([
      { id: 'legacy-failed', status: 'retryable_failed', target_version: null },
      { id: 'legacy-pending', status: 'pending', target_version: null },
    ]);
  });

  it('DB の更新の途中（列がまだ無い）でも一覧は読め、当てた後も前からの行は書き換えない', async () => {
    testDb.raw.exec(`DROP INDEX rt_delivery_dispatches_intake_version`);
    for (const column of ['target_version', 'reach', 'sent_stop_until', 'started_at_ms', 'completed_at_ms']) {
      testDb.raw.exec(`ALTER TABLE rt_delivery_dispatches DROP COLUMN ${column}`);
    }
    for (const column of ['needs_check_since', 'needs_check_version', 'checked_through_version']) {
      testDb.raw.exec(`ALTER TABLE rt_delivery_service_states DROP COLUMN ${column}`);
    }
    testDb.raw.prepare(`INSERT INTO rt_delivery_service_states (account_id, store_id, service, intake_status, stop_until, version, created_at, updated_at)
      VALUES ('account-2', 'store-shibuya', 'demaecan', 'stopped', ?, 2, 1, 1)`).run(EXPIRES);
    insertLegacy('legacy-pending', 'pending', NOW_SEC - 10);
    const before = await list();
    expect(before.demaecan).toMatchObject({ intakeStatus: 'stopped' });
    expect(before.demaecan).not.toHaveProperty('sync');
    testDb.raw.exec(readFileSync(new URL('../../../../packages/db/migrations/841_delivery_intake_sync.sql', import.meta.url), 'utf8'));
    expect(testDb.raw.prepare(`SELECT target_version, reach, started_at_ms FROM rt_delivery_dispatches WHERE id = 'legacy-pending'`).get())
      .toEqual({ target_version: null, reach: null, started_at_ms: null });
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', version: 2, needs_check_since: null, checked_through_version: null });
    expect(() => testDb.raw.prepare(`UPDATE rt_delivery_dispatches SET reach = 'maybe' WHERE id = 'legacy-pending'`).run()).toThrow(/CHECK/);
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
    expect(sent).toHaveLength(0);
  });
});

describe('前後の判断（DB の時刻）', () => {
  const base = { id: 'x', target_id: 'demaecan' as const, status: 'succeeded', reach: 'delivered' as const, target_version: 2, sent_stop_until: null, created_at: NOW_SEC - 120, completed_at: NOW_SEC - 120 };
  const stateRow = { intake_status: 'open' as const, stop_until: null, version: 2, needs_check_since: null, needs_check_version: null, checked_through_version: null };
  const stopRow = { ...base, id: 'stop', action: 'intake_stop' as const, sent_stop_until: NOW_SEC + 600, target_version: 1 };
  function resumeRow(startedAtMs: number | null) {
    return { ...base, id: 'resume', action: 'intake_resume' as const, started_at_ms: startedAtMs, completed_at_ms: 3000 };
  }

  it('前の返事 < 次の送り始め の時だけ、前が先に終わったとする（同じ値・記録なしは重なったとみなす）', () => {
    const stop = { ...stopRow, started_at_ms: 1000, completed_at_ms: 2000 };
    expect(analyzeIntake(stateRow, [stop, resumeRow(2001)], NOW_SEC).settled).toBe(true);
    expect(analyzeIntake(stateRow, [stop, resumeRow(2000)], NOW_SEC).settled).toBe(false);
    expect(analyzeIntake(stateRow, [stop, resumeRow(null)], NOW_SEC).settled).toBe(false);
    expect(analyzeIntake(stateRow, [{ ...stop, completed_at_ms: null }, resumeRow(5000)], NOW_SEC).settled).toBe(false);
  });

  it('DB の時計が止まって全部同じミリ秒でも、書いた順で前後が決まり、送り直しは増えない', async () => {
    testDb.raw.close();
    const frozen = new Date('2026-10-09T03:00:00.000Z');
    setUp({ now: () => frozen });
    expect((await stop(['demaecan'])).status).toBe(200);
    expect((await resume(['demaecan'])).status).toBe(200);
    expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
    expect(sent).toHaveLength(2);
    const rows = testDb.raw.prepare(`SELECT started_at_ms, completed_at_ms FROM rt_delivery_dispatches ORDER BY rowid`).all() as Array<{ started_at_ms: number; completed_at_ms: number }>;
    expect(rows[0]!.started_at_ms).toBe(frozen.getTime());
    expect(rows[0]!.completed_at_ms).toBeGreaterThan(rows[0]!.started_at_ms);
    expect(rows[1]!.started_at_ms).toBeGreaterThan(rows[0]!.completed_at_ms);
  });
});

describe('レビュー（Gemini）の再現', () => {
  /** 相手で効いた後に返事が時間切れになる送信。release まで待つ。 */
  function appliesThenTimesOut(service: Service, applied: 'open' | 'stopped') {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const reply: Reply = async () => {
      await gate;
      remote[service] = applied;
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    };
    return { reply, release };
  }
  async function sweep(allowed: (account: string) => Promise<boolean> = async () => true, limit?: number) {
    return sweepIntakeSync(env, allowed, { limit });
  }
  /** 画面が見た状態（一覧の版と確認の印）のまま［確かめました］を押す。 */
  async function ackSeen(service: Service, seen?: ListedService & { checkMark?: number }) {
    const entry = seen ?? (await list())[service] as ListedService & { checkMark?: number };
    return post('/intake/check-confirmed', { service, expectedVersion: entry.version, checkMark: entry.checkMark });
  }
  function insertOp(input: { id: string; store?: string; account?: string; service?: Service; action: 'intake_stop' | 'intake_resume'; status: string; reach: string | null;
    target: number; until?: number | null; startedMs?: number | null; completedMs?: number | null; createdAt?: number }) {
    const created = input.createdAt ?? NOW_SEC;
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, reach, attempts, requested_at, created_at, updated_at,
       completed_at, target_version, sent_stop_until, started_at_ms, completed_at_ms)
      VALUES (?, ?, ?, ?, ?, 'service', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(input.id, input.account ?? 'account-2', input.store ?? 'store-shibuya', input.service ?? 'demaecan', input.action, input.service ?? 'demaecan',
        input.status, input.reach, created, created, created, input.status === 'pending' ? null : created, input.target, input.until ?? null,
        input.startedMs ?? null, input.completedMs ?? null);
  }
  function seedState(input: { store?: string; account?: string; service?: Service; status: 'open' | 'stopped'; until?: number | null; version: number }) {
    testDb.raw.prepare(`INSERT INTO rt_delivery_service_states (account_id, store_id, service, intake_status, stop_until, version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, 1)`).run(input.account ?? 'account-2', input.store ?? 'store-shibuya', input.service ?? 'demaecan', input.status, input.until ?? null, input.version);
  }
  /** 開いたか分からない再開が残る停止（要確認）を、行で直接置く。 */
  function seedNeedsCheck(store = 'store-shibuya', account = 'account-2', service: Service = 'demaecan') {
    seedState({ store, account, service, status: 'stopped', until: NOW_SEC + 3600, version: 2 });
    insertOp({ id: `${store}-${service}-stop`, store, account, service, action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 2, until: NOW_SEC + 3600, startedMs: 5000, completedMs: 6000, createdAt: NOW_SEC - 30 });
    insertOp({ id: `${store}-${service}-resume`, store, account, service, action: 'intake_resume', status: 'failed', reach: 'unknown', target: 2, startedMs: 1000, completedMs: 2000, createdAt: NOW_SEC - 60 });
  }
  function addStoreWithTenant(id: string, account: string, pack: boolean) {
    const tenant = `tenant-${id}`;
    testDb.raw.prepare(`INSERT INTO tenants (id, name, feature_packs) VALUES (?, '別の統括', ?)`).run(tenant, pack ? '["restaurant"]' : '[]');
    testDb.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
      VALUES (?, ?, '別の店', 'token', 'secret', 1, ?)`).run(account, `ch-${account}`, tenant);
    testDb.raw.prepare(`INSERT INTO rt_organizations (id, account_id, tenant_id, name) VALUES (?, ?, ?, '別の会社')`).run(`org-${id}`, account, tenant);
    testDb.raw.prepare(`INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id)
      VALUES (?, ?, '別の店', ?, '東京', 20, 'active', ?)`).run(id, `org-${id}`, id.toUpperCase(), account);
  }

  /**
   * 最初の読み取り（状態・履歴・試みの数を同じ時点で読む batch）が終わった直後、呼び出し元へ返す前に run を割り込ませる。
   * 履歴と試みの数を別々に読む作りなら、この割り込みが「履歴は前・数は後」の食い違いになる。
   */
  function afterFirstSnapshot(run: () => Promise<unknown>) {
    const original = testDb.db.batch.bind(testDb.db);
    let first = true;
    const spy = vi.spyOn(testDb.db, 'batch').mockImplementation(async (statements) => {
      const result = await original(statements);
      if (first) {
        first = false;
        await run();
      }
      return result;
    });
    return () => spy.mockRestore();
  }

  it('同じ時点で読む：読んだ直後に別の実行が補正の停止を送り終えても、同じ停止を二重に送らない', async () => {
    const store = { id: 'store-shibuya', lineAccountId: 'account-2' };
    seedState({ status: 'stopped', until: EXPIRES, version: 2 });
    insertOp({ id: 'opposite', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 1, startedMs: 1000, completedMs: 2000 });
    let other: { attempts: number } | undefined;
    const restore = afterFirstSnapshot(async () => { other = await syncIntake(env, store, 'demaecan', NOW_SEC); });
    let first: { attempts: number };
    try {
      first = await syncIntake(env, store, 'demaecan', NOW_SEC);
    } finally {
      restore();
    }
    expect(other?.attempts).toBe(1);
    expect(first.attempts).toBe(0);
    expect(sent).toEqual([{ service: 'demaecan', action: 'stop', stopUntil: EXPIRES }]);
  });

  it('同じ時点で読む：一覧が読んだ直後に増えた試みは、その一覧の印では確かめられない', async () => {
    seedNeedsCheck();
    const restore = afterFirstSnapshot(async () => {
      insertOp({ id: 'unseen', action: 'intake_resume', status: 'failed', reach: 'unknown', target: 3, startedMs: 7000, completedMs: 8000 });
    });
    let seen: { sync: string; version: number; checkMark: number };
    try {
      seen = (await intakeViews(env, 'store-shibuya', ['demaecan'], NOW_SEC)).get('demaecan')!;
    } finally {
      restore();
    }
    expect(seen.sync).toBe('needs_check');
    const response = await ack('demaecan', seen.version, seen.checkMark);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'STALE_INTAKE' });
    expect(state('demaecan')?.checked_through_version).toBeNull();
  });

  it('独立：配備中に旧版の停止の成功が新しい再開より遅れて届いたら、自動では補正せず要確認にする', async () => {
    // 前の版の行は秒の時刻（Worker の時計）しか持たないので、DB の時計を Worker の時計にそろえる（本番ではどちらも今の時刻）。
    testDb.raw.close();
    setUp({ now: () => new Date() });
    seedState({ status: 'open', version: 1 });
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at)
      VALUES ('old-worker','account-2','store-shibuya','demaecan','intake_stop','service','demaecan','pending',0,?,?,?)`)
      .run(NOW_SEC, NOW_SEC, NOW_SEC);
    expect((await resume(['demaecan'])).status).toBe(200);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open', version: 2 });
    // 前版の送信が成功。前版が開始時に見た版は1なので、状態の更新は拒まれる。
    testDb.raw.prepare("UPDATE rt_delivery_dispatches SET status='succeeded', completed_at=? WHERE id='old-worker'").run(NOW_SEC + 2);
    expect(testDb.raw.prepare("UPDATE rt_delivery_service_states SET intake_status='stopped', stop_until=? WHERE store_id='store-shibuya' AND service='demaecan' AND version=1").run(EXPIRES).changes).toBe(0);
    remote.demaecan = 'stopped';
    at(NOW_SEC + 60);
    await sweep();
    expect(remote.demaecan).toBe('stopped');
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
  });

  it('独立：拒否の履歴で押し出された反対方向の成功を見落とさない', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 3 });
    insertOp({ id: 'late-resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2, startedMs: 100, completedMs: 300 });
    insertOp({ id: 'stop', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 3, until: EXPIRES, startedMs: 200, completedMs: 250 });
    for (let index = 0; index < 300; index++) {
      insertOp({ id: `refused-${index}`, action: 'intake_stop', status: 'failed', reach: 'rejected', target: 3, until: EXPIRES, startedMs: 1000 + index * 2, completedMs: 1001 + index * 2 });
    }
    expect((await sweep()).checked).toBe(1);
    expect(remote.demaecan).toBe('stopped');
  });

  it('独立：先頭の対象外が500件でもその先の期限切れを拾う', async () => {
    for (let index = 0; index < 500; index++) {
      addStoreWithTenant(`off-${index}`, `account-off-${index}`, false);
      // 同じ接続を使う店があると自動では送らない（⑤）ので、対象外の店は別のサービスに置く。
      seedState({ store: `off-${index}`, account: `account-off-${index}`, service: 'rocketnow', status: 'stopped', until: EXPIRES, version: 1 });
    }
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    insertOp({ id: 'already-tried', action: 'intake_resume', status: 'failed', reach: 'rejected', target: 2, startedMs: 1, completedMs: 2, createdAt: EXPIRES - 600 });
    at(EXPIRES);
    for (let round = 0; round < 3; round++) await sweep(async account => account === 'account-2');
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
  });

  it('独立：もう一店の自動再開で手で止めた別店の受付を開かない', async () => {
    addStoreWithTenant('store-b', 'account-b', true);
    expect((await stop(['demaecan'], '60m')).status).toBe(200);
    expect(remote.demaecan).toBe('stopped');
    seedState({ store: 'store-b', account: 'account-b', status: 'stopped', until: NOW_SEC + 30, version: 1 });
    at(NOW_SEC + 60);
    await sweep();
    // このテストのモック先は store-shibuya の受付。店を選ぶ識別子は自動再開のリクエストに無い。
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped' });
    expect(remote.demaecan).toBe('stopped');
  });

  it('独立：再開が何度も拒否されて受付が止まったままなら要確認を出す', async () => {
    expect((await stop(['demaecan'])).status).toBe(200);
    replies = [refused, refused, refused, refused];
    for (const minutes of [0, 1, 6, 21]) {
      at(EXPIRES + minutes * 60);
      await sweep();
    }
    expect(sent.filter(entry => entry.action === 'resume')).toHaveLength(4);
    expect(remote.demaecan).toBe('stopped');
    readOnly = true;
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
  });

  it('独立：ローカルD1で停止の自動再開と別サービスの確認記録が通る', async () => {
    const runtime = new Miniflare({
      modules: true,
      compatibilityDate: '2024-12-01',
      script: 'export default { fetch() { return new Response("local") } }',
      d1Databases: ['DB'],
    });
    try {
      seedState({ status: 'stopped', until: EXPIRES, version: 1 });
      seedNeedsCheck('store-shibuya', 'account-2', 'rocketnow');
      const d1 = await runtime.getD1Database('DB');
      const tables = testDb.raw.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name IN ('rt_delivery_service_states','rt_delivery_dispatches')").all() as Array<{ sql: string }>;
      await d1.batch(tables.map(({ sql }) => d1.prepare(sql)));
      for (const table of ['rt_delivery_service_states', 'rt_delivery_dispatches']) {
        const records = testDb.raw.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
        await d1.batch(records.map(row => {
          const cols = Object.keys(row);
          return d1.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...cols.map(col => row[col]));
        }));
      }
      const localEnv = { ...env, DB: d1 as unknown as D1Database };
      at(EXPIRES);
      expect(await sweepIntakeSync(localEnv, async () => true)).toMatchObject({ attempted: 1, failed: 0 });
      const { confirmIntakeChecked } = await import('../services/restaurant-delivery-intake-sync.js');
      const views = await intakeViews(localEnv, 'store-shibuya', ['demaecan', 'rocketnow'], EXPIRES);
      expect(views.get('demaecan')).toMatchObject({ sync: 'confirmed', version: 2 });
      const rocketnow = views.get('rocketnow')!;
      expect(rocketnow.sync).toBe('needs_check');
      expect(await confirmIntakeChecked(localEnv, { id: 'store-shibuya', lineAccountId: 'account-2' }, 'rocketnow', rocketnow, EXPIRES)).toEqual({ kind: 'confirmed', version: 3 });
    } finally {
      await runtime.dispose();
    }
  }, 15_000);

  it('H-1A: 自動の再開が相手で効いた後に時間切れでも、送っている間にもう一度止めた停止へそろう', async () => {
    await stop(['demaecan']);
    const late = appliesThenTimesOut('demaecan', 'open');
    replies = [late.reply];
    const background = backgroundCtx();
    at(EXPIRES);
    await list(background.ctx);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    at(EXPIRES + 5);
    expect((await stop(['demaecan'], '60m')).status).toBe(200);
    late.release();
    await background.done();
    expect(state('demaecan')).toMatchObject({ intake_status: 'stopped', stop_until: EXPIRES + 5 + 3600 });
    expect(remote.demaecan).toBe('stopped');
  });

  it('H-1B: 手動の再開が相手で効いた後に時間切れ（送っている間に停止が200）でも、停止へそろう', async () => {
    await stop(['demaecan']);
    const late = appliesThenTimesOut('demaecan', 'open');
    replies = [late.reply];
    const resuming = resume(['demaecan']);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    at(NOW_SEC + 5);
    expect((await stop(['demaecan'], '60m')).status).toBe(200);
    late.release();
    expect((await resuming).status).toBe(409);
    expect(remote.demaecan).toBe('stopped');
    expect(lastSent('demaecan')).toMatchObject({ action: 'stop', stopUntil: NOW_SEC + 5 + 3600 });
  });

  it('H-1C: 重なった200の後のそろえ直しが落ちても、毎分の処理が拾って停止を送る', async () => {
    seedState({ status: 'stopped', until: NOW_SEC + 6 * 3600, version: 3 });
    insertOp({ id: 'resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2, startedMs: 100, completedMs: 300, createdAt: NOW_SEC - 30 });
    insertOp({ id: 'stop', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 3, until: NOW_SEC + 6 * 3600, startedMs: 200, completedMs: 250, createdAt: NOW_SEC - 30 });
    remote.demaecan = 'open';
    await sweep();
    expect(remote.demaecan).toBe('stopped');
    expect(lastSent('demaecan')).toMatchObject({ action: 'stop', stopUntil: NOW_SEC + 6 * 3600 });
  });

  it('H-1D: 手動の停止が相手で効いた後に時間切れ（送っている間に再開が200）でも、再開へそろう', async () => {
    const late = appliesThenTimesOut('demaecan', 'stopped');
    replies = [late.reply];
    const stopping = stop(['demaecan']);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    at(NOW_SEC + 5);
    expect((await resume(['demaecan'])).status).toBe(200);
    late.release();
    await stopping;
    await sweep();
    expect(remote.demaecan).toBe('open');
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
  });

  it('H-2①: 最初の停止（状態の行が無い）で送信者が落ちた後も、［確かめました］で消せる', async () => {
    insertOp({ id: 'first', action: 'intake_stop', status: 'pending', reach: null, target: 1, until: NOW_SEC + 1800, startedMs: 1000, createdAt: NOW_SEC - 120 });
    const seen = (await list()).demaecan as ListedService & { checkMark?: number };
    expect(seen).toMatchObject({ version: 0, sync: 'needs_check' });
    const response = await ackSeen('demaecan', seen);
    expect(response.status).toBe(200);
    expect(syncOf(await list(), 'demaecan')).not.toBe('needs_check');
  });

  it('H-2②: 画面が見た後に起きた時間切れまで確認済みにしない', async () => {
    seedNeedsCheck();
    const seen = (await list()).demaecan as ListedService & { checkMark?: number };
    expect(seen.sync).toBe('needs_check');
    // 画面を開いた後に、停止の期限が来て自動の再開が時間切れになった。
    at(NOW_SEC + 3600);
    replies = [timeout];
    await list();
    const response = await ackSeen('demaecan', seen);
    expect(response.status).toBe(409);
    expect(state('demaecan')?.checked_through_version).toBeNull();
  });

  it('H-3A: 別のサービスの履歴が多くても、要確認が確認済みに化けない', async () => {
    seedNeedsCheck();
    for (let index = 0; index < 320; index += 1) {
      insertOp({ id: `rocket-${index}`, service: 'rocketnow', action: 'intake_resume', status: 'failed', reach: 'rejected', target: 1, startedMs: 10_000 + index, completedMs: 10_000 + index });
    }
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
  });

  it('H-3B: 同じサービスの履歴が多くても、要確認は消えない（印も残る）', async () => {
    seedNeedsCheck();
    await list();
    for (let index = 0; index < 320; index += 1) {
      insertOp({ id: `old-${index}`, action: 'intake_stop', status: 'failed', reach: 'rejected', target: 1, until: NOW_SEC + 3600, startedMs: 10_000 + index, completedMs: 10_000 + index });
    }
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
    await sweep();
    expect(state('demaecan')?.needs_check_since).not.toBeNull();
  });

  it('H-4①: 対象外の店が多くても、使っている店の期限の過ぎた停止を拾う', async () => {
    const { restaurantDeliveryAllowedForAccount } = await import('../services/tenant-features.js');
    for (let index = 0; index < 25; index += 1) {
      addStoreWithTenant(`store-off-${index}`, `account-off-${index}`, false);
      seedState({ store: `store-off-${index}`, account: `account-off-${index}`, service: 'rocketnow', status: 'stopped', until: EXPIRES, version: 1 });
    }
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    insertOp({ id: 'tried', action: 'intake_resume', status: 'failed', reach: 'rejected', target: 2, startedMs: 1, completedMs: 2, createdAt: EXPIRES });
    at(EXPIRES + 3600);
    for (let round = 0; round < 3; round += 1) await sweep((account) => restaurantDeliveryAllowedForAccount(env, account), 20);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
  });

  it('H-4②: 前の店の送信に時間がかかっても、次の店は今の時刻で送り始める（落ちた送信と取り違えない）', async () => {
    addStoreWithTenant('store-b', 'account-b', true);
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    seedState({ store: 'store-b', account: 'account-b', service: 'rocketnow', status: 'stopped', until: EXPIRES, version: 1 });
    replies = [async () => { at(EXPIRES + 70); throw new DOMException('timeout', 'TimeoutError'); }];
    at(EXPIRES);
    await sweep();
    const rows = testDb.raw.prepare(`SELECT store_id, created_at FROM rt_delivery_dispatches WHERE action = 'intake_resume' ORDER BY rowid`).all() as Array<{ store_id: string; created_at: number }>;
    expect(rows).toHaveLength(2);
    expect(rows[1]!.created_at).toBe(EXPIRES + 70);
  });

  it('G01・G02: ［確かめました］は押した店・サービスだけを確認済みにする', async () => {
    addStoreWithTenant('store-b', 'account-b', true);
    seedNeedsCheck();
    seedNeedsCheck('store-shibuya', 'account-2', 'rocketnow');
    seedNeedsCheck('store-b', 'account-b', 'demaecan');
    expect((await ackSeen('demaecan')).status).toBe(200);
    const others = testDb.raw.prepare(`SELECT store_id, service, checked_through_version FROM rt_delivery_service_states
      WHERE NOT (store_id = 'store-shibuya' AND service = 'demaecan') ORDER BY store_id, service`).all();
    expect(others).toEqual([
      { store_id: 'store-b', service: 'demaecan', checked_through_version: null },
      { store_id: 'store-shibuya', service: 'rocketnow', checked_through_version: null },
    ]);
  });

  it('G03: 読んだ後・書く前に送信が始まったら、［確かめました］は通さない', async () => {
    seedNeedsCheck();
    const seen = (await list()).demaecan as ListedService & { checkMark?: number };
    const original = testDb.db.prepare.bind(testDb.db);
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (sql.includes('checked_through_version = version + 1')) {
        testDb.raw.prepare(`UPDATE rt_delivery_dispatches SET status = 'pending', reach = NULL, created_at = ? WHERE id = 'store-shibuya-demaecan-stop'`).run(NOW_SEC);
      }
      return original(sql);
    });
    try {
      expect((await ackSeen('demaecan', seen)).status).toBe(409);
    } finally { spy.mockRestore(); }
    expect(state('demaecan')?.checked_through_version).toBeNull();
  });

  it('G04: 停止の期限の内でも、落ちた送信中の行を毎分の処理が拾って送り直す', async () => {
    seedState({ status: 'stopped', until: NOW_SEC + 3600, version: 1 });
    insertOp({ id: 'crashed', action: 'intake_stop', status: 'pending', reach: null, target: 1, until: NOW_SEC + 3600, startedMs: 1000, createdAt: NOW_SEC - 120 });
    await sweep();
    expect(lastSent('demaecan')).toMatchObject({ action: 'stop', stopUntil: NOW_SEC + 3600 });
  });

  it('G05: 停止の期限の内でも、結果が分からないまま残った停止を毎分の処理が送り直す', async () => {
    seedState({ status: 'stopped', until: NOW_SEC + 3600, version: 1 });
    insertOp({ id: 'unknown', action: 'intake_stop', status: 'retryable_failed', reach: 'unknown', target: 1, until: NOW_SEC + 3600, startedMs: 1000, completedMs: 2000, createdAt: NOW_SEC - 120 });
    await sweep();
    expect(lastSent('demaecan')).toMatchObject({ action: 'stop', stopUntil: NOW_SEC + 3600 });
  });

  it('L-2: 止めた・保管したアカウント、止めた統括には毎分の処理から送らない', async () => {
    const { restaurantDeliveryAllowedForAccount } = await import('../services/tenant-features.js');
    expect(await restaurantDeliveryAllowedForAccount(env, 'account-2')).toBe(true);
    testDb.raw.prepare(`UPDATE line_accounts SET archived_at = ? WHERE id = 'account-2'`).run(NOW_SEC);
    expect(await restaurantDeliveryAllowedForAccount(env, 'account-2')).toBe(false);
    testDb.raw.prepare(`UPDATE line_accounts SET archived_at = NULL, is_active = 0 WHERE id = 'account-2'`).run();
    expect(await restaurantDeliveryAllowedForAccount(env, 'account-2')).toBe(false);
    // 既定の統括は止められないので、別の統括の店で確かめる。
    addStoreWithTenant('store-c', 'account-c', true);
    expect(await restaurantDeliveryAllowedForAccount(env, 'account-c')).toBe(true);
    testDb.raw.prepare(`UPDATE tenants SET status = 'suspended' WHERE id = 'tenant-store-c'`).run();
    expect(await restaurantDeliveryAllowedForAccount(env, 'account-c')).toBe(false);
  });

  it('［確かめました］は、見ていた版か印のどちらかが古ければ通さない（要確認のある時）', async () => {
    seedNeedsCheck();
    const seen = (await list()).demaecan as ListedService & { checkMark: number };
    expect(seen).toMatchObject({ version: 2, sync: 'needs_check' });
    const oldVersion = await ack('demaecan', seen.version - 1, seen.checkMark);
    expect(await oldVersion.json()).toMatchObject({ code: 'STALE_INTAKE' });
    const oldMark = await ack('demaecan', seen.version, seen.checkMark - 1);
    expect(await oldMark.json()).toMatchObject({ code: 'STALE_INTAKE' });
    expect(state('demaecan')).toMatchObject({ version: 2, checked_through_version: null });
    expect((await ackSeen('demaecan', seen)).status).toBe(200);
  });

  it('［確かめました］は、要確認が無くても見ていた版か印が古ければ「読み直して」と返す', async () => {
    seedState({ status: 'open', version: 3 });
    const seen = (await list()).demaecan as ListedService & { checkMark: number };
    expect(seen.sync).not.toBe('needs_check');
    expect(await (await ack('demaecan', 2, seen.checkMark)).json()).toMatchObject({ code: 'STALE_INTAKE' });
    expect(await (await ack('demaecan', 3, seen.checkMark + 1)).json()).toMatchObject({ code: 'STALE_INTAKE' });
    expect(await (await ack('demaecan', 3, seen.checkMark)).json()).toMatchObject({ code: 'NOTHING_TO_CHECK' });
  });

  it('確認していない結果の分からない行を読み切れない（上限以上ある）時は、要確認にする', async () => {
    seedState({ status: 'open', version: 1 });
    const fill = (count: number, prefix: string) => {
      for (let index = 0; index < count; index += 1) {
        // 版は今の版以下にする（今の版より後の届かなかった試みは、断られ続けた時の要確認に数えるため）。
        insertOp({ id: `${prefix}-${index}`, action: 'intake_resume', status: 'failed', reach: 'unknown', target: 1, startedMs: 100 + index, completedMs: 100 + index, createdAt: NOW_SEC - 3600 });
      }
    };
    fill(499, 'unknown');
    expect(syncOf(await list(), 'demaecan')).not.toBe('needs_check');
    fill(1, 'last');
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
  });

  it('毎分の処理は、間隔を待って送らなかった店を上限に数えず、次の店へ送る', async () => {
    addStoreWithTenant('store-b', 'account-b', true);
    const later = EXPIRES + 3600;
    seedState({ store: 'store-b', account: 'account-b', service: 'rocketnow', status: 'stopped', until: EXPIRES, version: 1 });
    for (let index = 0; index < 3; index += 1) {
      insertOp({ id: `b-${index}`, store: 'store-b', account: 'account-b', service: 'rocketnow', action: 'intake_resume', status: 'failed', reach: 'rejected', target: 2, startedMs: 10 + index, completedMs: 10 + index, createdAt: later - 100 });
    }
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    insertOp({ id: 'a-0', action: 'intake_resume', status: 'failed', reach: 'rejected', target: 2, startedMs: 20, completedMs: 20, createdAt: later - 70 });
    at(later);
    expect(await sweep(async () => true, 1)).toMatchObject({ checked: 2, attempted: 1 });
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
  });

  it('毎分の処理は、店ごとに時刻を取り直して渡す', async () => {
    addStoreWithTenant('store-b', 'account-b', true);
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    seedState({ store: 'store-b', account: 'account-b', service: 'rocketnow', status: 'stopped', until: EXPIRES, version: 1 });
    at(EXPIRES);
    const times = [EXPIRES, EXPIRES + 5, EXPIRES + 70];
    await sweepIntakeSync(env, async () => true, { clock: () => times.shift() ?? EXPIRES + 70 });
    const rows = testDb.raw.prepare(`SELECT created_at FROM rt_delivery_dispatches WHERE action = 'intake_resume' ORDER BY rowid`).all();
    expect(rows).toEqual([{ created_at: EXPIRES + 5 }, { created_at: EXPIRES + 70 }]);
  });

  it('届いた望む操作の後に効いたかもしれない行を読み切れない（上限以上ある）時は、要確認にする', async () => {
    seedState({ status: 'stopped', until: NOW_SEC + 3600, version: 3 });
    insertOp({ id: 'stop', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 3, until: NOW_SEC + 3600, startedMs: 100, completedMs: 150 });
    const fill = (count: number, prefix: string) => {
      for (let index = 0; index < count; index += 1) {
        insertOp({ id: `${prefix}-${index}`, action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2, startedMs: 50, completedMs: 200 + index });
      }
    };
    readOnly = true;
    // 届いた停止の行も数に入るので、499 行（停止と合わせて 500 行）から読み切れない。
    fill(498, 'late');
    expect(syncOf(await list(), 'demaecan')).toBe('sending');
    fill(1, 'last');
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
  });

  it('前の版の Worker が送っている途中（版なしの送信中の行）は、版つきの行がまだ無くても自動では送らない', async () => {
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at)
      VALUES ('old-sending', 'account-2', 'store-shibuya', 'demaecan', 'intake_stop', 'service', 'demaecan', 'pending', 0, ?, ?, ?)`)
      .run(EXPIRES - 10, EXPIRES - 10, EXPIRES - 10);
    at(EXPIRES);
    await sweep();
    expect(sent).toHaveLength(0);
    at(EXPIRES + 61);
    await sweep();
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
  });

  it('毎分の処理は、送った店が後ろの候補にまた出ても、1回の処理で同じ店を2度見ない', async () => {
    addStoreWithTenant('store-b', 'account-b', true);
    seedState({ status: 'stopped', until: EXPIRES, version: 1 });
    seedState({ store: 'store-b', account: 'account-b', service: 'rocketnow', status: 'stopped', until: EXPIRES, version: 1 });
    // 結果が分からないと停止のまま候補に残り、待ちの時刻だけが進んで後ろのページにまた出る。
    replies = [timeout, timeout];
    at(EXPIRES);
    expect(await sweepIntakeSync(env, async () => true, { pageSize: 1 })).toEqual({ checked: 2, attempted: 2, failed: 0 });
    expect(sent).toHaveLength(2);
  });

  // 前の版の行（版なし）は、成功・失敗（HTTP 408 も断られたと同じ符号で残る）を問わず、望む状態と違えば自動では送らず要確認にする。
  it.each([
    { status: 'succeeded', errorCode: null, legacyOffset: 0, corrects: false },
    { status: 'failed', errorCode: 'delivery_rejected', legacyOffset: 3, corrects: false },
  ])('独立R3：旧送信の版なし台帳を実際の書式で処理する ($status)', async ({ status, errorCode, legacyOffset, corrects }) => {
    testDb.raw.close();
    setUp({ now: () => new Date() });
    seedState({ status: 'open', version: 1 });
    const legacyTime = NOW_SEC + legacyOffset;
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at)
      VALUES ('old-worker','account-2','store-shibuya','demaecan','intake_stop','service','demaecan','pending',0,?,?,?)`)
      .run(legacyTime, legacyTime, legacyTime);
    at(NOW_SEC + 3);
    expect((await resume(['demaecan'])).status).toBe(200);
    at(NOW_SEC + 5);
    // 旧 Worker は応答を後で受けても、開始時の秒を completed_at に書く。HTTP 408 も delivery_rejected の符号になる。
    testDb.raw.prepare(`UPDATE rt_delivery_dispatches SET status = ?, error_code = ?, attempts = 1,
      completed_at = ?, updated_at = ?, version = version + 1 WHERE id = 'old-worker'`)
      .run(status, errorCode, legacyTime, legacyTime);
    if (status === 'succeeded') {
      expect(testDb.raw.prepare("UPDATE rt_delivery_service_states SET intake_status='stopped', stop_until=? WHERE store_id='store-shibuya' AND service='demaecan' AND version=1").run(EXPIRES).changes).toBe(0);
    }
    remote.demaecan = 'stopped';
    at(NOW_SEC + 62);
    await sweep();
    if (corrects) {
      expect(remote.demaecan).toBe('open');
      expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }, { service: 'demaecan', action: 'resume' }]);
    } else {
      expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
      expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
      expect(state('demaecan')?.needs_check_since).not.toBeNull();
    }
  });

  it('前の版の行は、届いた結果でも60秒を過ぎても自動では補正を送らず、要確認にする', async () => {
    testDb.raw.close();
    setUp({ now: () => new Date() });
    seedState({ status: 'open', version: 1 });
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at)
      VALUES ('old-worker','account-2','store-shibuya','demaecan','intake_stop','service','demaecan','pending',0,?,?,?)`)
      .run(NOW_SEC, NOW_SEC, NOW_SEC);
    at(NOW_SEC + 3);
    expect((await resume(['demaecan'])).status).toBe(200);
    testDb.raw.prepare(`UPDATE rt_delivery_dispatches SET status = 'succeeded', attempts = 1, completed_at = ?, updated_at = ?, version = version + 1
      WHERE id = 'old-worker'`).run(NOW_SEC, NOW_SEC);
    remote.demaecan = 'stopped';
    at(NOW_SEC + 30);
    await sweep();
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
    at(NOW_SEC + 62);
    await sweep();
    at(NOW_SEC + 130);
    await sweep();
    expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
    expect(remote.demaecan).toBe('stopped');
    expect(syncOf(await list(), 'demaecan')).toBe('needs_check');
  });

  it.each(['pending', 'succeeded'])('独立R3：切り替え中の版なし停止を毎分の処理で拾う (%s)', async (legacyStatus) => {
    const isPending = legacyStatus === 'pending';
    const baseMs = NOW_SEC * 1000;
    const currentAction = isPending ? 'intake_resume' : 'intake_stop';
    seedState({ status: isPending ? 'open' : 'stopped', until: isPending ? null : EXPIRES, version: 2 });
    insertOp({ id: 'versioned', action: currentAction, status: 'succeeded', reach: 'delivered', target: 2,
      until: isPending ? null : EXPIRES, startedMs: baseMs, completedMs: baseMs + 10 });
    const legacyTime = NOW_SEC + 1;
    testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at, completed_at)
      VALUES ('legacy-stop','account-2','store-shibuya','demaecan','intake_stop','service','demaecan',?,1,?,?,?,?)`)
      .run(legacyStatus, legacyTime, legacyTime, legacyTime, isPending ? null : legacyTime);
    // 旧版の停止は違う期限で送り、版の競合で店の状態は更新できなかった。pending なら返事の記録前に停止した。
    expect((await intakeViews(env, 'store-shibuya', ['demaecan'], NOW_SEC + 62)).get('demaecan')?.settled).toBe(false);
    at(NOW_SEC + 62);
    // 版なしの停止は、落ちた物も届いた物も、自動では補正・再開せず要確認にする。
    expect(await sweep()).toMatchObject({ checked: 1, attempted: 0 });
    expect(sent).toEqual([]);
    expect(state('demaecan')?.needs_check_since).not.toBeNull();
    if (isPending) {
      expect(testDb.raw.prepare("SELECT status, reach FROM rt_delivery_dispatches WHERE id = 'legacy-stop'").get())
        .toMatchObject({ status: 'failed', reach: 'unknown' });
    }
  });

  describe('Codex独立R4', () => {
    const viewOf = async (storeId: string) => (await intakeViews(env, storeId, ['demaecan'], Math.floor(Date.now() / 1000))).get('demaecan')!;

    it.each(['確認の読み取り', '相手への印の保存'])('自動再開が届いた後に%sが一度だけ失敗しても両店に要確認が残る', async failure => {
      seedState({ status: 'stopped', until: EXPIRES, version: 1 });
      addStoreWithTenant('store-b', 'account-b', true);
      at(EXPIRES);
      const prepare = testDb.db.prepare.bind(testDb.db);
      let failed = false;
      const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
        // 共有の照合は印の保存と同じ batch に入れたので、その batch の最初の文を一度だけ失敗させる。
        if (failure === '確認の読み取り' && !failed && sql.includes('SELECT DISTINCT o.store_id, o.account_id')) {
          failed = true;
          throw new Error('一時的な読み取り失敗');
        }
        return prepare(sql);
      });
      if (failure === '相手への印の保存') {
        testDb.raw.exec(`CREATE TRIGGER overlap_failure BEFORE INSERT ON rt_delivery_dispatches
          WHEN NEW.error_code='delivery_shared_overlap' BEGIN SELECT RAISE(ABORT, '一時的な書き込み失敗'); END`);
      }
      replies = [async () => {
        const manual = await sendManualIntake(env, { id: 'store-b', lineAccountId: 'account-b' }, 'demaecan',
          { action: 'intake_stop', stopUntil: EXPIRES + 3600 }, EXPIRES, { requestedBy: 'owner-1' });
        expect(manual).toMatchObject({ kind: 'applied' });
        return ok();
      }];
      try {
        expect(await sweep()).toMatchObject({ failed: 1 });
      } finally {
        spy.mockRestore();
        testDb.raw.exec('DROP TRIGGER IF EXISTS overlap_failure');
      }
      expect(remote.demaecan).toBe('open');
      expect(sent.map(row => row.action)).toEqual(['resume', 'stop']);
      at(EXPIRES + 120);
      await sweep();
      await sweep();
      expect(sent).toHaveLength(2);
      const views = await Promise.all(['store-shibuya', 'store-b'].map(viewOf));
      expect(views.map(v => [v.sync, v.checkReason])).toEqual([
        ['needs_check', 'shared_overwrite'], ['needs_check', 'shared_overwrite'],
      ]);
    });

    it('自動の補正停止と別店の手動再開が重なっても理由は両店とも shared_overwrite', async () => {
      seedState({ status: 'stopped', until: EXPIRES, version: 2 });
      insertOp({ id: 'late-resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 1,
        startedMs: NOW_SEC * 1000, completedMs: NOW_SEC * 1000 + 1 });
      addStoreWithTenant('store-b', 'account-b', true);
      replies = [async () => {
        const manual = await sendManualIntake(env, { id: 'store-b', lineAccountId: 'account-b' }, 'demaecan',
          { action: 'intake_resume' }, NOW_SEC, { requestedBy: 'owner-1' });
        expect(manual).toMatchObject({ kind: 'applied' });
        return ok();
      }];
      expect(await sweep()).toMatchObject({ attempted: 1, failed: 0 });
      expect(remote.demaecan).toBe('stopped');
      expect(sent.map(row => row.action)).toEqual(['stop', 'resume']);
      const views = await Promise.all(['store-shibuya', 'store-b'].map(viewOf));
      expect(views.map(v => [v.sync, v.checkReason])).toEqual([
        ['needs_check', 'shared_overwrite'], ['needs_check', 'shared_overwrite'],
      ]);
    });

    it('旧版の408相当は61秒後も確認されていなければ自動で補正しない', async () => {
      seedState({ status: 'stopped', until: EXPIRES, version: 2 });
      insertOp({ id: 'current-stop', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 2,
        until: EXPIRES, startedMs: NOW_SEC * 1000, completedMs: NOW_SEC * 1000 + 1 });
      testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
        (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at, completed_at, error_code)
        VALUES ('old-408','account-2','store-shibuya','demaecan','intake_resume','service','demaecan','failed',1,?,?,?,?,'delivery_rejected')`)
        .run(...Array(4).fill(NOW_SEC + 1));
      at(NOW_SEC + 62);
      expect(await sweep()).toMatchObject({ attempted: 0 });
      expect(sent).toEqual([]);
      expect(await viewOf('store-shibuya')).toMatchObject({ busy: false, autoHold: true, sync: 'needs_check', checkReason: 'unconfirmed' });
    });

    it('確認済みの後から来た版なしの失敗は未確認のまま止める', async () => {
      seedNeedsCheck();
      expect((await ackSeen('demaecan')).status).toBe(200);
      expect(state('demaecan')?.checked_through_version).toBe(3);
      at(NOW_SEC + 1);
      testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
        (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at, completed_at, error_code)
        VALUES ('old-after-check','account-2','store-shibuya','demaecan','intake_resume','service','demaecan','failed',1,?,?,?,?,'delivery_rejected')`)
        .run(...Array(4).fill(NOW_SEC + 1));
      remote.demaecan = 'open';
      at(NOW_SEC + 62);
      await sweep();
      const view = await viewOf('store-shibuya');
      expect({ sent, autoHold: view.autoHold, sync: view.sync, reason: view.checkReason }).toEqual({
        sent: [], autoHold: true, sync: 'needs_check', reason: 'unconfirmed',
      });
    });
  });

  describe('確かめ待ち（自動の送信の共有の照合）', () => {
    it('照合の batch が落ちたら確かめ待ちのまま残り、そろったと出さず確認も通さず、次の見回りが照合だけをやり直す', async () => {
      seedState({ status: 'stopped', until: EXPIRES, version: 1 });
      at(EXPIRES);
      const prepare = testDb.db.prepare.bind(testDb.db);
      let failed = false;
      const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
        if (!failed && sql.includes('SELECT DISTINCT o.store_id, o.account_id')) {
          failed = true;
          throw new Error('一時的な書き込み失敗');
        }
        return prepare(sql);
      });
      try {
        expect(await sweep()).toMatchObject({ failed: 1 });
      } finally {
        spy.mockRestore();
      }
      expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
      const pendingCode = () => testDb.raw.prepare(`SELECT COUNT(*) AS n FROM rt_delivery_dispatches
        WHERE error_code = 'delivery_overlap_pending'`).get() as { n: number };
      expect(pendingCode().n).toBe(1);
      // 読むだけの表示（一覧の読み込みは照合のやり直しを始めるので、ここでは使わない）。
      const viewAt = async (time: number) => (await intakeViews(env, 'store-shibuya', ['demaecan'], time)).get('demaecan')!;
      const during = await viewAt(EXPIRES);
      expect(during).toMatchObject({ sync: 'sending', settled: false, checking: true });
      const pressed = await ackSeen('demaecan', { ...during, sync: during.sync } as unknown as ListedService & { checkMark?: number });
      expect(pressed.status).toBe(409);
      expect(await pressed.json()).toMatchObject({ code: 'INTAKE_SENDING' });
      expect(state('demaecan')?.checked_through_version ?? null).toBeNull();
      expect(await viewAt(EXPIRES + 61)).toMatchObject({ sync: 'needs_check', checkReason: 'unconfirmed' });
      at(EXPIRES + 61);
      await sweep();
      expect(sent).toHaveLength(1);
      expect(pendingCode().n).toBe(0);
      expect(syncOf(await list(), 'demaecan')).toBe('confirmed');
      expect(state('demaecan')).toMatchObject({ intake_status: 'open', needs_check_since: null });
    });

    it('返事の記録が書けずに送信中のまま残っても、閉じた後に確かめ待ちから照合をやり直し、両店に重なりを出す（送り直さない）', async () => {
      seedState({ status: 'stopped', until: EXPIRES, version: 1 });
      addStoreWithTenant('store-b', 'account-b', true);
      at(EXPIRES);
      const prepare = testDb.db.prepare.bind(testDb.db);
      // 返事の記録は、別の店の手動の操作（相手へ送っている間に終わる）が1回目、自動の再開が2回目。2回目だけを失敗させる。
      let finishes = 0;
      const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
        if (sql.includes('SET status = ?, error_code = CASE') && ++finishes === 2) throw new Error('一時的な書き込み失敗');
        return prepare(sql);
      });
      replies = [async () => {
        const manual = await sendManualIntake(env, { id: 'store-b', lineAccountId: 'account-b' }, 'demaecan',
          { action: 'intake_stop', stopUntil: EXPIRES + 3600 }, EXPIRES, { requestedBy: 'owner-1' });
        expect(manual).toMatchObject({ kind: 'applied' });
        return ok();
      }];
      try {
        await sweep();
      } finally {
        spy.mockRestore();
      }
      expect(finishes).toBe(2);
      expect(testDb.raw.prepare("SELECT status, error_code FROM rt_delivery_dispatches WHERE store_id = 'store-shibuya'").get())
        .toMatchObject({ status: 'pending', error_code: 'delivery_overlap_pending' });
      at(EXPIRES + 61);
      await sweep();
      await sweep();
      expect(sent.map(row => row.action)).toEqual(['resume', 'stop']);
      const views = await Promise.all(['store-shibuya', 'store-b'].map(async id =>
        (await intakeViews(env, id, ['demaecan'], EXPIRES + 61)).get('demaecan')!));
      expect(views.map(v => [v.sync, v.checkReason])).toEqual([
        ['needs_check', 'shared_overwrite'], ['needs_check', 'shared_overwrite'],
      ]);
    });

    it('補正の停止で照合が落ちたら、状態とそろっていても確かめ待ちの間はそろったと出さない', async () => {
      seedState({ status: 'stopped', until: EXPIRES, version: 2 });
      insertOp({ id: 'late-resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 1,
        startedMs: NOW_SEC * 1000, completedMs: NOW_SEC * 1000 + 1 });
      const prepare = testDb.db.prepare.bind(testDb.db);
      let failed = false;
      const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
        if (!failed && sql.includes('SELECT DISTINCT o.store_id, o.account_id')) {
          failed = true;
          throw new Error('一時的な書き込み失敗');
        }
        return prepare(sql);
      });
      try {
        await sweep();
      } finally {
        spy.mockRestore();
      }
      expect(sent).toEqual([{ service: 'demaecan', action: 'stop', stopUntil: EXPIRES }]);
      expect((await intakeViews(env, 'store-shibuya', ['demaecan'], NOW_SEC)).get('demaecan'))
        .toMatchObject({ sync: 'sending', settled: false, checking: true });
      // 期限の過ぎた停止も、そろっていない操作も無いので、毎分の処理は確かめ待ちの行だけを手がかりに拾う。
      at(NOW_SEC + 61);
      await sweep();
      expect(sent).toHaveLength(1);
      expect((await intakeViews(env, 'store-shibuya', ['demaecan'], NOW_SEC + 61)).get('demaecan'))
        .toMatchObject({ sync: 'confirmed', checking: false });
    });

    it('同じ接続の別の店に確かめ待ちが残る間は、こちらの店もそろったと出さず、確かめましたも通さない', async () => {
      seedState({ status: 'open', version: 1 });
      insertOp({ id: 'mine', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 1, startedMs: 1, completedMs: 2 });
      addStoreWithTenant('store-b', 'account-b', true);
      insertOp({ id: 'b-checking', store: 'store-b', account: 'account-b', action: 'intake_resume', status: 'succeeded', reach: 'delivered',
        target: 1, startedMs: 3, completedMs: 4 });
      testDb.raw.prepare("UPDATE rt_delivery_dispatches SET error_code = 'delivery_overlap_pending' WHERE id = 'b-checking'").run();
      const view = (await intakeViews(env, 'store-shibuya', ['demaecan'], NOW_SEC)).get('demaecan')!;
      // 共有の接続なので、そろっていない間は自動で送れない印（要確認）になる。そろったとは出さない。
      expect(view).toMatchObject({ sync: 'needs_check', settled: false });
      const pressed = await ackSeen('demaecan', { ...view } as unknown as ListedService & { checkMark?: number });
      expect(pressed.status).toBe(409);
      expect(await pressed.json()).toMatchObject({ code: 'INTAKE_SENDING' });
      testDb.raw.prepare("UPDATE rt_delivery_dispatches SET error_code = NULL WHERE id = 'b-checking'").run();
      expect((await intakeViews(env, 'store-shibuya', ['demaecan'], NOW_SEC)).get('demaecan')).toMatchObject({ sync: 'confirmed' });
    });
  });

  describe('版なしの行（版を数に直して比べない）', () => {
    function insertLegacy(id: string, action: 'intake_stop' | 'intake_resume', status: string, createdAt: number) {
      testDb.raw.prepare(`INSERT INTO rt_delivery_dispatches
        (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at, completed_at)
        VALUES (?, 'account-2', 'store-shibuya', 'demaecan', ?, 'service', 'demaecan', ?, 1, ?, ?, ?, ?)`)
        .run(id, action, status, createdAt, createdAt, createdAt, status === 'pending' ? null : createdAt);
    }
    const viewAt = async (time: number) => (await intakeViews(env, 'store-shibuya', ['demaecan'], time)).get('demaecan')!;

    it('確かめましたの後は、それより前の版なしの行で止めない（確認の境目より前は確認済み）', async () => {
      seedState({ status: 'open', version: 1 });
      insertOp({ id: 'resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 1, startedMs: 1, completedMs: 2 });
      insertLegacy('old-stop', 'intake_stop', 'succeeded', NOW_SEC + 1);
      expect(await viewAt(NOW_SEC + 2)).toMatchObject({ sync: 'needs_check', checkReason: 'unconfirmed', autoHold: true });
      at(NOW_SEC + 2);
      expect((await ackSeen('demaecan', { ...(await viewAt(NOW_SEC + 2)) } as unknown as ListedService & { checkMark?: number })).status).toBe(200);
      expect(await viewAt(NOW_SEC + 3)).toMatchObject({ sync: 'confirmed', needsCheck: false, autoHold: false });
    });

    it('望む状態と同じ版なしの失敗は、自動の送り直しの間隔に数えない', async () => {
      seedState({ status: 'stopped', until: EXPIRES, version: 1 });
      insertOp({ id: 'stop', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 1, until: EXPIRES, startedMs: 1, completedMs: 2 });
      insertLegacy('old-resume', 'intake_resume', 'failed', EXPIRES - 10);
      at(EXPIRES);
      await sweep();
      expect(sent).toEqual([{ service: 'demaecan', action: 'resume' }]);
    });

    it('送っている途中の版なしの行がある間は、画面の判定を通っても確かめましたを通さない', async () => {
      seedNeedsCheck();
      const seen = await viewAt(NOW_SEC);
      insertLegacy('old-pending', 'intake_resume', 'pending', NOW_SEC);
      const pressed = await ackSeen('demaecan', { ...seen, checkMark: seen.checkMark + 1 } as unknown as ListedService & { checkMark?: number });
      expect(pressed.status).toBe(409);
      expect(state('demaecan')?.checked_through_version ?? null).toBeNull();
    });

    it('後から今の状態の操作が届いていても、確認していない版なしの行は毎分の処理が拾って要確認の印を付ける', async () => {
      seedState({ status: 'open', version: 2 });
      insertLegacy('old-stop', 'intake_stop', 'succeeded', NOW_SEC + 20);
      insertOp({ id: 'resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2,
        startedMs: (NOW_SEC + 90) * 1000, completedMs: (NOW_SEC + 90) * 1000 + 1, createdAt: NOW_SEC + 70 });
      at(NOW_SEC + 100);
      await sweep();
      expect(sent).toEqual([]);
      expect(state('demaecan')?.needs_check_since).not.toBeNull();
    });

    it('新しい行が300件を超えても、確認していない版なしの行を読み落とさない', async () => {
      seedState({ status: 'open', version: 1 });
      insertOp({ id: 'resume-1', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 1, startedMs: 1, completedMs: 2 });
      insertLegacy('old-stop', 'intake_stop', 'succeeded', NOW_SEC + 1);
      insertOp({ id: 'resume-2', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 1,
        startedMs: (NOW_SEC + 100) * 1000, completedMs: (NOW_SEC + 100) * 1000 + 1, createdAt: NOW_SEC + 100 });
      for (let index = 0; index < 300; index++) {
        insertOp({ id: `refused-${index}`, action: 'intake_resume', status: 'failed', reach: 'rejected', target: 1,
          startedMs: (NOW_SEC + 101) * 1000 + index * 2, completedMs: (NOW_SEC + 101) * 1000 + index * 2 + 1, createdAt: NOW_SEC + 101 });
      }
      expect(await viewAt(NOW_SEC + 200)).toMatchObject({ sync: 'needs_check', checkReason: 'unconfirmed', autoHold: true });
    });

    it('確認済みの重なりの印は、もう要確認にしない', async () => {
      seedState({ status: 'open', version: 2 });
      testDb.raw.prepare("UPDATE rt_delivery_service_states SET checked_through_version = 2 WHERE store_id = 'store-shibuya'").run();
      insertOp({ id: 'overlap', action: 'intake_resume', status: 'failed', reach: 'unknown', target: 2, startedMs: 1, completedMs: 2 });
      testDb.raw.prepare("UPDATE rt_delivery_dispatches SET error_code = 'delivery_shared_overlap' WHERE id = 'overlap'").run();
      insertOp({ id: 'resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2, startedMs: 3, completedMs: 4 });
      expect(await viewAt(NOW_SEC)).toMatchObject({ sync: 'confirmed', checkReason: null });
    });
  });

  describe('店を区別できない接続（環境×サービスで1つ）', () => {
    it('止めた統括・保管したアカウントの店でも、同じサービスを使ったことがあれば自動では送らず要確認（理由だけ返す）', async () => {
      seedState({ status: 'stopped', until: EXPIRES, version: 1 });
      addStoreWithTenant('store-z', 'account-z', false);
      testDb.raw.prepare(`UPDATE tenants SET status = 'suspended' WHERE id = 'tenant-store-z'`).run();
      testDb.raw.prepare(`UPDATE line_accounts SET archived_at = ?, is_active = 0 WHERE id = 'account-z'`).run(NOW_SEC);
      insertOp({ id: 'z-old', store: 'store-z', account: 'account-z', action: 'intake_stop', status: 'failed', reach: 'rejected', target: 1, until: NOW_SEC + 60, startedMs: 1, completedMs: 2, createdAt: NOW_SEC - 86_400 * 30 });
      at(EXPIRES);
      expect(await sweep()).toMatchObject({ attempted: 0 });
      expect(sent).toHaveLength(0);
      const listed = (await list()).demaecan as ListedService & { checkReason?: string };
      expect(listed).toMatchObject({ sync: 'needs_check', checkReason: 'auto_blocked' });
      expect(JSON.stringify(listed)).not.toMatch(/store-z|account-z|別の/);
      const since = state('demaecan')?.needs_check_since;
      expect(since).not.toBeNull();
      at(EXPIRES + 600);
      await sweep();
      expect(state('demaecan')?.needs_check_since).toBe(since);
      const pressed = await ackSeen('demaecan');
      expect(pressed.status).toBe(409);
      expect(await pressed.json()).toMatchObject({ code: 'INTAKE_AUTO_BLOCKED' });
    });

    it('読んだ後・送り始める前に2店目がつながったら、自動では送らない', async () => {
      seedState({ status: 'stopped', until: EXPIRES, version: 1 });
      addStoreWithTenant('store-b', 'account-b', true);
      at(EXPIRES);
      const restore = afterFirstSnapshot(async () => {
        seedState({ store: 'store-b', account: 'account-b', status: 'open', version: 1 });
      });
      try {
        expect((await syncIntake(env, { id: 'store-shibuya', lineAccountId: 'account-2' }, 'demaecan', EXPIRES)).attempts).toBe(0);
      } finally {
        restore();
      }
      expect(sent).toHaveLength(0);
      expect(state('demaecan')).toMatchObject({ intake_status: 'stopped' });
    });

    it('独立R3：自動再開の台帳の直後に別店が手動で停止したら、別店を開かない', async () => {
      seedState({ status: 'stopped', until: EXPIRES, version: 1 });
      addStoreWithTenant('store-b', 'account-b', true);
      at(EXPIRES);
      const prepare = testDb.db.prepare.bind(testDb.db);
      let interrupted = false;
      const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
        const stmt = prepare(sql);
        if (!sql.startsWith('INSERT INTO rt_delivery_dispatches') || !sql.includes("'intake_resume'") || !sql.includes('NOT EXISTS')) return stmt;
        const bind = stmt.bind.bind(stmt);
        stmt.bind = (...values) => {
          const bound = bind(...values);
          const run = bound.run.bind(bound);
          bound.run = async <T = unknown>() => {
            const result = await run<T>();
            if (!interrupted && result.meta.changes === 1) {
              interrupted = true;
              const manual = await sendManualIntake(env, { id: 'store-b', lineAccountId: 'account-b' }, 'demaecan',
                { action: 'intake_stop', stopUntil: EXPIRES + 3600 }, EXPIRES, { requestedBy: 'owner-1' });
              expect(manual).toMatchObject({ kind: 'applied' });
            }
            return result;
          };
          return bound;
        };
        return stmt;
      });
      try {
        await syncIntake(env, { id: 'store-shibuya', lineAccountId: 'account-2' }, 'demaecan', EXPIRES);
      } finally {
        spy.mockRestore();
      }
      expect(remote.demaecan).toBe('stopped');
      expect(sent).toEqual([{ service: 'demaecan', action: 'stop', stopUntil: EXPIRES + 3600 }]);
    });

    it('送る直前の確かめの後に別店が手動で停止しても、送った後の確かめで両方の店を要確認にし（1回だけ）、自動で止め直さない', async () => {
      seedState({ status: 'stopped', until: EXPIRES, version: 1 });
      addStoreWithTenant('store-b', 'account-b', true);
      at(EXPIRES);
      const prepare = testDb.db.prepare.bind(testDb.db);
      let interrupted = false;
      // 直前の確かめ（AS other_store）が「ほかの店なし」と答えた後、HTTP の前に店Bの手動の停止を割り込ませる（防げない1秒未満の隙間）。
      const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
        const stmt = prepare(sql);
        if (!sql.includes('AS other_store')) return stmt;
        const bind = stmt.bind.bind(stmt);
        stmt.bind = (...values) => {
          const bound = bind(...values);
          const first = bound.first.bind(bound);
          bound.first = (async () => {
            const result = await first();
            if (!interrupted) {
              interrupted = true;
              const manual = await sendManualIntake(env, { id: 'store-b', lineAccountId: 'account-b' }, 'demaecan',
                { action: 'intake_stop', stopUntil: EXPIRES + 3600 }, EXPIRES, { requestedBy: 'owner-1' });
              expect(manual).toMatchObject({ kind: 'applied' });
            }
            return result;
          }) as typeof bound.first;
          return bound;
        };
        return stmt;
      });
      try {
        await syncIntake(env, { id: 'store-shibuya', lineAccountId: 'account-2' }, 'demaecan', EXPIRES);
      } finally {
        spy.mockRestore();
      }
      expect(sent).toEqual([{ service: 'demaecan', action: 'stop', stopUntil: EXPIRES + 3600 }, { service: 'demaecan', action: 'resume' }]);
      const viewOf = async (storeId: string) => (await intakeViews(env, storeId, ['demaecan'], EXPIRES + 1)).get('demaecan')!;
      expect(await viewOf('store-shibuya')).toMatchObject({ sync: 'needs_check', checkReason: 'shared_overwrite' });
      expect(await viewOf('store-b')).toMatchObject({ sync: 'needs_check', checkReason: 'shared_overwrite' });
      at(EXPIRES + 120);
      await sweep();
      await sweep();
      // 自動で止め直さない・知らせ（店Bの要確認の記録）は1回だけ。
      expect(sent).toHaveLength(2);
      const marks = testDb.raw.prepare(`SELECT store_id, COUNT(*) AS n FROM rt_delivery_dispatches WHERE error_code = 'delivery_shared_overlap' GROUP BY store_id ORDER BY store_id`).all();
      expect(marks).toEqual([{ store_id: 'store-b', n: 1 }, { store_id: 'store-shibuya', n: 1 }]);
      const since = testDb.raw.prepare(`SELECT store_id, needs_check_since FROM rt_delivery_service_states WHERE service = 'demaecan' ORDER BY store_id`).all() as Array<{ needs_check_since: number | null }>;
      expect(since.every((row) => row.needs_check_since !== null)).toBe(true);
    });

    it('補正の停止（自動の停止）も、別の店が使う接続では送らない。手で押した停止・再開は今までどおり送る', async () => {
      seedState({ status: 'stopped', until: NOW_SEC + 6 * 3600, version: 3 });
      insertOp({ id: 'resume', action: 'intake_resume', status: 'succeeded', reach: 'delivered', target: 2, startedMs: 100, completedMs: 300, createdAt: NOW_SEC - 30 });
      insertOp({ id: 'stop', action: 'intake_stop', status: 'succeeded', reach: 'delivered', target: 3, until: NOW_SEC + 6 * 3600, startedMs: 200, completedMs: 250, createdAt: NOW_SEC - 30 });
      addStoreWithTenant('store-b', 'account-b', true);
      seedState({ store: 'store-b', account: 'account-b', status: 'open', version: 1 });
      await sweep();
      expect(sent).toHaveLength(0);
      expect(((await list()).demaecan as ListedService & { checkReason?: string }).checkReason).toBe('auto_blocked');
      expect((await resume(['demaecan'])).status).toBe(200);
      expect(lastSent('demaecan')).toMatchObject({ action: 'resume' });
    });
  });
});

describe('毎分の処理の時間の上限', () => {
  it('時間の上限を使い切ったら、残りは次の回に回す（送らない）', async () => {
    await stop(['demaecan']);
    at(EXPIRES);
    expect(await sweepIntakeSync(env, async () => true, { budgetMs: 0 })).toMatchObject({ attempted: 0 });
    expect(sent).toHaveLength(1);
    expect(await sweepIntakeSync(env, async () => true)).toMatchObject({ attempted: 1 });
    expect(state('demaecan')).toMatchObject({ intake_status: 'open' });
  });
});
