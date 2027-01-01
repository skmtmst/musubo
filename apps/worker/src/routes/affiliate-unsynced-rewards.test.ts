/*
 * 締めを止める食い違いの一覧と、1件ずつのやり直しを、本物の表と本物のルートで確かめる。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { previewAffiliateAccountSettlement } from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { createBroadcastRetryKey } from '../features/broadcasts/broadcast-retry-key/index.js';

const notifyAffiliateApproval = vi.fn().mockResolvedValue(undefined);
vi.mock('../services/affiliate-notifier.js', async (original) => ({ ...await original<object>(), notifyAffiliateApproval }));
const audits: unknown[][] = [];
vi.mock('../lib/audit-log.js', async (original) => ({ ...await original<object>(), auditLog: (_c: unknown, ...rest: unknown[]) => { audits.push(rest); } }));
const { affiliateUnsyncedRewards } = await import('./affiliate-unsynced-rewards.js');

let sqlite: SqliteD1;
type Staff = { role: 'owner' | 'admin' | 'staff'; permissionKeys?: string[]; accountScope?: string };
let staff: Staff;
const app = new Hono<Env>();
app.use('*', async (c, next) => {
  c.env = { DB: sqlite.db } as Env['Bindings'];
  c.set('staff', { id: 'owner-1', name: '担当', readOnly: false, tenantId: 'tenant-1', ...staff } as never);
  await next();
});
app.route('/', affiliateUnsyncedRewards);
const BASE = '/api/affiliate-settlements/unsynced-rewards';
const list = (account = 'acc-1', pages = '') => app.request(`${BASE}?lineAccountId=${account}${pages}`);
const retry = (id = 'ev', lineAccountId: unknown = 'acc-1') => app.request(`${BASE}/${id}/retry`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lineAccountId }),
});
const answer = async (response: Response) => [response.status, (await response.json() as { code?: string }).code];
const n = (sql: string) => (sqlite.raw.prepare(sql).get() as { n: number }).n;
const credit = (id = 'ev') => (sqlite.raw.prepare(`SELECT status FROM affiliate_reward_entries WHERE conversion_event_id = ? AND entry_type = 'credit'`).get(id) as { status: string }).status;
const effects = () => ({
  grants: n(`SELECT COUNT(*) AS n FROM mileage_ledger WHERE source = 'affiliate_conversion' AND entry_type = 'grant'`),
  debits: n(`SELECT COUNT(*) AS n FROM affiliate_reward_entries WHERE entry_type = 'debit'`),
  notices: notifyAffiliateApproval.mock.calls.length,
});
const unsynced = async () => (await previewAffiliateAccountSettlement(sqlite.db, { tenantId: 'tenant-1', lineAccountId: 'acc-1', periodFrom: '2026-08-01T00:00:00.000Z', periodTo: '2026-09-30T00:00:00.000Z' })).unsyncedRewards.count;

/** 却下なのに確定が有効のまま（reversal）、または承認なのに取り消し済みのまま（approval）の成果。 */
const add = (id: string, kind: 'reversal' | 'approval' = 'reversal', at = '2026-09-01T00:00:00.000Z', point: string | null = 'cp-1', friend = 'fr-1') => {
  sqlite.raw.prepare(`INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, approved_at, created_at, metadata) VALUES (?, ?, ?, 'aff-1', 'ref', ?, ?, ?, '{"orderNumber":"ORDER-777"}')`)
    .run(id, point, friend, kind === 'reversal' ? 'rejected' : 'approved', at, at);
  const entry = sqlite.raw.prepare(`INSERT INTO affiliate_reward_entries (id, organization_id, line_account_id, affiliate_id, conversion_event_id, entry_type, amount_minor, status, idempotency_key) VALUES (?, 'tenant-1', 'acc-1', 'aff-1', ?, ?, 300, ?, ?)`);
  entry.run(`${id}-c`, id, 'credit', kind === 'reversal' ? 'settled' : 'reversed', `${id}-c`);
  if (kind === 'approval') entry.run(`${id}-d`, id, 'debit', 'reversed', `${id}-d`);
};

/** 承認も記録も済み、知らせだけが残った成果。 */
const addNotice = async (id: string, status: 'failed' | 'unknown' = 'failed') => {
  add(id, 'approval');
  sqlite.raw.prepare("DELETE FROM affiliate_reward_entries WHERE conversion_event_id = ? AND entry_type = 'debit'").run(id);
  sqlite.raw.prepare("UPDATE affiliate_reward_entries SET status = 'settled' WHERE conversion_event_id = ?").run(id);
  sqlite.raw.prepare(`INSERT INTO outbound_send_requests (idempotency_key, channel, line_account_id, resource_id, payload_hash, status, failure_code, last_failed_at, created_at, updated_at)
    SELECT ?, 'line', 'acc-1', ? || id || ':' || approved_at, 'x', ?, 'x', approved_at, approved_at, approved_at FROM conversion_events WHERE id = ?`)
    .run(await createBroadcastRetryKey('affiliate-approval', id, '2026-09-01T00:00:00.000Z'), 'affiliate-approval:', status, id);
};

beforeEach(() => {
  vi.restoreAllMocks();
  notifyAffiliateApproval.mockReset().mockResolvedValue(undefined);
  audits.length = 0;
  staff = { role: 'owner' };
  sqlite = createTestD1();
  sqlite.raw.exec(`
    INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括');
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id) VALUES ('acc-1', 'ch-1', '本店', 'token', 'secret', 1, 'tenant-1'), ('acc-2', 'ch-2', '秘密の別店', 'token2', 'secret2', 1, 'tenant-1');
    INSERT INTO staff_members (id, name, role, api_key, tenant_id, account_scope, permission_keys) VALUES ('owner-1', 'オーナー', 'owner', 'key', 'tenant-1', 'all', '[]');
    INSERT INTO friends (id, line_user_id, display_name, line_account_id) VALUES ('fr-1', 'U-1', '利用者', 'acc-1'), ('fr-2', 'U-2', '紹介者の友だち', 'acc-1'), ('fr-x', 'U-X', '別店の友だち', 'acc-2');
    INSERT INTO affiliates (id, name, code, friend_id, tenant_id, line_account_id, notify_on_conversion) VALUES ('aff-1', '田中紹介', 'CODE1', 'fr-2', 'tenant-1', 'acc-1', 1), ('aff-2', '鈴木紹介', 'CODE2', NULL, 'tenant-1', 'acc-1', 1);
    INSERT INTO conversion_points (id, name, event_type, value, line_account_id) VALUES ('cp-1', '購入', 'purchase', 10000, 'acc-1'), ('cp-x', '別店の地点', 'purchase', 10000, 'acc-2'), ('cp-n', '店なしの地点', 'purchase', 10000, NULL);
    INSERT INTO affiliate_offers (id, name, reward_amount, reward_miles, line_account_id, created_at) VALUES ('offer', '秘密の案件', 300, 50, 'acc-1', '2026-08-01');
    INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at) VALUES ('link', 'aff-1', 'ref', 'acc-1', 'offer', '2026-08-01');
    INSERT OR IGNORE INTO mileage_programs (id, code, name, created_at, updated_at) VALUES ('default', 'default', 'マイル', '2026-08-01', '2026-08-01');
  `);
});

describe('食い違いの一覧', () => {
  it('種類・紹介者・額・日と、この店の成果だけ友だちの名前を返す', async () => {
    add('here');
    add('other', 'approval', '2026-09-03T00:00:00.000Z', 'cp-x', 'fr-x');
    add('mixed', 'reversal', '2026-09-02T00:00:00.000Z', 'cp-x', 'fr-1');
    add('guest', 'reversal', '2026-08-30T00:00:00.000Z', 'cp-1', 'fr-x');
    add('none', 'reversal', '2026-08-31T00:00:00.000Z', 'cp-n', 'fr-1');
    const response = await list();
    const text = await response.text();
    const base = { affiliateName: '田中紹介', amount: 300, fixable: true, friendName: null };
    expect(JSON.parse(text).data).toEqual({ count: 5, unfixableCount: 0, page: 1, items: [
      { ...base, eventId: 'other', occurredAt: '2026-09-03T00:00:00.000Z', kind: 'approval', place: 'other' },
      { ...base, eventId: 'mixed', occurredAt: '2026-09-02T00:00:00.000Z', kind: 'reversal', place: 'other' },
      { ...base, eventId: 'here', occurredAt: '2026-09-01T00:00:00.000Z', kind: 'reversal', place: 'here', friendName: '利用者' },
      { ...base, eventId: 'none', occurredAt: '2026-08-31T00:00:00.000Z', kind: 'reversal', place: 'none' },
      { ...base, eventId: 'guest', occurredAt: '2026-08-30T00:00:00.000Z', kind: 'reversal', place: 'here' },
    ], notices: { count: 0, items: [], page: 1 } });
    expect(text).not.toMatch(/秘密|別店|店なし|ORDER-777|acc-2|cp-|fr-/);
  });

  it('紹介者が外れた物は最後に並べ、直せないと返す。別の組織・別の店からは見えない', async () => {
    add('moved', 'reversal', '2026-09-09T00:00:00.000Z');
    add('ok');
    sqlite.raw.exec("UPDATE conversion_events SET affiliate_id = 'aff-2' WHERE id = 'moved'");
    const { data } = await (await list()).json() as { data: { count: number; unfixableCount: number; items: Array<{ eventId: string; fixable: boolean }> } };
    expect([data.count, data.unfixableCount, data.items.map((item) => [item.eventId, item.fixable])]).toEqual([2, 1, [['ok', true], ['moved', false]]]);
    expect(await (await list('acc-2')).json()).toMatchObject({ data: { count: 0, items: [] } });
    expect((await list('acc-zzz')).status).toBe(404);
    expect(await answer(await retry('moved'))).toEqual([409, 'UNSYNCED_NOT_FIXABLE']);
    sqlite.raw.exec("UPDATE conversion_events SET affiliate_id = 'aff-1'; UPDATE affiliates SET line_account_id = 'acc-2' WHERE id = 'aff-1'");
    expect(await (await list()).json()).toMatchObject({ data: { count: 2, unfixableCount: 2, items: [{ affiliateName: null }, { affiliateName: null }] } });
    expect(await answer(await retry('ok'))).toEqual([409, 'UNSYNCED_NOT_FIXABLE']);
    expect(credit('ok')).toBe('settled');
  });

  it('20件ずつ、重なりも抜けも無く送れ、数は全件を返す。無いページや読めないページでも、0件とは言わない', async () => {
    for (let index = 0; index < 23; index += 1) add(`e${index}`, 'reversal', `2026-09-01T00:00:${String(index % 5).padStart(2, '0')}.000Z`);
    const read = async (pages: string) => {
      const { data } = await (await list('acc-1', pages)).json() as { data: { count: number; page: number; items: Array<{ eventId: string }> } };
      return { count: data.count, page: data.page, ids: data.items.map((item) => item.eventId) };
    };
    const [first, second] = [await read(''), await read('&page=2')];
    expect([first.count, first.page, first.ids.length, second.count, second.page, second.ids.length]).toEqual([23, 1, 20, 23, 2, 3]);
    expect(new Set([...first.ids, ...second.ids]).size).toBe(23);
    expect(await read('&page=9')).toEqual(second);
    for (const page of ['0', '-1', '1.5', 'x', '']) expect(await read(`&page=${page}`)).toEqual(first);
  });

  it('送り直せない知らせが20件を超えても、次のページで残りを見られる。知らせのページは成果のページと別に動く', async () => {
    add('ev');
    for (let index = 0; index < 22; index += 1) await addNotice(`n${String(index).padStart(2, '0')}`, 'unknown');
    const read = async (pages: string) => (await (await list('acc-1', pages)).json() as { data: { page: number; notices: { count: number; page: number; items: Array<{ eventId: string }> } } }).data;
    const [first, second] = [await read(''), await read('&noticePage=2')];
    expect([first.notices.count, first.notices.items.length, second.notices.page, second.notices.items.length, second.page]).toEqual([22, 20, 2, 2, 1]);
    expect(new Set([...first.notices.items, ...second.notices.items].map((item) => item.eventId)).size).toBe(22);
    expect((await read('&noticePage=9')).notices).toEqual(second.notices);
  });
});

describe('1件ずつのやり直し', () => {
  it.each([['reversal', 'reversed'], ['approval', 'settled']] as const)('%s：記録が今の判断に合い、判断は変わらず、締めを止めなくなる', async (kind, status) => {
    add('ev', kind);
    add('ev-2', kind);
    const decided = () => sqlite.raw.prepare("SELECT approval_status, approved_at FROM conversion_events WHERE id = 'ev'").get();
    const before = decided();
    expect(await unsynced()).toBe(2);
    expect(await answer(await retry())).toEqual([200, undefined]);
    expect([credit(), credit('ev-2') === status, decided(), await unsynced()]).toEqual([status, false, before, 1]);
    expect(audits).toContainEqual(['affiliate.settlement.retry_unsynced', { kind: 'conversion_event', id: 'ev' }, { result: 'success', lineAccountId: 'acc-1', after: { outcome: 'done' } }]);
  });

  it('まだ送っていない知らせとマイルは1回だけ済ませ、もう一度押しても、同時に2人が押しても増えない', async () => {
    add('ev', 'approval');
    const both = await Promise.all([retry(), retry()]);
    expect(both.map((response) => response.status).sort()[0]).toBe(200);
    expect(effects()).toEqual({ grants: 1, debits: 1, notices: 1 });
    expect(await answer(await retry())).toEqual([404, 'UNSYNCED_NOT_FOUND']);
    expect(effects()).toEqual({ grants: 1, debits: 1, notices: 1 });
  });

  it('取り消しを同時に2人が押しても、差し引きの記録は1件だけ', async () => {
    add('ev');
    await Promise.all([retry(), retry()]);
    expect(effects()).toEqual({ grants: 0, debits: 1, notices: 0 });
  });

  it('別の店の成果でも直せて、返事にその店の事を出さない', async () => {
    add('ev', 'approval', undefined, 'cp-x', 'fr-x');
    const response = await retry();
    expect([response.status, await response.json()]).toEqual([200, { success: true, data: { eventId: 'ev' } }]);
    expect(credit()).toBe('settled');
  });

  it.each([['here', 'cp-1', '残りがあります。成果承認で'], ['other', 'cp-x', '残りがあります。その成果の店の成果承認で']])('記録は直り、マイルだけ残った時（%s）は、続きの場所を伝える', async (_place, point, text) => {
    add('ev', 'approval', undefined, point);
    sqlite.raw.exec("CREATE TRIGGER stop_miles BEFORE INSERT ON mileage_ledger BEGIN SELECT RAISE(ABORT, '秘密の案件'); END");
    const response = await retry();
    const body = await response.json() as { code: string; error: string };
    expect([response.status, body.code]).toEqual([422, 'REWARD_FOLLOWUP_LEFT']);
    expect(body.error).toContain(text);
    expect(JSON.stringify(body)).not.toContain('秘密');
    expect(credit()).toBe('settled');
    expect(audits.at(-1)?.[2]).toMatchObject({ result: 'failed', after: { outcome: 'followup_left' } });
  });

  it('記録が書けなかった時は、もう一度押せると伝え、押すと直る', async () => {
    add('ev');
    vi.spyOn(sqlite.db, 'batch').mockRejectedValueOnce(new Error('SQLITE_BUSY'));
    expect(await answer(await retry())).toEqual([422, 'REWARD_SYNC_LEFT']);
    expect(await unsynced()).toBe(1);
    expect(await answer(await retry())).toEqual([200, undefined]);
    expect(await unsynced()).toBe(0);
  });

  it('押す間に判断が変わったら何も書かず、変わった後の判断を教えずに断る', async () => {
    add('ev');
    const batch = sqlite.db.batch.bind(sqlite.db);
    vi.spyOn(sqlite.db, 'batch').mockImplementationOnce((async (statements: D1PreparedStatement[]) => {
      sqlite.raw.exec("UPDATE conversion_events SET approval_status = 'approved' WHERE id = 'ev'");
      return batch(statements);
    }) as D1Database['batch']);
    const response = await retry();
    const text = await response.text();
    expect([response.status, JSON.parse(text).code]).toEqual([409, 'VERSION_CONFLICT']);
    expect(text).not.toContain('approved');
    expect([credit(), effects()]).toEqual(['settled', { grants: 0, debits: 0, notices: 0 }]);
  });

  it('食い違いの無い成果・別の店からの指定・店の指定なしでは、何も動かさない', async () => {
    add('ev');
    expect(await answer(await retry('nothing'))).toEqual([404, 'UNSYNCED_NOT_FOUND']);
    expect(await answer(await retry('ev', 'acc-2'))).toEqual([404, 'UNSYNCED_NOT_FOUND']);
    expect(await answer(await retry('ev', 'acc-zzz'))).toEqual([404, 'UNSYNCED_NOT_FOUND']);
    expect((await retry('ev', null)).status).toBe(400);
    expect(credit()).toBe('settled');
  });

  it('見られない店の成果は、あるとも言わず、動かさない', async () => {
    add('ev');
    sqlite.raw.exec("UPDATE staff_members SET account_scope = 'accounts'");
    staff = { role: 'admin', accountScope: 'accounts' };
    expect((await list()).status).toBe(404);
    expect(await answer(await retry())).toEqual([404, 'UNSYNCED_NOT_FOUND']);
    expect([credit(), audits.length]).toEqual(['settled', 0]);
  });

  const CLOSE = 'affiliate.settlement.close';
  const APPROVE = ['/conversions', 'conversion.approval.edit'];
  it.each([
    ['締めの権限だけ', [CLOSE], 403], ['成果承認の権限だけ', APPROVE, 403], ['成果承認の片方だけ', [CLOSE, APPROVE[1]!], 403],
    ['見る権限だけ', ['affiliate.report.view'], 403], ['両方', [CLOSE, ...APPROVE], 200],
  ] as const)('スタッフ（%s）', async (_name, permissionKeys, status) => {
    add('ev');
    sqlite.raw.exec("UPDATE staff_members SET role = 'staff'");
    staff = { role: 'staff', permissionKeys: [...permissionKeys] };
    expect((await retry()).status).toBe(status);
    expect(credit()).toBe(status === 200 ? 'reversed' : 'settled');
  });
});

describe('知らせだけが残った成果の送り直し', () => {
  const tables = () => (sqlite.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((row) => row.name);
  const sizes = () => Object.fromEntries(tables().map((name) => [name, JSON.stringify(sqlite.raw.prepare(`SELECT * FROM "${name}"`).all())]));
  const noticeCode = async () => answer(await retry());

  beforeEach(async () => {
    sqlite.raw.exec(`
      INSERT INTO tags (id, name, line_account_id) VALUES ('tag', '紹介', 'acc-1');
      UPDATE affiliate_offers SET tag_id = 'tag';
    `);
    await addNotice('ev');
  });

  it('知らせを1回だけ送り、外してあるタグ・シナリオ・マイル・報酬の記録には触らない', async () => {
    const before = sizes();
    expect((await retry()).status).toBe(200);
    expect(notifyAffiliateApproval).toHaveBeenCalledTimes(1);
    const after = sizes();
    expect(Object.keys(after).filter((name) => after[name] !== before[name]).sort()).toEqual(['conversion_events', 'outbound_send_requests']);
    expect(effects()).toEqual({ grants: 0, debits: 0, notices: 1 });
    expect(audits.at(-1)?.[2]).toMatchObject({ result: 'success', after: { outcome: 'notice_sent' } });
    expect(await noticeCode()).toEqual([404, 'UNSYNCED_NOT_FOUND']);
    expect(notifyAffiliateApproval).toHaveBeenCalledTimes(1);
  });

  it('同時に2人が押しても、送るのは1通', async () => {
    const codes = (await Promise.all([retry(), retry()])).map((response) => response.status).sort();
    expect(codes[0]).toBe(200);
    expect(notifyAffiliateApproval).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['また断られた', () => Promise.reject(Object.assign(new Error('x'), { status: 429 })), 'REWARD_NOTICE_REFUSED'],
    ['届いたか分からない', () => Promise.reject(new TypeError('x')), 'REWARD_NOTICE_UNKNOWN'],
    ['送る相手がいない', () => Promise.resolve('skipped'), 'REWARD_NOTICE_NONE'],
  ])('%s時は、済んだと言わない', async (_name, result, code) => {
    notifyAffiliateApproval.mockImplementation(result);
    expect(await noticeCode()).toEqual([422, code]);
    expect(audits.at(-1)?.[2]).toMatchObject({ result: 'failed' });
  });

  it('届いたか分からない記録の行は、直に呼ばれても送り直さず、やり直しの記録も残さない', async () => {
    await addNotice('unsure', 'unknown');
    expect(await answer(await retry('unsure'))).toEqual([409, 'REWARD_NOTICE_UNKNOWN']);
    expect([notifyAffiliateApproval.mock.calls.length, audits]).toEqual([0, []]);
  });

  it('送る直前に却下されたら送らず、判断が変わったと伝える', async () => {
    const batch = sqlite.db.batch.bind(sqlite.db);
    vi.spyOn(sqlite.db, 'batch').mockImplementationOnce(async (statements) => {
      sqlite.raw.exec("UPDATE conversion_events SET approval_status = 'rejected', approved_at = '2026-09-09T00:00:00.000Z' WHERE id = 'ev'");
      return batch(statements);
    });
    expect(await noticeCode()).toEqual([409, 'VERSION_CONFLICT']);
    expect(effects()).toEqual({ grants: 0, debits: 0, notices: 0 });
  });

  it('別の店からの指定では送らない', async () => {
    expect(await answer(await retry('ev', 'acc-2'))).toEqual([404, 'UNSYNCED_NOT_FOUND']);
    expect(notifyAffiliateApproval).not.toHaveBeenCalled();
  });
});
