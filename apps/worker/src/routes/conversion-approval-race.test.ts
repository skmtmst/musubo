/*
 * 判断を保存した後の処理の途中に、ほかの人の判断や LINE の失敗が挟まった時を、本物の表と本物のルートで確かめる。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';

const push = vi.fn();
vi.mock('../services/affiliate-notifier.js', async (original) => ({ ...await original<object>(), notifyAffiliateApproval: push }));
const audits: Array<[string, unknown, { result?: string; lineAccountId?: string; after?: { outcome: string } } | undefined]> = [];
vi.mock('../lib/audit-log.js', async (original) => ({ ...await original<object>(), auditLog: (_c: unknown, ...rest: never) => { audits.push(rest); } }));
const { conversions } = await import('./conversions.js');
const { affiliateUnsyncedRewards } = await import('./affiliate-unsynced-rewards.js');

type Decision = 'approved' | 'rejected';
let sqlite: SqliteD1;
const app = new Hono<Env>();
app.use('*', async (c, next) => {
  c.env = { DB: sqlite.db } as Env['Bindings'];
  c.set('staff', { id: 'owner-1', name: 'オーナー', role: 'owner', readOnly: false, tenantId: 'tenant-1' });
  await next();
});
app.route('/', conversions);
app.route('/', affiliateUnsyncedRewards);
const send = async (path: string, method: string, body: unknown) => {
  const response = await app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() as { code?: string; error?: string; data?: Record<string, unknown> } };
};
const BASE = '/api/affiliate-settlements/unsynced-rewards';
const single = (to: Decision, from: Decision | 'pending') => send('/api/conversions/events/ev/approval', 'PATCH', { status: to, expectedStatus: from });
const bulk = (to: Decision, from: Decision | 'pending') => send('/api/conversions/approvals/bulk', 'POST', { items: [{ id: 'ev', status: to, expectedStatus: from }] });
const retry = (query = '') => send(`${BASE}/ev/retry${query}`, 'POST', { lineAccountId: 'acc-1' });
const list = async (account = 'acc-1') => (await (await app.request(`${BASE}?lineAccountId=${account}`)).json() as { data: { count: number; notices: { count: number; items: unknown[] } } }).data;
const one = <T,>(sql: string) => sqlite.raw.prepare(sql).get() as T;
const n = (sql: string) => one<{ n: number }>(sql).n;
/** 残っているマイル・付与の数・ルールの待ち行列・知らせの回数。 */
const effects = () => ({
  miles: n(`SELECT COALESCE(SUM(amount), 0) AS n FROM mileage_ledger`),
  usable: n(`SELECT COALESCE(SUM(remaining_amount), 0) AS n FROM mileage_grant_lots WHERE status = 'available'`),
  grants: n(`SELECT COUNT(*) AS n FROM mileage_ledger WHERE entry_type = 'grant'`),
  queued: n('SELECT COUNT(*) AS n FROM mileage_event_queue'),
  notices: push.mock.calls.length,
});
const event = () => one<{ status: string; at: string; mark: string | null }>(`SELECT approval_status AS status, approved_at AS at, approval_notified_generation AS mark FROM conversion_events WHERE id = 'ev'`);
const sendRecord = () => one<{ status: string; failure_code: string | null } | undefined>(`SELECT status, failure_code FROM outbound_send_requests`);

/** pattern に合う文が書き込まれるか、一覧を読む直前に、step を1回だけ挟む。 */
const before = (pattern: RegExp, step: () => Promise<unknown>) => {
  let done = false;
  const once = async () => { if (!done) { done = true; await step(); } };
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
const lineError = (status: number) => Object.assign(new Error('LINE API error'), { status });

/** 承認済みで、確定が取り消し済みのまま。締めを止めている成果にする。 */
const seedUnsynced = () => sqlite.raw.exec(`
  UPDATE conversion_events SET approval_status = 'approved', approved_at = '2026-09-01T00:00:00.000Z' WHERE id = 'ev';
  INSERT INTO affiliate_reward_entries (id, organization_id, line_account_id, affiliate_id, conversion_event_id, entry_type, amount_minor, status, idempotency_key)
  VALUES ('c', 'tenant-1', 'acc-1', 'aff-1', 'ev', 'credit', 300, 'reversed', 'c'), ('d', 'tenant-1', 'acc-1', 'aff-1', 'ev', 'debit', 300, 'reversed', 'd')`);

beforeEach(() => {
  vi.restoreAllMocks();
  push.mockReset().mockResolvedValue(undefined);
  audits.length = 0;
  sqlite = createTestD1();
  sqlite.raw.exec(`
    INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括');
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id) VALUES ('acc-1', 'ch-1', '本店', 'token', 'secret', 1, 'tenant-1'), ('acc-2', 'ch-2', '秘密の別店', 'token2', 'secret2', 1, 'tenant-1');
    INSERT INTO staff_members (id, name, role, api_key, tenant_id, account_scope, permission_keys) VALUES ('owner-1', 'オーナー', 'owner', 'key', 'tenant-1', 'all', '[]');
    INSERT INTO friends (id, line_user_id, display_name, line_account_id) VALUES ('fr-1', 'U-1', '利用者', 'acc-1'), ('fr-2', 'U-2', '紹介者', 'acc-1'), ('fr-x', 'U-X', '別店の友だち', 'acc-2');
    INSERT INTO affiliates (id, name, code, friend_id, tenant_id, line_account_id, notify_on_conversion) VALUES ('aff-1', '田中紹介', 'CODE1', 'fr-2', 'tenant-1', 'acc-1', 1);
    INSERT INTO conversion_points (id, name, event_type, value, line_account_id) VALUES ('cp-1', '購入', 'purchase', 10000, 'acc-1'), ('cp-x', '別店の地点', 'purchase', 10000, 'acc-2');
    INSERT INTO tags (id, name, line_account_id, status) VALUES ('tag-a', '成果あり', 'acc-1', 'active');
    INSERT INTO affiliate_offers (id, name, reward_amount, reward_miles, line_account_id, created_at) VALUES ('offer', '秘密の案件', 300, 50, 'acc-1', '2026-08-01');
    INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at) VALUES ('link', 'aff-1', 'ref', 'acc-1', 'offer', '2026-08-01');
    INSERT OR IGNORE INTO mileage_programs (id, code, name, created_at, updated_at) VALUES ('default', 'default', 'マイル', '2026-08-01', '2026-08-01');
    INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, created_at) VALUES ('ev', 'cp-1', 'fr-1', 'aff-1', 'ref', '2026-09-01T00:00:00.000Z');
  `);
});

/** 承認の3つの口。どれも同じ後処理を通る。 */
const APPROVE = {
  単体: async () => (await single('approved', 'pending')).status,
  まとめて: async () => ((await bulk('approved', 'pending')).body.data as { conflicted: unknown[] }).conflicted.length === 1 ? 409 : 200,
  直す入口: async () => { seedUnsynced(); return (await retry()).status; },
};
const MOUTHS = ['単体', 'まとめて', '直す入口'] as const;

describe('承認の後処理の途中で、ほかの人が却下を済ませた時', () => {
  it.each(MOUTHS.flatMap((mouth) => ([
    ['出来事の記録', /INTO engagement_events/, 0, 0], ['ルールの待ち行列', /INTO mileage_event_queue/, 0, 0],
    ['マイルの付与', /INTO mileage_ledger/, 0, 1], ['知らせの送信権', /SET approval_notified_generation = \?/, 1, 1],
  ] as const).map(([name, pattern, grants, queued]) => ({ mouth, name, pattern, grants, queued }))))('$mouth：$name の直前なら、マイルを残さず、知らせず、済んだと言わない', async ({ mouth, pattern, grants, queued }) => {
    const interrupted = before(pattern, () => single('rejected', 'approved'));
    expect(await APPROVE[mouth]()).toBe(409);
    expect(interrupted()).toBe(true);
    expect(effects()).toEqual({ miles: 0, usable: 0, grants, queued, notices: 0 });
    expect(event()).toMatchObject({ status: 'rejected', mark: null });
    expect(sendRecord()).toBeUndefined();
  });

  it('却下からもう一度承認する時も、断る。保存できたか分からないとは言わない', async () => {
    await single('approved', 'pending');
    await single('rejected', 'approved');
    before(/INTO mileage_ledger/, () => single('rejected', 'approved'));
    const { status, body } = await single('approved', 'rejected');
    expect([status, body.code, body.data?.currentStatus]).toEqual([409, 'approval_conflict', 'rejected']);
    expect(effects()).toMatchObject({ miles: 0, usable: 0, notices: 1 });
  });

  it('同じ承認へ戻っていても、前の版の処理は続けず、マイルと知らせは新しい版の1回分だけ', async () => {
    before(/INTO mileage_ledger/, async () => { await single('rejected', 'approved'); await single('approved', 'rejected'); });
    expect((await single('approved', 'pending')).status).toBe(409);
    expect(effects()).toMatchObject({ miles: 50, usable: 50, grants: 1, notices: 1 });
  });

  it('判断した時刻が同じままでも、却下になっていれば付けず、知らせない', async () => {
    before(/INTO mileage_ledger/, async () => sqlite.raw.exec("UPDATE conversion_events SET approval_status = 'rejected'"));
    expect((await single('approved', 'pending')).status).toBe(409);
    expect(effects()).toMatchObject({ miles: 0, grants: 0, notices: 0 });
  });

  it('却下の後には、承認した出来事も残さない', async () => {
    before(/INTO engagement_events/, () => single('rejected', 'approved'));
    await single('approved', 'pending');
    expect(sqlite.raw.prepare('SELECT event_type AS type FROM engagement_events').all()).toEqual([{ type: 'affiliate_conversion_rejected' }]);
  });

  it('案件のタグを付ける直前に却下されたら、タグを付けず、知らせず、済んだと言わない', async () => {
    sqlite.raw.exec("UPDATE affiliate_offers SET tag_id = 'tag-a'");
    const interrupted = before(/FROM friend_tags WHERE friend_id = \? AND tag_id = \?/, () => single('rejected', 'approved'));
    expect((await single('approved', 'pending')).status).toBe(409);
    expect([interrupted(), n("SELECT COUNT(*) AS n FROM friend_tags WHERE tag_id = 'tag-a'"), push.mock.calls.length]).toEqual([true, 0, 0]);
  });

  it('シナリオを始める直前に却下されたら、始めず、済んだと言わない', async () => {
    sqlite.raw.exec(`INSERT INTO scenarios (id, name, trigger_type, is_active, delivery_mode, line_account_id, current_published_version_id) VALUES ('sc', '案内', 'manual', 1, 'relative', 'acc-1', 'sv');
      INSERT INTO scenario_versions (id, scenario_id, version_number, delivery_mode, steps_snapshot, actions_snapshot, status, published_at, created_at, updated_at) VALUES ('sv', 'sc', 1, 'relative', '[]', '[]', 'published', '2026-08-01', '2026-08-01', '2026-08-01');
      UPDATE affiliate_offers SET scenario_id = 'sc'`);
    const interrupted = before(/FROM friend_scenarios/, () => single('rejected', 'approved'));
    expect((await single('approved', 'pending')).status).toBe(409);
    expect([interrupted(), n('SELECT COUNT(*) AS n FROM friend_scenarios')]).toEqual([true, 0]);
  });
});

const REFUSED: Array<[string, unknown]> = [['400', lineError(400)], ['401', lineError(401)], ['429', lineError(429)], ['送る前に止まった', Object.assign(new Error('x'), { notStarted: true })]];
const UNKNOWN: Array<[string, unknown]> = [['通信切れ', new TypeError('fetch failed')], ['500', lineError(500)], ['503', lineError(503)], ['408', lineError(408)], ['409', lineError(409)]];
const notice = (kind: string) => ({ eventId: 'ev', affiliateName: '田中紹介', amount: 300, occurredAt: '2026-09-01T00:00:00.000Z', kind, friendName: '利用者', place: 'here' });

describe('LINE の知らせだけが済まない時', () => {
  it.each(REFUSED)('はっきり断られた（%s）：マイルは1回だけ。一覧に残り、押すと知らせだけを送る', async (_name, cause) => {
    seedUnsynced();
    push.mockRejectedValueOnce(cause);
    const first = await retry('?lineAccountId=acc-2');
    expect([first.status, first.body.code]).toEqual([422, 'REWARD_NOTICE_REFUSED']);
    expect(first.body.error).toContain('まだ送れていません');
    expect(await list()).toMatchObject({ count: 0, notices: { count: 1, items: [notice('refused')] } });
    expect(sendRecord()).toMatchObject({ status: 'failed' });
    expect((await retry('?lineAccountId=acc-2')).status).toBe(200);
    expect(effects()).toMatchObject({ miles: 50, grants: 1, notices: 2 });
    expect([(await list()).notices.count, sendRecord()?.status]).toEqual([0, 'succeeded']);
    expect((await retry()).status).toBe(404);
    expect(push.mock.calls[0]![5]).toBe(push.mock.calls[1]![5]);
    /* 判断は変えていないので更新とは残さず、店は確かめた店を残す。 */
    expect(audits.map(([action, , opts]) => [action, opts?.lineAccountId, opts?.result, opts?.after?.outcome])).toEqual([
      ['affiliate.settlement.retry_unsynced', 'acc-1', 'failed', 'notice_refused'], ['affiliate.settlement.retry_unsynced', 'acc-1', 'success', 'notice_sent'],
    ]);
  });

  it.each(UNKNOWN)('届いたか分からない（%s）：済んだと言わず、確かめるよう伝え、二度と送らない', async (_name, cause) => {
    seedUnsynced();
    push.mockRejectedValueOnce(cause);
    const first = await retry();
    expect([first.status, first.body.code]).toEqual([422, 'REWARD_NOTICE_UNKNOWN']);
    expect(first.body.error).toContain('届いたか確かめてください');
    expect((await list()).notices).toEqual({ count: 1, items: [notice('unknown')], page: 1 });
    const second = await retry();
    expect([second.status, second.body.code]).toEqual([409, 'REWARD_NOTICE_UNKNOWN']);
    expect((await single('approved', 'approved')).body.data).toMatchObject({ notice: expect.stringContaining('届いたか確かめて') });
    expect(effects()).toMatchObject({ miles: 50, grants: 1, notices: 1 });
    expect(audits[0]![2]).toMatchObject({ result: 'failed', after: { outcome: 'notice_unknown' } });
  });

  it.each(["RAISE(ABORT, 'x')", 'RAISE(IGNORE)'])('LINE は受け付けたのに結果を記録できない時（%s）も、分からない物として扱い、送り直さない', async (stop) => {
    seedUnsynced();
    sqlite.raw.exec(`CREATE TRIGGER stop_done BEFORE UPDATE ON outbound_send_requests WHEN NEW.status = 'succeeded' BEGIN SELECT ${stop}; END`);
    expect((await retry()).body.code).toBe('REWARD_NOTICE_UNKNOWN');
    expect((await retry()).status).toBe(409);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('断られた記録を残せない時は、送信権も戻さず、分からない物として扱う', async () => {
    seedUnsynced();
    push.mockRejectedValueOnce(lineError(400));
    sqlite.raw.exec("CREATE TRIGGER stop_failed BEFORE UPDATE ON outbound_send_requests WHEN NEW.status = 'failed' BEGIN SELECT RAISE(ABORT, 'x'); END");
    expect((await retry()).body.code).toBe('REWARD_NOTICE_UNKNOWN');
    expect(event().mark).toBe(event().at);
  });

  it('同時に押した片方が送っている間、もう片方は済んだと言わない。断られた後は、もう一度送れる', async () => {
    seedUnsynced();
    let fail!: (cause: unknown) => void;
    push.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    const first = retry();
    await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    const second = await retry();
    expect([second.status, second.body.code]).toEqual([409, 'REWARD_NOTICE_SENDING']);
    expect((await single('approved', 'approved')).body).toMatchObject({ code: 'approval_notice_incomplete', error: expect.stringContaining('送っている途中') });
    fail(lineError(400));
    expect((await first).body.code).toBe('REWARD_NOTICE_REFUSED');
    expect((await list()).notices.count).toBe(1);
    expect((await retry()).status).toBe(200);
    expect(effects()).toMatchObject({ miles: 50, grants: 1, notices: 2 });
  });

  it('台帳の食い違いを見た後で、送信権を先に取られていた時も、済んだと言わない', async () => {
    seedUnsynced();
    let finish!: () => void;
    let other!: Promise<unknown>;
    push.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    before(/SET approval_notified_generation = \?/, async () => {
      other = single('approved', 'approved');
      await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    });
    expect((await retry()).body.code).toBe('REWARD_NOTICE_SENDING');
    finish();
    await other;
    expect([push.mock.calls.length, sendRecord()?.status]).toEqual([1, 'succeeded']);
  });

  it('送っている途中で止まった記録は、時間が過ぎたら「分からない」として並べ、送り直さない', async () => {
    seedUnsynced();
    push.mockRejectedValueOnce(lineError(400));
    await retry();
    sqlite.raw.exec("UPDATE outbound_send_requests SET status = 'in_progress', failure_code = NULL, retryable = 0, lease_token = 't', lease_expires_at = '2026-01-01T00:00:00.000Z'; UPDATE conversion_events SET approval_notified_generation = approved_at");
    expect((await list()).notices).toEqual({ count: 1, items: [notice('unknown')], page: 1 });
    expect((await retry()).status).toBe(409);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('普段の承認：断られたら残りがあると返し、もう一度送ると知らせだけを送る', async () => {
    push.mockRejectedValueOnce(lineError(400)).mockRejectedValueOnce(lineError(400));
    const first = await single('approved', 'pending');
    expect([first.status, first.body.code]).toEqual([422, 'approval_notice_incomplete']);
    expect(first.body.error).toContain('LINEの知らせは、まだ送れていません');
    expect((await bulk('approved', 'approved')).body.data).toMatchObject({ succeeded: [], failed: [{ id: 'ev', decision: 'saved', left: 'notice', approvedAt: event().at, error: expect.stringContaining('まだ送れていません') }] });
    expect((await single('approved', 'approved')).status).toBe(200);
    expect(effects()).toMatchObject({ miles: 50, grants: 1, notices: 3 });
    expect(audits.filter(([action]) => action === 'conversion.approval.update')).toHaveLength(1);
  });

  /** 知らせだけの送り直し。版を渡さなければ、今の版を見ていたことにする。 */
  const noticeOnly = (approvedAt = event().at) => send('/api/conversions/events/ev/approval', 'PATCH', { status: 'approved', expectedStatus: 'approved', only: 'notice', approvedAt });
  const tagged = () => n("SELECT COUNT(*) AS n FROM friend_tags WHERE tag_id = 'tag-a'");

  it('普段の承認：知らせだけの印で送り直すと、知らせだけを送り、手で取り除いたタグをもう一度付けず、マイルも増やさない', async () => {
    sqlite.raw.exec("UPDATE affiliate_offers SET tag_id = 'tag-a'");
    push.mockRejectedValueOnce(lineError(400)).mockRejectedValueOnce(lineError(400));
    expect((await single('approved', 'pending')).body.code).toBe('approval_notice_incomplete');
    expect(tagged()).toBe(1);
    sqlite.raw.exec("DELETE FROM friend_tags WHERE tag_id = 'tag-a'");
    const again = await noticeOnly();
    expect([again.status, again.body.code, again.body.error]).toEqual([422, 'approval_notice_incomplete', expect.stringContaining('知らせだけを送り直します')]);
    expect((await noticeOnly()).status).toBe(200);
    expect([tagged(), effects()]).toEqual([0, expect.objectContaining({ miles: 50, grants: 1, notices: 3 })]);
    expect(sendRecord()).toMatchObject({ status: 'succeeded' });
    expect((await noticeOnly()).status).toBe(200);
    expect(push).toHaveBeenCalledTimes(3);
    expect(audits.filter(([action]) => action === 'conversion.approval.update')).toHaveLength(1);
  });

  it('知らせだけの印でも、届いたか分からない知らせは送り直さず、確かめるよう伝える', async () => {
    push.mockRejectedValueOnce(lineError(500));
    await single('approved', 'pending');
    const again = await noticeOnly();
    expect([again.status, again.body.data?.notice]).toEqual([200, expect.stringContaining('届いたか確かめて')]);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('知らせをまだ一度も送ろうとしていない承認は、知らせだけの印では送らず、済んだと確かめられないと返す。いつもの送り直しで終える', async () => {
    sqlite.raw.exec("CREATE TRIGGER stop_event BEFORE INSERT ON engagement_events BEGIN SELECT RAISE(ABORT, 'x'); END");
    expect((await single('approved', 'pending')).body.code).toBe('approval_followup_incomplete');
    sqlite.raw.exec('DROP TRIGGER stop_event');
    const again = await noticeOnly();
    expect([again.status, again.body.code, again.body.error]).toEqual([422, 'approval_followup_incomplete', expect.stringContaining('済んだと確かめられない')]);
    expect(effects()).toMatchObject({ miles: 0, notices: 0 });
    expect((await single('approved', 'approved')).status).toBe(200);
    expect(effects()).toMatchObject({ miles: 50, grants: 1, notices: 1 });
  });

  it('知らせだけの印は、却下された成果では送らずに断り、承認のままの送り直し以外には付けられない', async () => {
    push.mockRejectedValueOnce(lineError(400));
    await single('approved', 'pending');
    await single('rejected', 'approved');
    expect([(await noticeOnly()).status, push.mock.calls.length]).toEqual([409, 1]);
    for (const body of [
      { status: 'approved', expectedStatus: 'pending', only: 'notice', approvedAt: 'x' }, { status: 'rejected', expectedStatus: 'rejected', only: 'notice', approvedAt: 'x' },
      { status: 'approved', expectedStatus: 'approved', only: 'all' }, { status: 'approved', expectedStatus: 'approved', only: 'notice' },
    ]) {
      expect((await send('/api/conversions/events/ev/approval', 'PATCH', body)).status).toBe(400);
    }
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('送信の記録が済んでいない間に送信の印だけが外れても、知らせを送り直さない', async () => {
    push.mockRejectedValueOnce(lineError(500));
    await single('approved', 'pending');
    expect(sendRecord()).toMatchObject({ status: 'unknown' });
    sqlite.raw.exec('UPDATE conversion_events SET approval_notified_generation = NULL');
    await single('approved', 'approved');
    await noticeOnly();
    expect([push.mock.calls.length, sendRecord()?.status]).toEqual([1, 'unknown']);
  });

  it('同じ店の番号でも、別の組織の紹介者の知らせは、一覧に出さず、送り直さない', async () => {
    sqlite.raw.exec(`
      INSERT INTO tenants (id, name) VALUES ('tenant-2', '別の組織');
      INSERT INTO affiliates (id, name, code, friend_id, tenant_id, line_account_id, notify_on_conversion) VALUES ('aff-t2', '別組織の紹介者', 'CODE2', 'fr-1', 'tenant-2', 'acc-1', 1);
      INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, approved_at, created_at)
        VALUES ('ev-t2', 'cp-1', 'fr-1', 'aff-t2', 'ref', 'approved', '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z');
      INSERT INTO outbound_send_requests (idempotency_key, channel, resource_id, payload_hash, line_account_id, status, attempt_count, retryable, failure_code, last_failed_at, created_at, updated_at)
        VALUES ('k-t2', 'line', 'affiliate-approval:ev-t2:2026-09-01T00:00:00.000Z', 'h', 'acc-1', 'failed', 1, 1, 'LINE_REFUSED', '2026-09-01', '2026-09-01', '2026-09-01')`);
    const shown = await list();
    expect([shown.notices.count, JSON.stringify(shown)]).toEqual([0, expect.not.stringContaining('別組織')]);
    expect((await send(`${BASE}/ev-t2/retry`, 'POST', { lineAccountId: 'acc-1' })).status).toBe(404);
    expect(push).not.toHaveBeenCalled();
  });

  it('まとめて承認：届いたか分からない成果を、済んだ物と分けて知らせる', async () => {
    push.mockRejectedValueOnce(lineError(500));
    expect((await bulk('approved', 'pending')).body.data).toMatchObject({ succeeded: ['ev'], failed: [], noticeUnknown: ['ev'] });
  });

  it('送る相手がいない時は、送信の記録を残さず、残りにもしない', async () => {
    seedUnsynced();
    push.mockResolvedValueOnce('skipped');
    expect((await retry()).status).toBe(200);
    expect([sendRecord(), (await list()).notices.count]).toEqual([undefined, 0]);
  });

  it('却下した成果・通知を切った紹介者・別の店からは、残りの知らせに出さない。別の店の成果は名前を伏せる', async () => {
    seedUnsynced();
    push.mockRejectedValueOnce(lineError(400));
    await retry();
    expect((await list('acc-2')).notices.count).toBe(0);
    sqlite.raw.exec("UPDATE conversion_events SET conversion_point_id = 'cp-x'");
    const text = JSON.stringify(await list());
    expect(text).toContain('"place":"other"');
    expect(text).not.toMatch(/利用者|秘密|別店|acc-2|cp-x/);
    sqlite.raw.exec("UPDATE conversion_events SET conversion_point_id = 'cp-1', friend_id = 'fr-x'");
    expect((await list()).notices.items).toEqual([{ ...notice('refused'), friendName: null }]);
    sqlite.raw.exec('UPDATE affiliates SET notify_on_conversion = 0');
    expect((await list()).notices.count).toBe(0);
    sqlite.raw.exec("UPDATE affiliates SET notify_on_conversion = 1; UPDATE conversion_events SET approval_status = 'rejected'");
    expect((await list()).notices.count).toBe(0);
  });
});

describe('知らせだけの送り直しは、今の記録で後の処理が済んだと分かる時だけ送る', () => {
  const noticeOnly = (approvedAt = event().at) => send('/api/conversions/events/ev/approval', 'PATCH', { status: 'approved', expectedStatus: 'approved', only: 'notice', approvedAt });
  const tagged = () => n("SELECT COUNT(*) AS n FROM friend_tags WHERE tag_id = 'tag-a'");
  const stopTags = () => sqlite.raw.exec("CREATE TRIGGER stop_tag BEFORE INSERT ON friend_tags BEGIN SELECT RAISE(ABORT, 'x'); END");
  const NONE_TEXT = '知らせを送る相手か設定が無いため、LINEの知らせは送っていません。';

  it('案件のタグが付かなかった承認は、知らせを送らずにタグの残りを返す。付いた後に知らせを1回だけ送る', async () => {
    sqlite.raw.exec("UPDATE affiliate_offers SET tag_id = 'tag-a'");
    stopTags();
    expect((await single('approved', 'pending')).body.code).toBe('offer_actions_incomplete');
    // 送ってはいないが、知らせがまだだと分かる「待っている」記録は残る。
    expect([push.mock.calls.length, event().mark, sendRecord()]).toEqual([0, null, { status: 'failed', failure_code: 'APPROVAL_NOTICE_WAITING' }]);
    sqlite.raw.exec('DROP TRIGGER stop_tag');
    expect((await single('approved', 'approved')).status).toBe(200);
    expect([tagged(), push.mock.calls.length, sendRecord()?.status]).toEqual([1, 1, 'succeeded']);
  });

  it('画面が見ていた承認と今の承認が違えば、知らせを送らず 409 で読み直しを求める。新しい承認でタグが付かなくても付け直さない', async () => {
    sqlite.raw.exec("UPDATE affiliate_offers SET tag_id = 'tag-a'");
    push.mockRejectedValueOnce(lineError(400));
    const first = await single('approved', 'pending');
    const seen = first.body.data?.approvedAt as string;
    expect([first.body.code, seen]).toEqual(['approval_notice_incomplete', event().at]);
    await single('rejected', 'approved');
    sqlite.raw.exec('DELETE FROM friend_tags');
    stopTags();
    await new Promise((resolve) => setTimeout(resolve, 2));
    expect((await single('approved', 'rejected')).body.code).toBe('offer_actions_incomplete');
    sqlite.raw.exec('DROP TRIGGER stop_tag');
    expect(event().at).not.toBe(seen);
    const stale = await noticeOnly(seen);
    expect([stale.status, stale.body.code, stale.body.error]).toEqual([409, 'approval_conflict', '状態が変わりました。読み直してください。']);
    expect([tagged(), push.mock.calls.length]).toEqual([0, 1]);
    const current = await noticeOnly();
    expect([current.status, current.body.code]).toEqual([422, 'approval_followup_incomplete']);
    expect([tagged(), push.mock.calls.length]).toEqual([0, 1]);
  });

  it('送る相手がいなかった承認の後にタグが付かなかった時も、知らせだけの印では済んだと言わない', async () => {
    sqlite.raw.exec("UPDATE affiliate_offers SET tag_id = 'tag-a'");
    stopTags();
    push.mockResolvedValueOnce('skipped');
    expect((await single('approved', 'pending')).body.code).toBe('offer_actions_incomplete');
    sqlite.raw.exec('DROP TRIGGER stop_tag');
    const again = await noticeOnly();
    expect([again.status, again.body.code]).toEqual([422, 'approval_followup_incomplete']);
    expect([tagged(), push.mock.calls.length]).toEqual([0, 0]);
  });

  it('報酬の記録が承認と食い違っている間は、知らせだけを送らず、報酬の記録の残りを返す', async () => {
    push.mockRejectedValueOnce(lineError(400));
    await single('approved', 'pending');
    sqlite.raw.exec(`INSERT INTO affiliate_reward_entries (id, organization_id, line_account_id, affiliate_id, conversion_event_id, entry_type, amount_minor, status, idempotency_key)
      VALUES ('c', 'tenant-1', 'acc-1', 'aff-1', 'ev', 'credit', 300, 'reversed', 'c'), ('d', 'tenant-1', 'acc-1', 'aff-1', 'ev', 'debit', 300, 'reversed', 'd')`);
    const again = await noticeOnly();
    expect([again.status, again.body.code, again.body.error]).toEqual([422, 'approval_followup_incomplete', expect.stringContaining('報酬の記録が承認と食い違っている')]);
    expect([push.mock.calls.length, (await list()).count]).toEqual([1, 1]);
  });

  it.each([
    ['送り直す時に送る相手がいない', () => { push.mockResolvedValueOnce('skipped'); }],
    ['紹介者の店が外れていて、承認の時と同じ決め方で送る相手がいない', () => { sqlite.raw.exec('UPDATE affiliates SET line_account_id = NULL'); push.mockResolvedValueOnce('skipped'); }],
    ['紹介者が知らせを切った', () => { sqlite.raw.exec('UPDATE affiliates SET notify_on_conversion = 0'); }],
  ])('%s時は、送っていないと 422 で返し、支払いの画面と同じ文にする', async (_name, arrange) => {
    push.mockRejectedValueOnce(lineError(400));
    await single('approved', 'pending');
    arrange();
    const again = await noticeOnly();
    expect([again.status, again.body.code, again.body.error]).toEqual([422, 'approval_notice_none', NONE_TEXT]);
    expect(push.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('紹介者の店が外れていても、承認の時と同じ決め方で送れる時は、知らせだけを1通送る', async () => {
    push.mockRejectedValueOnce(lineError(400));
    await single('approved', 'pending');
    sqlite.raw.exec('UPDATE affiliates SET line_account_id = NULL');
    expect((await noticeOnly()).status).toBe(200);
    expect(push.mock.calls.length).toBe(2);
    expect(sendRecord()).toMatchObject({ status: 'succeeded' });
    expect((await noticeOnly()).status).toBe(200);
    expect(push.mock.calls.length).toBe(2);
  });

  it('支払いの画面の直す入口でも、送る相手がいない時は同じ文を返す', async () => {
    seedUnsynced();
    push.mockRejectedValueOnce(lineError(400));
    await retry();
    push.mockResolvedValueOnce('skipped');
    const again = await retry();
    expect([again.status, again.body.code, again.body.error]).toEqual([422, 'REWARD_NOTICE_NONE', NONE_TEXT]);
  });

  it('送る相手がいなくて送らなかった記録を消せない時も、届いたか分からない物にはしない', async () => {
    push.mockResolvedValueOnce('skipped');
    sqlite.raw.exec("CREATE TRIGGER stop_del BEFORE DELETE ON outbound_send_requests BEGIN SELECT RAISE(ABORT, 'x'); END");
    expect((await single('approved', 'pending')).status).toBe(200);
    expect(sendRecord()).toEqual({ status: 'failed', failure_code: 'LINE_NOT_SENT' });
    expect((await list()).notices.items).toEqual([notice('refused')]);
  });

  it('送り直す直前に却下→承認され、新しい承認の知らせも断られた時は、別の知らせとして 409 を返す', async () => {
    push.mockRejectedValueOnce(lineError(400));
    await single('approved', 'pending');
    const seen = event().at;
    before(/SET approval_notified_generation = \?/, async () => {
      push.mockRejectedValueOnce(lineError(400));
      await single('rejected', 'approved');
      await new Promise((resolve) => setTimeout(resolve, 2));
      await single('approved', 'rejected');
    });
    const again = await noticeOnly(seen);
    expect([again.status, again.body.code]).toEqual([409, 'approval_conflict']);
    expect(push).toHaveBeenCalledTimes(2);
  });
});
