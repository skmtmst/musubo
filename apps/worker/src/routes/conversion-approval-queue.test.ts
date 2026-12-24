/*
 * 承認から付くマイルが待ち行列にある間の却下・再承認と、外から届いた出来事の扱いを、本物の表と本物のルートで確かめる。
 * 偽物は LINE への送信だけ。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { applyMileageRulesForEvent, confirmPendingMileageEntry, postMileageAdjustment, postMileageEntry, processPendingMileageEvents } from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';

const push = vi.fn();
vi.mock('../services/affiliate-notifier.js', async (original) => ({ ...await original<object>(), notifyAffiliateApproval: push }));
vi.mock('../lib/audit-log.js', async (original) => ({ ...await original<object>(), auditLog: () => {} }));
const { conversions } = await import('./conversions.js');

type Decision = 'approved' | 'rejected';
let sqlite: SqliteD1;
const app = new Hono<Env>();
app.use('*', async (c, next) => {
  c.env = { DB: sqlite.db } as Env['Bindings'];
  c.set('staff', { id: 'owner-1', name: 'オーナー', role: 'owner', readOnly: false, tenantId: 'tenant-1' });
  await next();
});
app.onError((_error, c) => c.json({ crashed: true }, 500));
app.route('/', conversions);
const send = async (path: string, method: string, body: unknown) => {
  const response = await app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() as { data?: { succeeded: string[]; failed: unknown[] } } };
};
const single = (to: Decision, from: Decision | 'pending', id = 'ev') => send(`/api/conversions/events/${id}/approval`, 'PATCH', { status: to, expectedStatus: from });
const bulk = (to: Decision, from: Decision | 'pending') => send('/api/conversions/approvals/bulk', 'POST', { items: [{ id: 'ev', status: to, expectedStatus: from }] });
const drain = () => processPendingMileageEvents(sqlite.db, { now: '2099-01-01T00:00:00.000+09:00' });
const one = <T,>(sql: string) => sqlite.raw.prepare(sql).get() as T;
const n = (sql: string) => one<{ n: number }>(sql).n;
const effects = () => ({
  miles: n(`SELECT COALESCE(SUM(amount), 0) AS n FROM mileage_ledger WHERE status = 'available'`),
  usable: n(`SELECT COALESCE(SUM(remaining_amount), 0) AS n FROM mileage_grant_lots WHERE status = 'available'`),
  wallet: n('SELECT COALESCE(SUM(available), 0) AS n FROM mileage_wallets'),
  waiting: n('SELECT COALESCE(SUM(pending), 0) AS n FROM mileage_wallets'),
  notices: push.mock.calls.length,
});
const total = (miles: number, notices: number, waiting = 0) => ({ miles, usable: miles, wallet: miles, waiting, notices });
const grants = () => n(`SELECT COUNT(*) AS n FROM mileage_ledger WHERE entry_type = 'grant'`);
const queue = () => sqlite.raw.prepare('SELECT status, attempts, last_error FROM mileage_event_queue ORDER BY created_at, engagement_event_id').all() as Array<{ status: string; attempts: number; last_error: string | null }>;
const event = () => one<{ status: string; at: string; mark: string | null }>(`SELECT approval_status AS status, approved_at AS at, approval_notified_generation AS mark FROM conversion_events WHERE id = 'ev'`);
const pending = () => one<{ id: string }>("SELECT id FROM mileage_ledger WHERE status = 'pending'")?.id;
const confirm = (entryId: string) => confirmPendingMileageEntry(sqlite.db, { entryId, lineAccountId: 'acc-1', staffId: 'owner-1', staffName: 'オーナー', reason: '確認' });
/** 「たまる決めごと」で、紹介成果の承認に100マイル。 */
const rule = (conditions: object | null = null, status = 'available') => sqlite.raw.prepare(
  `INSERT INTO mileage_rules (id, program_id, name, event_type, source, amount, initial_status, is_active, conditions, created_at, updated_at)
   VALUES ('rule', 'default', '紹介ボーナス', 'affiliate_conversion_approved', 'affiliate_conversion', 100, ?, 1, ?, '2026-01-01', '2026-01-01')`,
).run(status, conditions && JSON.stringify(conditions));

/** pattern に合う文を書き込むか読む直前に、step を1回だけ挟む。skip はその前に見送る回数。 */
const before = (pattern: RegExp, step: () => unknown, skip = 0) => {
  let left = skip;
  let done = false;
  const once = async () => { if (!done && left-- <= 0) { done = true; await step(); } };
  const prepare = sqlite.db.prepare.bind(sqlite.db);
  const batch = sqlite.db.batch.bind(sqlite.db);
  vi.spyOn(sqlite.db, 'prepare').mockImplementation(((sql: string) => {
    const statement = prepare(sql);
    if (!pattern.test(sql)) return statement;
    return { ...statement, bind: (...args: unknown[]) => {
      const bound = statement.bind(...args);
      const run = bound.run.bind(bound);
      const all = bound.all.bind(bound);
      const first = bound.first.bind(bound);
      return { ...bound, first: Object.assign(async () => { await once(); return first(); }, bound.first), all: Object.assign(async () => { await once(); return all(); }, bound.all), run: Object.assign(async () => { await once(); return run(); }, bound.run) };
    } };
  }) as D1Database['prepare']);
  vi.spyOn(sqlite.db, 'batch').mockImplementation((async (statements: D1PreparedStatement[]) => {
    if (statements.some((statement) => pattern.test((statement as unknown as { sql: string }).sql))) await once();
    return batch(statements);
  }) as D1Database['batch']);
  return () => done;
};
const LEDGER = /INTO mileage_ledger/;
const CLAIM = /SET approval_notified_generation = \?/;

beforeEach(() => {
  vi.restoreAllMocks();
  push.mockReset().mockResolvedValue(undefined);
  sqlite = createTestD1();
  sqlite.raw.exec(`
    INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括');
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id) VALUES ('acc-1', 'ch-1', '本店', 'token', 'secret', 1, 'tenant-1');
    INSERT INTO staff_members (id, name, role, api_key, tenant_id, account_scope, permission_keys) VALUES ('owner-1', 'オーナー', 'owner', 'key', 'tenant-1', 'all', '[]');
    INSERT INTO friends (id, line_user_id, display_name, line_account_id) VALUES ('fr-1', 'U-1', '利用者', 'acc-1'), ('fr-2', 'U-2', '紹介者', 'acc-1');
    INSERT INTO affiliates (id, name, code, friend_id, tenant_id, line_account_id, notify_on_conversion) VALUES ('aff-1', '田中紹介', 'CODE1', 'fr-2', 'tenant-1', 'acc-1', 1);
    INSERT INTO conversion_points (id, name, event_type, value, line_account_id) VALUES ('cp-1', '購入', 'purchase', 10000, 'acc-1');
    INSERT INTO affiliate_offers (id, name, reward_amount, reward_miles, line_account_id, created_at) VALUES ('offer', '案件', 300, 50, 'acc-1', '2026-08-01');
    INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at) VALUES ('link', 'aff-1', 'ref', 'acc-1', 'offer', '2026-08-01');
    INSERT OR IGNORE INTO mileage_programs (id, code, name, created_at, updated_at) VALUES ('default', 'default', 'マイル', '2026-08-01', '2026-08-01');
    INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, created_at) VALUES
      ('ev', 'cp-1', 'fr-1', 'aff-1', 'ref', '2026-09-01T00:00:00.000Z'), ('ev:2', 'cp-1', 'fr-1', 'aff-1', 'ref', '2026-09-02T00:00:00.000Z');
  `);
});
afterEach(() => { vi.useRealTimers(); });

describe('musubo の承認が積んだ、待ち行列の分', () => {
  it('積んだ後に却下されていたら、付けずに理由を残して1回で終え、次からは動かさない', async () => {
    rule();
    await single('approved', 'pending');
    await single('rejected', 'approved');
    expect(await drain()).toMatchObject({ processed: 1, failed: 0, granted: 0 });
    expect(queue()).toEqual([{ status: 'processed', attempts: 1, last_error: '成果が却下されたか、判断が変わったため、付けませんでした' }]);
    expect(await drain()).toMatchObject({ claimed: 0 });
    expect(effects()).toEqual(total(0, 1));
  });

  it('当てはまる決めごとが無くても、却下された分は理由を残して終える', async () => {
    await single('approved', 'pending');
    await single('rejected', 'approved');
    await drain();
    expect(queue()[0]!.last_error).toContain('付けませんでした');
  });

  it('書き込む直前に却下されても付けず、失敗として何度も試さない', async () => {
    rule();
    await single('approved', 'pending');
    const interrupted = before(LEDGER, () => single('rejected', 'approved'));
    expect(await drain()).toMatchObject({ processed: 1, failed: 0, granted: 0 });
    expect(interrupted()).toBe(true);
    expect(queue()).toMatchObject([{ status: 'processed', attempts: 1 }]);
    expect(effects()).toEqual(total(0, 1));
  });

  it('判断が変わっていない失敗は、これまでどおり後でやり直す', async () => {
    rule();
    await single('approved', 'pending');
    sqlite.raw.exec("CREATE TRIGGER stop BEFORE INSERT ON mileage_ledger BEGIN SELECT RAISE(ABORT, 'x'); END");
    expect(await drain()).toMatchObject({ processed: 0, failed: 1 });
    sqlite.raw.exec("DROP TRIGGER stop; UPDATE mileage_event_queue SET available_at = '2026-01-01'");
    expect(await drain()).toMatchObject({ processed: 1, granted: 1 });
    expect([effects(), queue()[0]!.last_error]).toEqual([total(150, 1), null]);
  });

  it('却下と再承認の後に古い分も処理しても、付くのは新しい承認の1回だけ', async () => {
    rule();
    await single('approved', 'pending');
    await single('rejected', 'approved');
    await single('approved', 'rejected');
    expect(await drain()).toMatchObject({ processed: 2, granted: 1 });
    expect(effects()).toEqual(total(150, 2));
  });

  it('時刻の無い古い承認も、承認のままなら付ける', async () => {
    rule();
    sqlite.raw.exec("UPDATE conversion_events SET approval_status = 'approved', approved_at = NULL WHERE id = 'ev'");
    await single('approved', 'approved');
    await drain();
    expect(effects()).toMatchObject({ miles: 150 });
  });
});

describe('外から届いた出来事', () => {
  /**
   * 外の口から届く出来事の全部の組。本線（この直しの前）と同じ結果を固定する。
   * 100マイルが付き、却下で消えるのは「出どころが紹介成果・番号が成果の番号そのもの・使える分」だけ。
   */
  const APPROVED = 'affiliate_conversion_approved';
  const OUTSIDE = ['shop', 'affiliate_conversion'].flatMap((source) => [APPROVED, 'purchase', 'visit', 'custom_event'].flatMap((eventType) => [
    { info: '情報なし', number: 'x-1', metadata: {} }, { info: '成果の番号', number: 'x-2', metadata: { conversionEventId: 'ev' } },
    { info: '成果の番号と版', number: 'x-3', metadata: { conversionEventId: 'ev', decisionVersion: 'AT' } },
    { info: '外の仕組みの番号', number: 'asp-9:1', metadata: { conversionEventId: 'asp-9', decisionVersion: '1' } },
    { info: '出どころの番号が成果の番号', number: 'ev', metadata: { conversionEventId: 'ev' } },
    { info: '出どころの番号の先頭が成果の番号', number: 'ev:x', metadata: { conversionEventId: 'ev', decisionVersion: 'x' } },
  ].map((item) => ({ source, eventType, ...item }))));
  const settle = async () => { while ((await drain()).claimed > 0); };
  const arrive = async (friendId: string) => {
    for (const { source, eventType, number, metadata } of OUTSIDE) {
      const input = { friendId, eventType, source, sourceEventId: number, metadata: JSON.parse(JSON.stringify(metadata).replace('AT', event().at ?? '')) as Record<string, unknown> };
      await applyMileageRulesForEvent(sqlite.db, input);
      await applyMileageRulesForEvent(sqlite.db, input);
    }
    await settle();
  };
  /** 外から届いた出来事ごとの付与。musubo が積んだ出来事（番号が「成果:時刻」）は除く。 */
  const outside = () => sqlite.raw.prepare(
    `SELECT e.source, e.event_type AS eventType, e.source_event_id AS number, ml.id, ml.status, ml.amount, ml.beneficiary_friend_id AS person,
            EXISTS (SELECT 1 FROM mileage_ledger undo WHERE undo.reverses_entry_id = ml.id) AS undone
       FROM mileage_ledger ml JOIN engagement_events e ON e.id = ml.engagement_event_id
      WHERE ml.mileage_rule_id IS NOT NULL AND ml.entry_type = 'grant' AND e.source_event_id NOT LIKE 'ev:20%' ORDER BY e.rowid`,
  ).all() as Array<{ id: string; source: string; number: string }>;
  it.each((['available', 'pending'] as const).flatMap((status) => [true, false].flatMap((regular) => ['承認の前', '承認の後', '却下の後', '再承認の後'].map((when) => ({ status, regular, when })))))(
    '外から$whenに届いた出来事は、判断と照らさず、付与も取り消しも変わらない（$status・正規の付与 $regular）', async ({ status, regular, when }) => {
      for (const type of [APPROVED, 'purchase', 'visit', 'custom_event']) sqlite.raw.prepare(
        `INSERT INTO mileage_rules (id, program_id, name, event_type, amount, initial_status, is_active, conditions, created_at, updated_at) VALUES (?, 'default', '決めごと', ?, 100, ?, 1, ?, '2026-01-01', '2026-01-01')`,
      ).run(`rule-${type}`, type, status, regular ? null : JSON.stringify({ beneficiary: 'referrer' }));
      // 正規の付与が無い組：決めごとは「紹介者へ」。承認の相手（紹介者）には紹介者がいないので付かず、購入者の出来事では紹介者に付く。
      if (!regular) sqlite.raw.exec("UPDATE affiliate_offers SET reward_miles = 0; INSERT INTO ref_tracking (id, ref_code, friend_id, created_at) SELECT 'rt', 'ref', id, created_at FROM friends WHERE id = 'fr-1'");
      const friend = regular ? 'fr-2' : 'fr-1';
      const steps: Array<[string, () => Promise<unknown>]> = [['承認の前', async () => {}], ['承認の後', () => single('approved', 'pending')], ['却下の後', () => single('rejected', 'approved')], ['再承認の後', () => single('approved', 'rejected')], ['', () => single('rejected', 'approved')]];
      let arrived = false;
      let undone = false;
      for (const [name, step] of steps) {
        await step();
        await settle();
        undone ||= arrived && event().status === 'rejected';
        if (name === when) { await arrive(friend); arrived = true; }
        if (!arrived) continue;
        expect(outside()).toEqual(OUTSIDE.map(({ source, eventType, number }) => ({
          id: expect.any(String), source, eventType, number, status, amount: 100, person: 'fr-2',
          undone: Number(undone && status === 'available' && source === 'affiliate_conversion' && number === 'ev'),
        })));
      }
      expect(queue().filter(({ status: state }) => state !== 'processed')).toEqual([]);
      if (status === 'pending') for (const { id } of outside()) await confirm(id);
      expect(outside().every((row) => (row as unknown as { status: string }).status === 'available')).toBe(true);
    });

  it.each(([['出どころ', { source: 'shop' }, 'fr-2'], ['きっかけ', { eventType: 'purchase' }, 'fr-2'], ['相手', {}, 'fr-1']] as const).flatMap(([name, change, friendId]) => [true, false].map((early) => ({ name, change, friendId, early }))))('外から届いた出来事は、番号と版まで musubo の物と同じでも、$nameが違えば今までどおり付き、却下しても残る（却下より先に付く $early）', async ({ change, friendId, early }) => {
    sqlite.raw.exec(`INSERT INTO mileage_rules (id, program_id, name, event_type, amount, is_active, created_at, updated_at) VALUES
      ('r-1', 'default', '承認', '${APPROVED}', 100, 1, '2026-01-01', '2026-01-01'), ('r-2', 'default', '購入', 'purchase', 100, 1, '2026-01-01', '2026-01-01')`);
    await single('approved', 'pending');
    const at = event().at;
    // 相手だけが違う組は、同じ番号の出来事が外から先に届いていた形。
    if (friendId === 'fr-1') sqlite.raw.exec("DELETE FROM mileage_event_queue; DELETE FROM engagement_events WHERE source_event_id LIKE 'ev:20%'");
    await applyMileageRulesForEvent(sqlite.db, { friendId, eventType: APPROVED, source: 'affiliate_conversion', sourceEventId: `ev:${at}`, metadata: { conversionEventId: 'ev', decisionVersion: at }, ...change });
    if (early) await drain();
    await single('rejected', 'approved');
    await drain();
    const kept = friendId === 'fr-1' ? '' : `AND NOT (e.source = 'affiliate_conversion' AND e.event_type = '${APPROVED}')`;
    expect(one(`SELECT SUM(ml.amount) AS miles, COUNT(undo.id) AS undone FROM mileage_ledger ml JOIN engagement_events e ON e.id = ml.engagement_event_id
      LEFT JOIN mileage_ledger undo ON undo.reverses_entry_id = ml.id WHERE ml.mileage_rule_id IS NOT NULL ${kept}`)).toEqual({ miles: 100, undone: 0 });
  });

  it('番号・版・相手まで同じ形で、承認より先に外から届いた出来事は、却下の後の処理でも今までどおり付く', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T00:00:00.000Z') });
    rule();
    const at = '2026-12-01T09:00:05.000+09:00';
    await applyMileageRulesForEvent(sqlite.db, { friendId: 'fr-2', eventType: APPROVED, source: 'affiliate_conversion', sourceEventId: `ev:${at}`, metadata: { conversionEventId: 'ev', decisionVersion: at } });
    vi.setSystemTime(new Date('2026-12-01T00:00:05.000Z'));
    await single('approved', 'pending');
    expect(event().at).toBe(at);
    await single('rejected', 'approved');
    await drain();
    expect([queue().length, effects()]).toEqual([1, total(100, 1)]);
  });
});

describe('付いた後の却下と、確定待ち・削除の後', () => {
  it.each([
    ['使える分が付いた後の却下', 'available', ['drain', 'rejected'], total(100, 1)],
    ['確定待ちの後の却下', 'pending', ['drain', 'rejected'], total(0, 1, 100)],
    ['処理が済んだ後の却下と再承認', 'available', ['drain', 'rejected', 'approved', 'drain'], total(250, 2)],
    ['成果の行が削除された後の処理', 'available', ['delete', 'drain'], total(150, 1)],
  ] as const)('%s：決めごとの分は、付いたまま残る', async (_name, status, steps, expected) => {
    rule(null, status);
    await single('approved', 'pending');
    for (const step of steps) {
      if (step === 'drain') await drain();
      else if (step === 'delete') sqlite.raw.exec("PRAGMA foreign_keys = OFF; DELETE FROM conversion_events WHERE id = 'ev'");
      else await single(step, step === 'rejected' ? 'approved' : 'rejected');
    }
    expect({ ...effects(), notices: expected.notices }).toEqual(expected);
    expect(push).toHaveBeenCalledTimes(expected.notices);
  });
});

describe('判断の版にする時刻', () => {
  it.each([['同じミリ秒', 0], ['時計が戻った', -5000]])('%s に承認・却下・再承認が済んでも、版は重ならず、マイルと知らせは再承認の1回分ある', async (_name, step) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T14:59:59.999Z') });
    rule();
    const versions: string[] = [];
    const decide = async (to: Decision, from: Decision | 'pending') => {
      expect((await single(to, from)).status).toBe(200);
      versions.push(event().at);
      vi.setSystemTime(Date.now() + step);
    };
    await decide('approved', 'pending');
    await decide('rejected', 'approved');
    await decide('approved', 'rejected');
    expect(versions).toEqual(['2026-12-31T23:59:59.999+09:00', '2027-01-01T00:00:00.000+09:00', '2027-01-01T00:00:00.001+09:00']);
    await drain();
    expect(effects()).toEqual(total(150, 2));
    expect(grants()).toBe(3);
  });

  it('前より後の判断は、判断した時刻のまま残る。同じ判断の送り直しでは変わらず、前の鍵で1回のまま', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T00:00:00.000Z') });
    await single('approved', 'pending');
    vi.setSystemTime(new Date('2026-12-01T00:00:05.000Z'));
    await single('approved', 'approved');
    expect([event().at, grants(), push.mock.calls.length]).toEqual(['2026-12-01T09:00:00.000+09:00', 1, 1]);
    expect(one<{ k: string }>("SELECT idempotency_key AS k FROM mileage_ledger").k).toBe('affiliate-conversion-grant:ev:2026-12-01T09:00:00.000+09:00');
    await single('rejected', 'approved');
    expect(event().at).toBe('2026-12-01T09:00:05.000+09:00');
  });
});
