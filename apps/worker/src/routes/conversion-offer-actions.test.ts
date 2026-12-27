/*
 * 成果承認の確定で案件の動作（タグ付与・シナリオ開始）を実行する。
 *
 * 実DB（better-sqlite3 + bootstrap.sql）に実物の conversions ルートを当てる。
 * モックは LINE 通知と staff の注入だけ。付与・登録・台帳の経路は本物のまま通す。
 *   - 同一アカウントの正常系でタグ付与とシナリオ開始が走る
 *   - 同じ判断の再送は二重付与・二重開始にならない（完了済み購読も含む）
 *   - 他アカウント・無効な参照は黙って実行せず、失敗として返す
 *   - 片方だけ成功した部分失敗は成功表示せず、再送で未完だけ修復する
 *   - 一括承認でも未完は succeeded に混ぜない
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { limitD1Patterns } from '../test-utils/d1-pattern-limit.js';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { countApprovalNotices, listApprovalNotices } from '@line-crm/db';

const notifyAffiliateApproval = vi.fn().mockResolvedValue(undefined);
vi.mock('../services/affiliate-notifier.js', () => ({ notifyAffiliateApproval }));

const { conversions } = await import('./conversions.js');

let sqlite: SqliteD1;

const owner: AuthenticatedStaff = {
  id: 'owner-1', name: '統括1のオーナー', role: 'owner', readOnly: false, tenantId: 'tenant-1',
};
const otherTenantOwner: AuthenticatedStaff = {
  id: 'owner-2', name: '統括2のオーナー', role: 'owner', readOnly: false, tenantId: 'tenant-2',
};

function app(staff: AuthenticatedStaff, db: D1Database = sqlite.db) {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.env = { DB: db } as Env['Bindings'];
    c.set('staff', staff);
    await next();
  });
  instance.route('/', conversions);
  return instance;
}

function patch(eventId: string, body: unknown, staff: AuthenticatedStaff = owner, db?: D1Database) {
  return app(staff, db ?? sqlite.db).request(`/api/conversions/events/${eventId}/approval`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function listApprovals(status: 'pending' | 'approved' | 'rejected', staff: AuthenticatedStaff = owner) {
  return app(staff).request(`/api/conversions/approvals?status=${status}`);
}

function bulk(items: unknown, staff: AuthenticatedStaff = owner, db?: D1Database) {
  return app(staff, db ?? sqlite.db).request('/api/conversions/approvals/bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items }),
  });
}

/**
 * 台帳 (friend_tag_side_effect_runs) の「未完を読む」SELECT だけを落とす DB。
 * 付与の書き込み・工程予約は通し、読み取りだけ失敗させる。
 */
function dbWithFailingLedgerRead(): D1Database {
  const inner = sqlite.db;
  const isUnfinishedRead = (sql: string) =>
    sql.includes('FROM friend_tag_side_effect_runs') && sql.includes("status != 'completed'");
  return {
    prepare(sql: string) {
      if (isUnfinishedRead(sql)) {
        const fail = async (): Promise<never> => {
          throw new Error('台帳の読み取りが落ちた想定');
        };
        return { bind: () => ({ all: fail, first: fail, run: fail, raw: fail }) };
      }
      return inner.prepare(sql);
    },
    batch: (stmts: D1PreparedStatement[]) => inner.batch(stmts),
    exec: (q: string) => inner.exec(q),
    dump: () => inner.dump(),
    withSession: (constraint?: unknown) =>
      typeof inner.withSession === 'function' ? inner.withSession(constraint as never) : (undefined as never),
  } as unknown as D1Database;
}

function count(sql: string, ...binds: unknown[]): number {
  const row = sqlite.raw.prepare(sql).get(...binds as never[]) as { n: number };
  return row.n;
}

const TS = '2026-09-01T00:00:00.000Z';

function seedBase(): void {
  const raw = sqlite.raw;
  raw.prepare(`INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括1')`).run();
  raw.prepare(`INSERT INTO tenants (id, name) VALUES ('tenant-2', '統括2')`).run();
  for (const [id, tenant] of [['acc-1', 'tenant-1'], ['acc-2', 'tenant-1'], ['acc-3', 'tenant-2']] as const) {
    raw.prepare(
      `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
       VALUES (?, ?, ?, 'token', 'secret', 1, ?)`,
    ).run(id, `channel-${id}`, id, tenant);
  }
  for (const [id, name, role, key, tenant, scope, keys] of [
    ['owner-1', '統括1のオーナー', 'owner', 'key-owner-1', 'tenant-1', 'all', '[]'],
    ['owner-2', '統括2のオーナー', 'owner', 'key-owner-2', 'tenant-2', 'all', '[]'],
  ] as const) {
    raw.prepare(
      `INSERT INTO staff_members (id, name, role, api_key, tenant_id, account_scope, permission_keys)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, name, role, key, tenant, scope, keys);
  }
  raw.prepare(
    `INSERT INTO conversion_points (id, name, event_type, line_account_id) VALUES ('cp-1', '購入', 'purchase', 'acc-1')`,
  ).run();
  insertFriend(raw, 'fr-1', { line_account_id: 'acc-1' });
  raw.prepare(
    `INSERT INTO affiliates (id, name, code, tenant_id, line_account_id) VALUES ('aff-1', '紹介者1', 'CODE1', 'tenant-1', 'acc-1')`,
  ).run();
}

function seedTag(id: string, accountId: string, status = 'active'): void {
  sqlite.raw.prepare(
    `INSERT INTO tags (id, name, line_account_id, status, normalized_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, `タグ-${id}`, accountId, status, `tag-${id}`, TS);
}

/**
 * 公開版つきのシナリオを作る。steps='[]' なら購読は即 completed になる
 * （再送冪等の要となる角ケース）。
 */
function seedScenario(
  id: string,
  accountId: string,
  options: { isActive?: number; published?: boolean; steps?: string } = {},
): void {
  const published = options.published !== false;
  const versionId = published ? `sv-${id}` : null;
  sqlite.raw.prepare(
    `INSERT INTO scenarios (id, name, trigger_type, is_active, delivery_mode, allow_concurrent,
                            created_at, updated_at, line_account_id, current_published_version_id)
     VALUES (?, ?, 'manual', ?, 'relative', 1, ?, ?, ?, ?)`,
  ).run(id, `シナリオ-${id}`, options.isActive ?? 1, TS, TS, accountId, versionId);
  if (published) {
    sqlite.raw.prepare(
      `INSERT INTO scenario_versions
         (id, scenario_id, version_number, delivery_mode, steps_snapshot, actions_snapshot,
          status, published_at, created_at, updated_at)
       VALUES (?, ?, 1, 'relative', ?, '[]', 'published', ?, ?, ?)`,
    ).run(versionId, id, options.steps ?? '[]', TS, TS, TS);
  }
}

function seedOffer(
  id: string,
  accountId: string,
  refs: { tagId?: string | null; scenarioId?: string | null; isActive?: boolean } = {},
): void {
  sqlite.raw.prepare(
    `INSERT INTO affiliate_offers
       (id, name, description, reward_amount, reward_miles, mileage_program_id,
        line_account_id, tag_id, scenario_id, is_active, created_at)
     VALUES (?, ?, NULL, 1000, 0, 'default', ?, ?, ?, ?, ?)`,
  ).run(id, `案件-${id}`, accountId, refs.tagId ?? null, refs.scenarioId ?? null, refs.isActive === false ? 0 : 1, TS);
}

function seedLink(refCode: string, offerId: string | null): void {
  sqlite.raw.prepare(
    `INSERT INTO affiliate_links (id, affiliate_id, ref_code, label, line_account_id, offer_id, is_active, created_at)
     VALUES (?, 'aff-1', ?, ?, 'acc-1', ?, 1, ?)`,
  ).run(`link-${refCode}`, refCode, refCode, offerId, TS);
}

function seedEvent(id: string, refCode: string | null): void {
  sqlite.raw.prepare(
    `INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, created_at)
     VALUES (?, 'cp-1', 'fr-1', 'aff-1', ?, ?)`,
  ).run(id, refCode, TS);
}

beforeEach(() => {
  vi.clearAllMocks();
  sqlite = createTestD1();
  seedBase();
});

describe('N-212 承認確定時の案件動作', () => {
  test('正常系: 承認でタグ付与・シナリオ開始が走り、副作用台帳は全工程完了になる', async () => {
    seedTag('tag-a', 'acc-1');
    seedScenario('scn-a', 'acc-1', {
      steps: JSON.stringify([
        { version_step_id: 'sv-a-1', step_order: 0, delay_minutes: 1440, message_type: 'text', message_content: 'こんにちは', is_draft: 0 },
      ]),
    });
    seedOffer('off-1', 'acc-1', { tagId: 'tag-a', scenarioId: 'scn-a' });
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-1', 'REF-OK');

    const res = await patch('ev-1', { status: 'approved', expectedStatus: 'pending' });
    expect(res.status).toBe(200);

    expect(count(`SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id='fr-1' AND tag_id='tag-a'`)).toBe(1);
    const enrollment = sqlite.raw.prepare(
      `SELECT status FROM friend_scenarios WHERE friend_id='fr-1' AND scenario_id='scn-a'`,
    ).get() as { status: string } | undefined;
    expect(enrollment?.status).toBe('active');
    // 台帳の3工程は全部完了。未完が残る形で成功にはしない。
    const runs = sqlite.raw.prepare(
      `SELECT step_key, status FROM friend_tag_side_effect_runs WHERE friend_id='fr-1' AND tag_id='tag-a' ORDER BY step_key`,
    ).all() as { step_key: string; status: string }[];
    expect(runs.map((r) => `${r.step_key}:${r.status}`)).toEqual([
      'event_tag_change:completed',
      'mileage:completed',
      'scenario_enroll:completed',
    ]);
  });

  test('同じ承認の再送は冪等: 完了済み購読でも二重付与・二重開始にならない', async () => {
    seedTag('tag-a', 'acc-1');
    // 通0本のシナリオは購読が即 completed になる。再送で dup 判定をすり抜ける
    // 角ケースなので、これで二重開始を確かめる。
    seedScenario('scn-a', 'acc-1');
    seedOffer('off-1', 'acc-1', { tagId: 'tag-a', scenarioId: 'scn-a' });
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-1', 'REF-OK');

    const first = await patch('ev-1', { status: 'approved', expectedStatus: 'pending' });
    expect(first.status).toBe(200);
    expect(count(`SELECT COUNT(*) AS n FROM friend_scenarios WHERE friend_id='fr-1' AND scenario_id='scn-a'`)).toBe(1);

    // 画面の再送と同じ形（一覧に approved で見えているので expectedStatus=approved）。
    const retry = await patch('ev-1', { status: 'approved', expectedStatus: 'approved' });
    expect(retry.status).toBe(200);
    const body = (await retry.json()) as { data: { alreadySet?: boolean } };
    expect(body.data.alreadySet).toBe(true);

    expect(count(`SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id='fr-1' AND tag_id='tag-a'`)).toBe(1);
    expect(count(`SELECT COUNT(*) AS n FROM friend_scenarios WHERE friend_id='fr-1' AND scenario_id='scn-a'`)).toBe(1);
  });

  test('他アカウント・アーカイブ済み・不存在のタグを結んだ古い案件は実行せず、失敗として返す', async () => {
    seedTag('tag-b', 'acc-2');
    seedTag('tag-old', 'acc-1', 'archived');
    // 保存時検査をすり抜けた古い不正参照を直に再現する。
    for (const tagId of ['tag-b', 'tag-old', 'tag-missing']) {
      const eventId = `ev-${tagId}`;
      seedOffer(`off-${tagId}`, 'acc-1', { tagId });
      seedLink(`REF-${tagId}`, `off-${tagId}`);
      seedEvent(eventId, `REF-${tagId}`);

      const res = await patch(eventId, { status: 'approved', expectedStatus: 'pending' });
      // 422 を期待する — fetchApi が本文の文言を運用者へ通すのは
      // {400,409,422,428} だけ。500 だと理由が潰れて画面に届かない。
      expect(res.status).toBe(422);
      const body = (await res.json()) as { success: boolean; code: string; data: { actionFailures: { action: string; refId: string; retryable: boolean }[] } };
      expect(body.success).toBe(false);
      expect(body.code).toBe('offer_actions_incomplete');
      expect(body.data.actionFailures).toEqual([
        { action: 'tag', refId: tagId, reason: expect.any(String), retryable: false },
      ]);

      // タグは付いていない。承認そのものは残る（部分の状態は消さない）。
      expect(count(`SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id='fr-1' AND tag_id=?`, tagId)).toBe(0);
      const status = sqlite.raw.prepare(`SELECT approval_status FROM conversion_events WHERE id=?`).get(eventId) as { approval_status: string };
      expect(status.approval_status).toBe('approved');
    }

    // 運用者が見る通知センターへ成果×動作ごとに1件残る。再送しても増えない。
    expect(count(`SELECT COUNT(*) AS n FROM notifications WHERE event_type='affiliate_offer_action_failed'`)).toBe(3);
    await patch('ev-tag-b', { status: 'approved', expectedStatus: 'approved' });
    expect(count(`SELECT COUNT(*) AS n FROM notifications WHERE event_type='affiliate_offer_action_failed'`)).toBe(3);
  });

  function seedBrokenTag(n: number, tagId = `tag-gone-${n}`, account = 'acc-1') {
    seedOffer(`off-n${n}`, account, { tagId });
    seedLink(`REF-N${n}`, `off-n${n}`);
    // 本番の成果 ID は UUID。短い ID では、長い模様を断られる不具合が出ない。
    const eventId = `33333333-3333-4333-8333-33333333333${n}`;
    seedEvent(eventId, `REF-N${n}`);
    return eventId;
  }
  const notices = () => sqlite.raw.prepare(
    `SELECT line_account_id, json_extract(metadata,'$.conversionEventId') AS event, json_extract(metadata,'$.refId') AS ref,
            json_extract(metadata,'$.reason') AS reason
       FROM notifications WHERE event_type='affiliate_offer_action_failed' AND json_valid(metadata) ORDER BY rowid`,
  ).all() as { line_account_id: string | null; event: string; ref: string; reason: string }[];

  test('2件目からの失敗も通知に残り、同じ失敗の再送・同時の再送では増えない', async () => {
    limitD1Patterns(sqlite.raw);
    const ids = [1, 2, 3].map((n) => seedBrokenTag(n));
    for (const id of ids) expect((await patch(id, { status: 'approved', expectedStatus: 'pending' })).status).toBe(422);
    expect(notices().map((n) => n.event)).toEqual(ids);
    expect(notices().every((n) => n.line_account_id === 'acc-1')).toBe(true);

    await Promise.all([...ids, ...ids].map((id) => patch(id, { status: 'approved', expectedStatus: 'approved' })));
    expect(notices()).toHaveLength(3);
  });

  test('同じ成果でも、参照先か理由が違えば別の失敗として残る', async () => {
    const id = seedBrokenTag(1);
    await patch(id, { status: 'approved', expectedStatus: 'pending' });
    sqlite.raw.prepare(`UPDATE affiliate_offers SET tag_id='tag-gone-other' WHERE id='off-n1'`).run();
    await patch(id, { status: 'approved', expectedStatus: 'approved' });
    expect(notices().map((n) => n.ref)).toEqual(['tag-gone-1', 'tag-gone-other']);
    // 前に別の理由で残った通知は、今回の失敗を止めない。
    sqlite.raw.prepare(`UPDATE notifications SET metadata=json_set(metadata,'$.reason','前の理由')`).run();
    await patch(id, { status: 'approved', expectedStatus: 'approved' });
    expect(notices()).toHaveLength(3);
  });

  /** 指定した SQL だけを、呼ぶたびに文の違う例外で落とす。上流の相関 ID や入力値が混ざった例外の代わり。 */
  function dbFailingWith(match: (sql: string) => boolean): D1Database {
    let n = 0;
    return new Proxy(sqlite.db, {
      get(target, key) {
        if (key === 'prepare') return (sql: string) => {
          if (match(sql)) throw new Error(`D1_ERROR 相関ID=corr-${++n} 顧客=山田花子 token=fixture-secret`);
          return target.prepare(sql);
        };
        const value = Reflect.get(target, key) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  test.each([
    ['シナリオ開始', (sql: string) => /INSERT[\s\S]*INTO friend_scenarios/i.test(sql)],
    ['タグ付与', (sql: string) => /INSERT[\s\S]*INTO friend_tags\b/i.test(sql)],
  ])('%s の同じ障害は、例外の文が毎回違っても通知1件で、例外の文はどこにも出ない', async (label, match) => {
    seedTag('tag-a', 'acc-1');
    seedScenario('scn-a', 'acc-1');
    seedOffer('off-1', 'acc-1', label === 'タグ付与' ? { tagId: 'tag-a' } : { scenarioId: 'scn-a' });
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-1', 'REF-OK');
    const db = dbFailingWith(match);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const answers: string[] = [];
      for (const expectedStatus of ['pending', 'approved', 'approved']) {
        const res = await patch('ev-1', { status: 'approved', expectedStatus }, owner, db);
        expect(res.status).toBe(422);
        answers.push(await res.text());
      }
      expect(notices()).toHaveLength(1);
      const saved = JSON.stringify(sqlite.raw.prepare('SELECT title, body, metadata FROM notifications').all());
      const logs = log.mock.calls.map((call) => String(call[0]));
      for (const text of [saved, ...answers, ...logs]) expect(text).not.toMatch(/corr-|山田花子|fixture-secret|D1_ERROR/);
      expect(logs.map((line) => JSON.parse(line)).filter((entry) => entry.code === 'conversions.run_approved_conversion_offer_actions_failed'))
        .toEqual(Array.from({ length: 3 }, () => expect.objectContaining({ failedCount: 1, failureKind: 'error' })));
    } finally { log.mockRestore(); }
  });

  test('やり直せる失敗がやり直せない失敗に変わったら、別の案内として残る', async () => {
    const id = seedBrokenTag(1);
    await patch(id, { status: 'approved', expectedStatus: 'pending' });
    sqlite.raw.prepare(`UPDATE notifications SET metadata=json_set(metadata,'$.retryable',json('true'))`).run();
    await patch(id, { status: 'approved', expectedStatus: 'approved' });
    await patch(id, { status: 'approved', expectedStatus: 'approved' });
    expect(notices()).toHaveLength(2);
  });

  test('よその契約先・ほかの店の同じ形の通知や、壊れた通知には止められない', async () => {
    const id = seedBrokenTag(1);
    await patch(id, { status: 'approved', expectedStatus: 'pending' });
    sqlite.raw.prepare(`UPDATE notifications SET line_account_id='acc-3'`).run();
    await patch(id, { status: 'approved', expectedStatus: 'approved' });
    expect(notices().map((n) => n.line_account_id)).toEqual(['acc-3', 'acc-1']);
    sqlite.raw.prepare(`UPDATE notifications SET metadata='{壊れた' WHERE line_account_id='acc-1'`).run();
    await patch(id, { status: 'approved', expectedStatus: 'approved' });
    expect(count(`SELECT COUNT(*) AS n FROM notifications WHERE line_account_id='acc-1'`)).toBe(2);
  });

  test('通知を書けなくても承認は残り、書けなかったことが記録に出る', async () => {
    const id = seedBrokenTag(1);
    sqlite.raw.exec(`CREATE TRIGGER reject_notice BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT,'書けない'); END`);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const res = await patch(id, { status: 'approved', expectedStatus: 'pending' });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { code: string }).code).toBe('offer_actions_incomplete');
      expect(count(`SELECT COUNT(*) AS n FROM conversion_events WHERE id=? AND approval_status='approved'`, id)).toBe(1);
      const event = log.mock.calls.map((call) => JSON.parse(String(call[0])))
        .find((entry) => entry.code === 'conversions.notify_offer_action_failure_failed');
      expect(event).toMatchObject({ level: 'error', failedCount: 1, failureKind: 'error' });
    } finally { log.mockRestore(); }
    // 直ったあとの再送で通知が残る。
    sqlite.raw.exec('DROP TRIGGER reject_notice');
    await patch(id, { status: 'approved', expectedStatus: 'approved' });
    expect(notices()).toHaveLength(1);
  });

  test('停止中・不存在のシナリオ参照は実行せず失敗を返す', async () => {
    seedScenario('scn-stopped', 'acc-1', { isActive: 0 });
    for (const [eventId, scenarioId] of [['ev-stopped', 'scn-stopped'], ['ev-missing', 'scn-missing']] as const) {
      seedOffer(`off-${eventId}`, 'acc-1', { scenarioId });
      seedLink(`REF-${eventId}`, `off-${eventId}`);
      seedEvent(eventId, `REF-${eventId}`);
      const res = await patch(eventId, { status: 'approved', expectedStatus: 'pending' });
      expect(res.status).toBe(422);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('offer_actions_incomplete');
      expect(count(`SELECT COUNT(*) AS n FROM friend_scenarios WHERE friend_id='fr-1' AND scenario_id=?`, scenarioId)).toBe(0);
    }
  });

  test('タグだけ成功してシナリオが未完なら成功にせず、再送で未完だけ修復する', async () => {
    seedTag('tag-a', 'acc-1');
    seedScenario('scn-nopub', 'acc-1', { published: false });
    seedOffer('off-partial', 'acc-1', { tagId: 'tag-a', scenarioId: 'scn-nopub' });
    seedLink('REF-P', 'off-partial');
    seedEvent('ev-p', 'REF-P');

    const first = await patch('ev-p', { status: 'approved', expectedStatus: 'pending' });
    expect(first.status).toBe(422);
    const body = (await first.json()) as { success: boolean; data: { actionFailures: { action: string; retryable: boolean }[] } };
    expect(body.success).toBe(false);
    expect(body.data.actionFailures).toEqual([
      { action: 'scenario', refId: 'scn-nopub', reason: expect.any(String), retryable: true },
    ]);
    // タグは付いたまま（部分成功の実績は残る）、シナリオは始まっていない。
    expect(count(`SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id='fr-1' AND tag_id='tag-a'`)).toBe(1);
    expect(count(`SELECT COUNT(*) AS n FROM friend_scenarios WHERE friend_id='fr-1' AND scenario_id='scn-nopub'`)).toBe(0);

    // 公開版を用意してから同じ承認を送り直す → 未完のシナリオだけ修復される。
    sqlite.raw.prepare(
      `INSERT INTO scenario_versions
         (id, scenario_id, version_number, delivery_mode, steps_snapshot, actions_snapshot,
          status, published_at, created_at, updated_at)
       VALUES ('sv-fix', 'scn-nopub', 1, 'relative', '[]', '[]', 'published', ?, ?, ?)`,
    ).run(TS, TS, TS);
    sqlite.raw.prepare(`UPDATE scenarios SET current_published_version_id='sv-fix' WHERE id='scn-nopub'`).run();

    const retry = await patch('ev-p', { status: 'approved', expectedStatus: 'approved' });
    expect(retry.status).toBe(200);
    expect(count(`SELECT COUNT(*) AS n FROM friend_scenarios WHERE friend_id='fr-1' AND scenario_id='scn-nopub'`)).toBe(1);
    // 修復でタグが二重付与されていない。
    expect(count(`SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id='fr-1' AND tag_id='tag-a'`)).toBe(1);
  });

  test('承認済みで動作未完の行は一覧で offerActionsIncomplete が立ち、修復で下りる', async () => {
    seedTag('tag-a', 'acc-1');
    seedOffer('off-1', 'acc-1', { tagId: 'tag-a', scenarioId: 'scn-missing' });
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-1', 'REF-OK');

    const res = await patch('ev-1', { status: 'approved', expectedStatus: 'pending' });
    expect(res.status).toBe(422);

    const incompleteFlag = async () => {
      const list = await listApprovals('approved');
      expect(list.status).toBe(200);
      const body = (await list.json()) as { data: { eventId: string; offerActionsIncomplete: boolean }[] };
      return body.data.find((row) => row.eventId === 'ev-1')?.offerActionsIncomplete;
    };
    expect(await incompleteFlag()).toBe(true);

    // 案件のシナリオ参照を有効なものに直して承認を再送 → 修復され旗が下りる。
    seedScenario('scn-a', 'acc-1');
    sqlite.raw.prepare(`UPDATE affiliate_offers SET scenario_id='scn-a' WHERE id='off-1'`).run();
    const retry = await patch('ev-1', { status: 'approved', expectedStatus: 'approved' });
    expect(retry.status).toBe(200);
    expect(await incompleteFlag()).toBe(false);
  });

  test('却下では案件の動作を実行しない', async () => {
    seedTag('tag-a', 'acc-1');
    seedScenario('scn-a', 'acc-1');
    seedOffer('off-1', 'acc-1', { tagId: 'tag-a', scenarioId: 'scn-a' });
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-1', 'REF-OK');

    const res = await patch('ev-1', { status: 'rejected', expectedStatus: 'pending' });
    expect(res.status).toBe(200);
    expect(count(`SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id='fr-1'`)).toBe(0);
    expect(count(`SELECT COUNT(*) AS n FROM friend_scenarios WHERE friend_id='fr-1'`)).toBe(0);
  });

  test('案件を結んでいない成果は何もせず成功する', async () => {
    seedLink('REF-FREE', null);
    seedEvent('ev-free', 'REF-FREE');
    const res = await patch('ev-free', { status: 'approved', expectedStatus: 'pending' });
    expect(res.status).toBe(200);
    expect(count(`SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id='fr-1'`)).toBe(0);
  });

  test('停止中の案件は承認だけ成功し、タグ付与・シナリオ開始は走らない', async () => {
    seedTag('tag-a', 'acc-1');
    seedScenario('scn-a', 'acc-1');
    seedOffer('off-1', 'acc-1', { tagId: 'tag-a', scenarioId: 'scn-a', isActive: false });
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-1', 'REF-OK');

    const res = await patch('ev-1', { status: 'approved', expectedStatus: 'pending' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; data: { approvalStatus: string } };
    expect(body.success).toBe(true);
    expect(body.data.approvalStatus).toBe('approved');
    expect(count(`SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id='fr-1'`)).toBe(0);
    expect(count(`SELECT COUNT(*) AS n FROM friend_scenarios WHERE friend_id='fr-1'`)).toBe(0);

    // 案件を動かし直したあとに承認を再送すると、動作だけがあとから走る。
    sqlite.raw.prepare(`UPDATE affiliate_offers SET is_active = 1 WHERE id = 'off-1'`).run();
    const retry = await patch('ev-1', { status: 'approved', expectedStatus: 'approved' });
    expect(retry.status).toBe(200);
    expect(count(`SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id='fr-1' AND tag_id='tag-a'`)).toBe(1);
    expect(count(`SELECT COUNT(*) AS n FROM friend_scenarios WHERE friend_id='fr-1' AND scenario_id='scn-a'`)).toBe(1);
  });

  test('一括承認: 未完の動作は succeeded に混ぜず failed に分ける', async () => {
    seedTag('tag-a', 'acc-1');
    seedOffer('off-ok', 'acc-1', { tagId: 'tag-a' });
    seedOffer('off-bad', 'acc-1', { scenarioId: 'scn-missing' });
    seedLink('REF-OK', 'off-ok');
    seedLink('REF-BAD', 'off-bad');
    seedEvent('ev-ok', 'REF-OK');
    seedEvent('ev-bad', 'REF-BAD');

    const res = await bulk([
      { id: 'ev-ok', status: 'approved', expectedStatus: 'pending' },
      { id: 'ev-bad', status: 'approved', expectedStatus: 'pending' },
    ]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { succeeded: string[]; failed: { id: string }[] } };
    expect(body.data.succeeded).toEqual(['ev-ok']);
    expect(body.data.failed).toEqual([{ id: 'ev-bad', error: expect.any(String), decision: 'saved' }]);
    expect(count(`SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id='fr-1' AND tag_id='tag-a'`)).toBe(1);
  });

  test('台帳の読み取りが落ちた承認は、承認済みでもHTTP成功にしない', async () => {
    seedTag('tag-a', 'acc-1');
    seedOffer('off-1', 'acc-1', { tagId: 'tag-a' });
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-1', 'REF-OK');

    const res = await patch('ev-1', { status: 'approved', expectedStatus: 'pending' }, owner, dbWithFailingLedgerRead());
    // 読めなかったことを隠して成功にはしない。承認は保存済みと伝え、承認とタグ付与の実績は残る。
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ success: false, code: 'approval_followup_incomplete', data: { approvalStatus: 'approved' } });
    expect(count(`SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id='fr-1' AND tag_id='tag-a'`)).toBe(1);
    const status = sqlite.raw.prepare(`SELECT approval_status FROM conversion_events WHERE id='ev-1'`).get() as { approval_status: string };
    expect(status.approval_status).toBe('approved');

    // 台帳が読める通常経路での再送は、未完を修復して成功に戻る。
    const retry = await patch('ev-1', { status: 'approved', expectedStatus: 'approved' });
    expect(retry.status).toBe(200);
  });

  test('別tenantのオーナーには404で、動作も走らない', async () => {
    seedTag('tag-a', 'acc-1');
    seedOffer('off-1', 'acc-1', { tagId: 'tag-a' });
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-1', 'REF-OK');
    const res = await patch('ev-1', { status: 'approved', expectedStatus: 'pending' }, otherTenantOwner);
    expect(res.status).toBe(404);
    expect(count(`SELECT COUNT(*) AS n FROM friend_tags WHERE friend_id='fr-1'`)).toBe(0);
  });

  describe('判断を保存した後の処理が止まった時', () => {
    /** SQL に合う文だけを落とす。switch.on を false にすると直る。 */
    function outage(match: RegExp) {
      const failure = { on: true };
      const db = new Proxy(sqlite.db, {
        get(target, key) {
          if (key === 'prepare') return (sql: string) => {
            if (failure.on && match.test(sql)) throw new Error('D1_ERROR 一時的な障害');
            return target.prepare(sql);
          };
          const value = Reflect.get(target, key) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      return { db, failure };
    }
    const statusOf = (id: string) => (sqlite.raw.prepare(`SELECT approval_status AS s FROM conversion_events WHERE id=?`).get(id) as { s: string | null }).s;
    const rewards = () => count(`SELECT COUNT(*) AS n FROM affiliate_reward_calculations WHERE conversion_event_id='ev-1'`);
    const miles = () => count(`SELECT COUNT(*) AS n FROM engagement_events WHERE idempotency_key LIKE 'affiliate-conversion:%'`);
    const seedReady = () => {
      seedTag('tag-a', 'acc-1');
      seedOffer('off-1', 'acc-1', { tagId: 'tag-a' });
      seedLink('REF-OK', 'off-1');
      seedEvent('ev-1', 'REF-OK');
    };

    test.each([
      ['報酬の記録', /INTO affiliate_reward_calculations/i],
      ['マイル', /INTO engagement_events/i],
      ['案件の動作の読み込み', /AS tag_executable/i],
    ])('%s で止まっても承認は保存済みと返し、送り直すと残りを1回だけ終える', async (_label, match) => {
      seedReady();
      const { db, failure } = outage(match);
      const res = await patch('ev-1', { status: 'approved', expectedStatus: 'pending' }, owner, db);
      expect(res.status).toBe(422);
      const text = await res.text();
      expect(JSON.parse(text)).toMatchObject({
        success: false, code: 'approval_followup_incomplete',
        error: expect.stringContaining('承認は保存しました'), data: { id: 'ev-1', approvalStatus: 'approved' },
      });
      expect(text).not.toContain('D1_ERROR');
      expect(statusOf('ev-1')).toBe('approved');

      failure.on = false;
      for (let n = 0; n < 2; n += 1) {
        expect((await patch('ev-1', { status: 'approved', expectedStatus: 'approved' }, owner, db)).status).toBe(200);
        expect([rewards(), miles(), count(`SELECT COUNT(*) AS n FROM friend_tags WHERE tag_id='tag-a'`)]).toEqual([1, 1, 1]);
      }
    });

    test('却下の後の処理で止まっても、却下は保存済みと返す', async () => {
      seedReady();
      const { db, failure } = outage(/INTO engagement_events/i);
      const res = await patch('ev-1', { status: 'rejected', expectedStatus: 'pending' }, owner, db);
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ code: 'approval_followup_incomplete', error: expect.stringContaining('却下は保存しました'), data: { approvalStatus: 'rejected' } });
      expect(statusOf('ev-1')).toBe('rejected');
      failure.on = false;
      expect((await patch('ev-1', { status: 'rejected', expectedStatus: 'rejected' }, owner, db)).status).toBe(200);
    });

    test('一括でも保存済みの印を付け、送り直すと残りを終える。保存前に止まった成果には付けない', async () => {
      seedReady();
      const item = { id: 'ev-1', status: 'approved', expectedStatus: 'pending' };
      const before = outage(/UPDATE conversion_events\s+SET approval_status/i);
      const untouched = (await (await bulk([item], owner, before.db)).json()) as { data: { failed: unknown[] } };
      expect(untouched.data.failed).toEqual([{ id: 'ev-1', error: expect.stringContaining('処理できませんでした') }]);
      expect(statusOf('ev-1')).not.toBe('approved');

      const { db, failure } = outage(/INTO affiliate_reward_calculations/i);
      const res = (await (await bulk([item], owner, db)).json()) as { data: { succeeded: string[]; failed: unknown[] } };
      expect(res.data).toMatchObject({ succeeded: [], failed: [{ id: 'ev-1', decision: 'saved', error: expect.stringContaining('承認は保存しました') }] });
      failure.on = false;
      const retried = (await (await bulk([item], owner, db)).json()) as { data: { succeeded: string[]; failed: unknown[] } };
      expect(retried.data).toMatchObject({ succeeded: ['ev-1'], failed: [] });
      expect([rewards(), miles()]).toEqual([1, 1]);
    });

    test('今の状態も読めない時は、保存できたとも失敗したとも言わない', async () => {
      seedReady();
      const { db } = outage(/INTO engagement_events|1 AS found/i);
      const res = (await (await bulk([{ id: 'ev-1', status: 'approved', expectedStatus: 'pending' }], owner, db)).json()) as { data: { failed: unknown[] } };
      expect(res.data.failed).toEqual([{ id: 'ev-1', decision: 'unknown', error: expect.stringContaining('結果を確認できませんでした') }]);
      expect((await patch('ev-1', { status: 'approved', expectedStatus: 'approved' }, owner, db)).status).toBe(500);
    });

    test('保存した後の確かめが1回だけ落ち、後からは承認済みと読める時も、一括は通常の失敗に数えない', async () => {
      seedReady();
      let reads = 0;
      const db = new Proxy(sqlite.db, {
        get(target, key) {
          if (key === 'prepare') return (sql: string) => {
            if (/INTO engagement_events/i.test(sql)) throw new Error('D1_ERROR 一時的な障害');
            if (/1 AS found/i.test(sql) && (reads += 1) === 2) throw new Error('D1_ERROR 一時的な障害');
            return target.prepare(sql);
          };
          const value = Reflect.get(target, key) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const res = (await (await bulk([{ id: 'ev-1', status: 'approved', expectedStatus: 'pending' }], owner, db)).json()) as { data: { succeeded: string[]; failed: unknown[] } };
      expect(statusOf('ev-1')).toBe('approved');
      expect(res.data.succeeded).toEqual([]);
      expect(res.data.failed).toEqual([{ id: 'ev-1', decision: 'unknown', error: expect.stringContaining('結果を確認できませんでした') }]);
    });

    test('後の処理の途中でほかの人が却下したら、承認が保存済みとは言わず競合にする', async () => {
      seedReady();
      const db = new Proxy(sqlite.db, {
        get(target, key) {
          if (key === 'prepare') return (sql: string) => {
            if (/INTO engagement_events/i.test(sql)) {
              sqlite.raw.prepare(`UPDATE conversion_events SET approval_status='rejected' WHERE id='ev-1'`).run();
              throw new Error('途中で変わった');
            }
            return target.prepare(sql);
          };
          const value = Reflect.get(target, key) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const res = await patch('ev-1', { status: 'approved', expectedStatus: 'pending' }, owner, db);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: 'approval_conflict', data: { currentStatus: 'rejected' } });
    });
  });
});

describe('案件の動作で止まった時の LINE の知らせ', () => {
  const NOTICE_HELD = 'LINEの知らせもまだ送っていません';
  const notifyOn = () => sqlite.raw.prepare(`UPDATE affiliates SET notify_on_conversion = 1 WHERE id = 'aff-1'`).run();
  const approvedAt = (id = 'ev-1') => (sqlite.raw.prepare(`SELECT approved_at AS at FROM conversion_events WHERE id = ?`).get(id) as { at: string }).at;
  const noticeOnly = (id = 'ev-1', at = approvedAt(id)) => patch(id, { status: 'approved', expectedStatus: 'approved', only: 'notice', approvedAt: at });
  const redo = (id = 'ev-1') => patch(id, { status: 'approved', expectedStatus: 'approved' });
  const flag = async (id = 'ev-1') => {
    const list = await listApprovals('approved');
    const body = (await list.json()) as { data: { eventId: string; offerActionsIncomplete: boolean }[] };
    return body.data.find((row) => row.eventId === id)?.offerActionsIncomplete;
  };
  const paymentNotices = async () => ({
    list: (await listApprovalNotices(sqlite.db, { tenantId: 'tenant-1', lineAccountId: 'acc-1' })).count,
    count: await countApprovalNotices(sqlite.db, { tenantId: 'tenant-1', lineAccountId: 'acc-1' }),
  });
  /** 消えたタグを結んだ案件の成果を承認し、案件の動作で止める。 */
  async function approveWithMissingTag() {
    notifyOn();
    seedOffer('off-1', 'acc-1', { tagId: 'tag-missing' });
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-1', 'REF-OK');
    const res = await patch('ev-1', { status: 'approved', expectedStatus: 'pending' });
    expect(res.status).toBe(422);
    return (await res.json()) as { code: string; error: string };
  }

  test('消えたタグで止まった時は、LINEの知らせもまだ送っていないことと、設定を直してから押すと知らせも届くことを伝える', async () => {
    const body = await approveWithMissingTag();
    expect(body.code).toBe('offer_actions_incomplete');
    expect(body.error).toContain(NOTICE_HELD);
    expect(body.error).toContain('案件の設定を直してから［残りの処理をやり直す］を押すと、知らせも届きます');
    expect(notifyAffiliateApproval).not.toHaveBeenCalled();
    // 支払いの画面の「知らせが済んでいない」には数えない。まだ送ろうとしていないので、断られた物ではない。
    expect(await paymentNotices()).toEqual({ list: 0, count: { refused: 0, unknown: 0 } });
  });

  test('まとめて承認でも、知らせがまだと伝える', async () => {
    notifyOn();
    seedOffer('off-1', 'acc-1', { tagId: 'tag-missing' });
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-1', 'REF-OK');
    const res = (await (await bulk([{ id: 'ev-1', status: 'approved', expectedStatus: 'pending' }])).json()) as { data: { failed: { id: string; error: string }[] } };
    expect(res.data.failed).toEqual([expect.objectContaining({ id: 'ev-1', error: expect.stringContaining(NOTICE_HELD) })]);
  });

  test('知らせを受け取らない紹介者では、知らせのことは書かない', async () => {
    seedOffer('off-1', 'acc-1', { tagId: 'tag-missing' });
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-1', 'REF-OK');
    const res = await patch('ev-1', { status: 'approved', expectedStatus: 'pending' });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).not.toContain(NOTICE_HELD);
    expect(await flag()).toBe(true);
    sqlite.raw.prepare(`UPDATE affiliate_offers SET tag_id = NULL WHERE id = 'off-1'`).run();
    expect(await flag()).toBe(false);
  });

  test.each([
    ['消えたタグを案件から外した', `UPDATE affiliate_offers SET tag_id = NULL WHERE id = 'off-1'`],
    ['案件を止めた', `UPDATE affiliate_offers SET is_active = 0 WHERE id = 'off-1'`],
  ])('%s時も、知らせがまだの成果は一覧に残り、やり直すとちょうど1通届く', async (_label, fix) => {
    await approveWithMissingTag();
    expect(await flag()).toBe(true);
    sqlite.raw.prepare(fix).run();
    expect(await flag()).toBe(true);
    const res = await redo();
    expect(res.status).toBe(200);
    expect(notifyAffiliateApproval).toHaveBeenCalledTimes(1);
    expect(await flag()).toBe(false);
    expect((await redo()).status).toBe(200);
    expect(notifyAffiliateApproval).toHaveBeenCalledTimes(1);
    expect(await paymentNotices()).toEqual({ list: 0, count: { refused: 0, unknown: 0 } });
  });

  test('待っている知らせを、知らせだけの送り直しでは送らない。いつもの送り直しで後の処理を確かめてから送る', async () => {
    await approveWithMissingTag();
    sqlite.raw.prepare(`UPDATE affiliate_offers SET tag_id = NULL WHERE id = 'off-1'`).run();
    const only = await noticeOnly();
    expect([only.status, ((await only.json()) as { code: string }).code]).toEqual([422, 'approval_followup_incomplete']);
    expect(notifyAffiliateApproval).not.toHaveBeenCalled();
    expect((await redo()).status).toBe(200);
    expect(notifyAffiliateApproval).toHaveBeenCalledTimes(1);
  });

  test('後で知らせを切った紹介者では、待っていた知らせを送らず、一覧にも残さない', async () => {
    await approveWithMissingTag();
    sqlite.raw.prepare(`UPDATE affiliates SET notify_on_conversion = 0 WHERE id = 'aff-1'`).run();
    sqlite.raw.prepare(`UPDATE affiliate_offers SET tag_id = NULL WHERE id = 'off-1'`).run();
    expect(await flag()).toBe(false);
    expect((await redo()).status).toBe(200);
    expect(notifyAffiliateApproval).not.toHaveBeenCalled();
    sqlite.raw.prepare(`UPDATE affiliates SET notify_on_conversion = 1 WHERE id = 'aff-1'`).run();
    expect(await flag()).toBe(false);
  });

  test('この仕組みより前に承認し、知らせの記録が無い昔の成果は、一覧に出さず、知らせも送らない', async () => {
    notifyOn();
    seedOffer('off-1', 'acc-1', { isActive: false });
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-old', 'REF-OK');
    sqlite.raw.prepare(
      `UPDATE conversion_events SET approval_status = 'approved', approved_at = '2026-05-01T00:00:00.000Z', approval_notified_generation = NULL WHERE id = 'ev-old'`,
    ).run();
    expect(await flag('ev-old')).toBe(false);
    expect(await paymentNotices()).toEqual({ list: 0, count: { refused: 0, unknown: 0 } });
    expect(count(`SELECT COUNT(*) AS n FROM outbound_send_requests`)).toBe(0);
    expect(notifyAffiliateApproval).not.toHaveBeenCalled();
  });

  test('知らせだけ先に届き、案件の動作が残っていた古い順番の成果へ、知らせだけの送り直しで「済んだ」と言わない', async () => {
    notifyOn();
    seedTag('tag-a', 'acc-1');
    seedOffer('off-1', 'acc-1', { tagId: 'tag-a' });
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-1', 'REF-OK');
    expect((await patch('ev-1', { status: 'approved', expectedStatus: 'pending' })).status).toBe(200);
    expect(notifyAffiliateApproval).toHaveBeenCalledTimes(1);
    // 古い順番で、知らせを送った後にタグが消えて付けられなかった形にする。
    sqlite.raw.prepare(`DELETE FROM friend_tags WHERE tag_id = 'tag-a'`).run();
    sqlite.raw.prepare(`DELETE FROM friend_tag_side_effect_runs WHERE tag_id = 'tag-a'`).run();
    sqlite.raw.prepare(`UPDATE tags SET status = 'archived' WHERE id = 'tag-a'`).run();
    const only = await noticeOnly();
    expect([only.status, ((await only.json()) as { code: string }).code]).toEqual([422, 'approval_followup_incomplete']);
    expect(notifyAffiliateApproval).toHaveBeenCalledTimes(1);
  });

  test('知らせだけの送り直しで、ほかの要求が送っている途中の知らせを「届いたか分からない」にしない', async () => {
    notifyOn();
    seedOffer('off-1', 'acc-1');
    seedLink('REF-OK', 'off-1');
    seedEvent('ev-1', 'REF-OK');
    expect((await patch('ev-1', { status: 'approved', expectedStatus: 'pending' })).status).toBe(200);
    // 店の分からない古い記録で、送っている途中のまま。
    const live = new Date(Date.now() + 60_000).toISOString();
    sqlite.raw.prepare(
      `UPDATE outbound_send_requests SET status = 'in_progress', response_id = NULL, completed_at = NULL, line_account_id = NULL, lease_token = 'other', lease_expires_at = ?`,
    ).run(live);
    const sending = await noticeOnly();
    expect([sending.status, ((await sending.json()) as { code: string }).code]).toEqual([422, 'approval_notice_incomplete']);
    sqlite.raw.prepare(`UPDATE outbound_send_requests SET lease_expires_at = '2026-01-01T00:00:00.000Z'`).run();
    const stale = await noticeOnly();
    expect(stale.status).toBe(200);
    expect(((await stale.json()) as { data: { notice?: string } }).data.notice).toContain('届いたか');
    expect(notifyAffiliateApproval).toHaveBeenCalledTimes(1);
  });
});
