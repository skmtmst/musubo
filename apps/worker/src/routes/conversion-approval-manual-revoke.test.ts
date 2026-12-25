/*
 * スタッフが手で取消をしたマイルを、成果の却下→再承認で付け直さないことを、本物の表と本物のルートで確かめる。
 * 偽物は LINE への送信だけ。表の「本線・12番」は、この決まりが無い時の結果。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { applyMileageRulesForEvent, postMileageAdjustment, processPendingMileageEvents, voidMileageLedgerEntry } from '@line-crm/db';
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
app.route('/', conversions);
const call = async (path: string, method: string, body: unknown) => {
  const response = await app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  expect(response.status).toBe(200);
};
const single = (to: Decision, from: Decision | 'pending', id = 'ev') => call(`/api/conversions/events/${id}/approval`, 'PATCH', { status: to, expectedStatus: from });
const bulk = (to: Decision, from: Decision | 'pending') => call('/api/conversions/approvals/bulk', 'POST', { items: [{ id: 'ev', status: to, expectedStatus: from }] });
const drain = () => processPendingMileageEvents(sqlite.db, { now: '2099-01-01T00:00:00.000+09:00' });
const n = (sql: string, ...args: unknown[]) => (sqlite.raw.prepare(sql).get(...args) as { n: number }).n;
const milesOf = (friendId: string) => n(`SELECT COALESCE(SUM(amount), 0) AS n FROM mileage_ledger WHERE status = 'available' AND beneficiary_friend_id = ?`, friendId);
const usableOf = (friendId: string) => n(`SELECT COALESCE(SUM(remaining_amount), 0) AS n FROM mileage_grant_lots WHERE status = 'available' AND beneficiary_key = ?`, `friend:${friendId}`);
const waitingOf = (friendId: string) => n(`SELECT COALESCE(SUM(amount), 0) AS n FROM mileage_ledger WHERE status = 'pending' AND beneficiary_friend_id = ?`, friendId);
const grantId = (where: string) => (sqlite.raw.prepare(`SELECT id FROM mileage_ledger WHERE entry_type = 'grant' AND ${where} ORDER BY created_at LIMIT 1`).get() as { id: string }).id;
const OFFER = (event = 'ev') => `mileage_rule_id IS NULL AND source_event_id = '${event}'`;
const RULE = "mileage_rule_id = 'rule'";
const UPPER = "mileage_rule_id = 'rule-up'";
const revoke = (where: string) => voidMileageLedgerEntry(sqlite.db, { entryId: grantId(where), lineAccountId: 'acc-1', staffId: 'owner-1', staffName: 'オーナー', reason: '誤りのため' });
const adjust = (friendId: string, amount: number, key: string) => postMileageAdjustment(sqlite.db, {
  lineAccountId: 'acc-1', friendId, amount, reason: '手で直す', reasonCategory: 'grant_correction',
  idempotencyKey: key, executedByStaffId: 'owner-1', executedByStaffName: 'オーナー',
} as Parameters<typeof postMileageAdjustment>[1]);
/** 「たまる決めごと」：紹介成果の承認で、紹介者へ100マイル。upper は紹介者を紹介した人へ70マイル。 */
const rules = (status = 'available', upper = false) => {
  const insert = sqlite.raw.prepare(
    `INSERT INTO mileage_rules (id, program_id, name, event_type, source, amount, initial_status, is_active, conditions, created_at, updated_at)
     VALUES (?, 'default', ?, 'affiliate_conversion_approved', 'affiliate_conversion', ?, ?, 1, ?, '2026-01-01', '2026-01-01')`);
  insert.run('rule', '紹介ボーナス', 100, status, null);
  if (upper) insert.run('rule-up', '紹介の紹介ボーナス', 70, 'available', JSON.stringify({ beneficiary: 'referrer' }));
};

beforeEach(() => {
  vi.restoreAllMocks();
  push.mockReset().mockResolvedValue(undefined);
  sqlite = createTestD1();
  sqlite.raw.exec(`
    INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括');
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id) VALUES ('acc-1', 'ch-1', '本店', 'token', 'secret', 1, 'tenant-1');
    INSERT INTO staff_members (id, name, role, api_key, tenant_id, account_scope, permission_keys) VALUES ('owner-1', 'オーナー', 'owner', 'key', 'tenant-1', 'all', '[]');
    INSERT INTO friends (id, line_user_id, display_name, line_account_id, created_at) VALUES
      ('fr-1', 'U-1', '利用者', 'acc-1', '2026-08-02T00:00:00.000Z'), ('fr-2', 'U-2', '紹介者', 'acc-1', '2026-08-02T00:00:00.000Z'), ('fr-3', 'U-3', '紹介者を紹介した人', 'acc-1', '2026-07-01T00:00:00.000Z');
    INSERT INTO affiliates (id, name, code, friend_id, tenant_id, line_account_id, notify_on_conversion) VALUES
      ('aff-1', '田中紹介', 'CODE1', 'fr-2', 'tenant-1', 'acc-1', 1), ('aff-0', '上の紹介', 'CODE0', 'fr-3', 'tenant-1', 'acc-1', 0);
    INSERT INTO conversion_points (id, name, event_type, value, line_account_id) VALUES ('cp-1', '購入', 'purchase', 10000, 'acc-1');
    INSERT INTO affiliate_offers (id, name, reward_amount, reward_miles, line_account_id, created_at) VALUES ('offer', '案件', 300, 50, 'acc-1', '2026-08-01');
    INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at) VALUES
      ('link', 'aff-1', 'ref', 'acc-1', 'offer', '2026-08-01'), ('link-0', 'aff-0', 'ref0', 'acc-1', NULL, '2026-07-01');
    INSERT INTO ref_tracking (id, ref_code, friend_id, created_at) VALUES ('rt-1', 'ref0', 'fr-2', '2026-08-02T00:00:00.000Z');
    INSERT OR IGNORE INTO mileage_programs (id, code, name, created_at, updated_at) VALUES ('default', 'default', 'マイル', '2026-08-01', '2026-08-01');
    INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, created_at) VALUES
      ('ev', 'cp-1', 'fr-1', 'aff-1', 'ref', '2026-09-01T00:00:00.000Z'), ('ev:2', 'cp-1', 'fr-1', 'aff-1', 'ref', '2026-09-02T00:00:00.000Z');
  `);
});

/** 承認して処理し、手で何かした後に、却下→再承認して処理する。 */
async function rejectAndApproveAgain(manual: () => Promise<unknown>, again: typeof single | typeof bulk = single) {
  await single('approved', 'pending');
  await drain();
  await manual();
  await again('rejected', 'approved');
  await again('approved', 'rejected');
  await drain();
}

/*
 * 前後の表（紹介者 fr-2 の使えるマイル。案件50・決めごと100）。
 * 場面                                   本線  12番  今回
 * 案件の分を手で取消をした                250   250   200
 * 決めごとの分を手で取消をした            150   150    50
 * 両方を手で取消をした                    150   150     0
 * 手で取消をしない                        250   250   250
 * 手の調整で一部だけ減らした（-30）        220   220   220（結びつかないので付け直す側）
 * 案件の分を取り消し、手の調整でまた付けた 300   300   250（手で付けた分は残る）
 * 別の成果の案件の分を取消をした          350   350   350（その成果の決めごとの100を含む）
 * 案件の分の期限が切れた                  案件の分を付け直す（3つとも同じ）
 * まとめての承認で両方を取消をした        150   150     0
 * 紹介者を紹介した人の分（70）を取消をした その人 70・紹介者 250 → 今回 その人 0・紹介者 250
 * 確定待ちの決めごとの分を取消をした      確定待ち 100 → 今回 0（使える分 50 は3つとも同じ）
 * 外から届いた同じ形の付与を取消をした    250   250   250
 * 同じ人への2つ目の決めごと（30）を取消をした 280   280   250
 */
type Case = [name: string, manual: () => Promise<unknown>, expected: number, notices?: number];

describe('スタッフが手で取消をしたマイルと、却下→再承認', () => {
  it.each<Case>([
    ['案件の分を手で取消をした', () => revoke(OFFER()), 200],
    ['決めごとの分を手で取消をした', () => revoke(RULE), 50],
    ['両方を手で取消をした', async () => { await revoke(OFFER()); await revoke(RULE); }, 0],
    ['手で取消をしない', async () => undefined, 250],
    ['手の調整で一部だけ減らした（どの付与か記録が無いので付け直す）', () => adjust('fr-2', -30, 'part'), 220],
    ['案件の分を取消をした後に、手の調整でまた付けた', async () => { await revoke(OFFER()); await adjust('fr-2', 50, 'back'); }, 250],
    ['別の成果の案件の分を取消をした（その成果の決めごとの100は付く）', async () => { await single('approved', 'pending', 'ev:2'); await revoke(OFFER('ev:2')); }, 350, 3],
  ])('%s', async (name, manual, expected, notices = 2) => {
    rules();
    await rejectAndApproveAgain(manual);
    expect(milesOf('fr-2')).toBe(expected);
    // 手の調整で減らす山は選ばれ方で変わるので、使える分の山はほかの場面で照らす。
    if (!name.startsWith('手の調整で一部')) expect(usableOf('fr-2')).toBe(expected);
    expect(push).toHaveBeenCalledTimes(notices);
  });

  it('案件の分の期限が切れて使えなくなっただけなら、手の取り消しとはみなさず、再承認で案件の分を付け直す', async () => {
    rules();
    await rejectAndApproveAgain(async () => {
      sqlite.raw.prepare('UPDATE mileage_grant_lots SET expires_at = ? WHERE ledger_entry_id = ?').run('2026-01-01T00:00:00.000+09:00', grantId(OFFER()));
    });
    expect(n(`SELECT COUNT(*) AS n FROM mileage_ledger WHERE entry_type = 'grant' AND ${OFFER()}`)).toBe(2);
    expect(milesOf('fr-2')).toBe(250);
  });

  it('まとめての承認・却下でも、手で取消をした案件の分と決めごとの分を付け直さない', async () => {
    rules();
    await rejectAndApproveAgain(async () => { await revoke(OFFER()); await revoke(RULE); }, bulk);
    expect(milesOf('fr-2')).toBe(0);
  });

  it('紹介者を紹介した人への決めごとの分を取消をしたら、その人の分だけ付け直さず、紹介者の分は今までどおり付く', async () => {
    rules('available', true);
    await rejectAndApproveAgain(() => revoke(UPPER));
    expect([milesOf('fr-3'), milesOf('fr-2')]).toEqual([0, 250]);
  });

  it('紹介者を紹介した人の分を取消をしなければ、再承認でまた付く', async () => {
    rules('available', true);
    await rejectAndApproveAgain(async () => undefined);
    expect([milesOf('fr-3'), milesOf('fr-2')]).toEqual([140, 250]);
  });

  it('確定待ちの決めごとの分を手で取消をしたら、再承認で確定待ちを付け直さない', async () => {
    rules('pending');
    await rejectAndApproveAgain(() => revoke(RULE));
    expect([waitingOf('fr-2'), milesOf('fr-2')]).toEqual([0, 50]);
  });

  it('外から届いた同じ形の出来事の付与を手で取消をしても、musubo の再承認の決めごとの分は付く', async () => {
    rules();
    await single('approved', 'pending');
    await drain();
    // 外の口が、musubo と同じ番号の形で届けた出来事（承認の記録が無いので musubo の承認ではない）。
    await applyMileageRulesForEvent(sqlite.db, { friendId: 'fr-2', eventType: 'affiliate_conversion_approved', source: 'affiliate_conversion', sourceEventId: 'ev:outside', metadata: { conversionEventId: 'ev', decisionVersion: 'outside' } });
    await drain();
    await revoke(`${RULE} AND source_event_id = 'ev:outside'`);
    await single('rejected', 'approved');
    await single('approved', 'rejected');
    await drain();
    expect(milesOf('fr-2')).toBe(250);
  });

  it('同じ人への決めごとが2つある時、手で取消をした決めごとだけ付け直さず、もう1つは付く', async () => {
    rules();
    sqlite.raw.prepare(
      `INSERT INTO mileage_rules (id, program_id, name, event_type, source, amount, initial_status, is_active, conditions, created_at, updated_at)
       VALUES ('rule-b', 'default', '紹介の追加ボーナス', 'affiliate_conversion_approved', 'affiliate_conversion', 30, 'available', 1, NULL, '2026-01-02', '2026-01-02')`).run();
    await rejectAndApproveAgain(() => revoke("mileage_rule_id = 'rule-b'"));
    // 案件50＋決めごと100は2回、追加の30は1回目だけで取消済み。
    expect(milesOf('fr-2')).toBe(250);
    expect(n("SELECT COUNT(*) AS n FROM mileage_ledger WHERE entry_type = 'grant' AND mileage_rule_id = 'rule-b'")).toBe(1);
  });

  it('紹介者を紹介した人が別の人に変わっていたら、その新しい人には今までどおり付く', async () => {
    rules('available', true);
    await rejectAndApproveAgain(async () => {
      await revoke(UPPER);
      sqlite.raw.exec(`
        INSERT INTO friends (id, line_user_id, display_name, line_account_id, created_at) VALUES ('fr-4', 'U-4', '別の紹介者', 'acc-1', '2026-07-01T00:00:00.000Z');
        INSERT INTO affiliates (id, name, code, friend_id, tenant_id, line_account_id, notify_on_conversion) VALUES ('aff-4', '別の紹介', 'CODE4', 'fr-4', 'tenant-1', 'acc-1', 0);
        INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at) VALUES ('link-4', 'aff-4', 'ref4', 'acc-1', NULL, '2026-07-01');
        UPDATE ref_tracking SET ref_code = 'ref4' WHERE id = 'rt-1';`);
    });
    expect([milesOf('fr-3'), milesOf('fr-4')]).toEqual([0, 70]);
  });
});

describe('本人の統合と、手で取消をした決めごとの分', () => {
  const user = (id: string) => sqlite.raw.prepare(`INSERT INTO users (id, display_name) VALUES (?, ?)`).run(id, `本人-${id}`);
  const link = (friendId: string, userId: string | null) => sqlite.raw.prepare(`UPDATE friends SET user_id = ? WHERE id = ?`).run(userId, friendId);
  const ruleGrants = (rule = 'rule') => n(`SELECT COUNT(*) AS n FROM mileage_ledger WHERE entry_type = 'grant' AND mileage_rule_id = ?`, rule);
  const addFriend = (id: string) => sqlite.raw.prepare(
    `INSERT INTO friends (id, line_user_id, display_name, line_account_id, created_at) VALUES (?, ?, ?, 'acc-1', '2026-07-01T00:00:00.000Z')`,
  ).run(id, `U-${id}`, `見本-${id}`);
  /** 紹介者を紹介した人を、別の友だちへ付け替える。 */
  const moveUpper = (friendId: string) => {
    sqlite.raw.prepare(`INSERT INTO affiliates (id, name, code, friend_id, tenant_id, line_account_id, notify_on_conversion) VALUES (?, '別の紹介', ?, ?, 'tenant-1', 'acc-1', 0)`)
      .run(`aff-${friendId}`, `CODE-${friendId}`, friendId);
    sqlite.raw.prepare(`INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at) VALUES (?, ?, ?, 'acc-1', NULL, '2026-07-01')`)
      .run(`link-${friendId}`, `aff-${friendId}`, `ref-${friendId}`);
    sqlite.raw.prepare(`UPDATE ref_tracking SET ref_code = ? WHERE id = 'rt-1'`).run(`ref-${friendId}`);
  };

  it('統合の前に手で取消をした決めごとの分は、統合の後の却下→再承認でも付け直さない', async () => {
    rules();
    user('user-2');
    await rejectAndApproveAgain(async () => {
      await revoke(RULE);
      link('fr-2', 'user-2');
    });
    expect(ruleGrants()).toBe(1);
    expect(milesOf('fr-2')).toBe(50);
  });

  it('統合の後に手で取消をして、統合を解いてから却下→再承認しても、同じ友だちの分は付け直さない', async () => {
    rules();
    user('user-2');
    link('fr-2', 'user-2');
    await rejectAndApproveAgain(async () => {
      await revoke(RULE);
      link('fr-2', null);
    });
    expect(ruleGrants()).toBe(1);
    expect(milesOf('fr-2')).toBe(50);
  });

  it('紹介者を紹介した人が、別の本人に統合された別の人へ変わったら、その人には付く', async () => {
    rules('available', true);
    user('user-4');
    addFriend('fr-4');
    link('fr-4', 'user-4');
    await rejectAndApproveAgain(async () => {
      await revoke(UPPER);
      moveUpper('fr-4');
    });
    expect([milesOf('fr-3'), milesOf('fr-4')]).toEqual([0, 70]);
  });

  it('同じ本人の別の友だちで手で取消をした分も、統合を解いた後は別の人として付く', async () => {
    rules('available', true);
    user('user-3');
    addFriend('fr-4');
    link('fr-3', 'user-3');
    link('fr-4', 'user-3');
    await rejectAndApproveAgain(async () => {
      await revoke(UPPER);
      link('fr-4', null);
      moveUpper('fr-4');
    });
    expect([milesOf('fr-3'), milesOf('fr-4')]).toEqual([0, 70]);
  });

  it('統合の前に手で取消をした友だちと、後で同じ本人に統合した別の友だちへ変わっても、付け直さない', async () => {
    rules('available', true);
    user('user-3');
    addFriend('fr-4');
    await rejectAndApproveAgain(async () => {
      await revoke(UPPER);
      link('fr-3', 'user-3');
      link('fr-4', 'user-3');
      moveUpper('fr-4');
    });
    expect([milesOf('fr-3'), milesOf('fr-4')]).toEqual([0, 0]);
    expect(ruleGrants('rule-up')).toBe(1);
  });

  it('本人に付けて手で取消をした分は、取消をした友だちの統合を解いても、同じ本人の別の友だちへは付け直さない', async () => {
    rules('available', true);
    user('user-3');
    addFriend('fr-4');
    link('fr-3', 'user-3');
    await rejectAndApproveAgain(async () => {
      await revoke(UPPER);
      link('fr-3', null);
      link('fr-4', 'user-3');
      moveUpper('fr-4');
    });
    expect([milesOf('fr-3'), milesOf('fr-4')]).toEqual([0, 0]);
    expect(ruleGrants('rule-up')).toBe(1);
  });

  it('統合されている同じ本人の別の友だちへ変わっただけなら、手で取消をした分は付け直さない', async () => {
    rules('available', true);
    user('user-3');
    addFriend('fr-4');
    link('fr-3', 'user-3');
    link('fr-4', 'user-3');
    await rejectAndApproveAgain(async () => {
      await revoke(UPPER);
      moveUpper('fr-4');
    });
    expect([milesOf('fr-3'), milesOf('fr-4')]).toEqual([0, 0]);
    expect(ruleGrants('rule-up')).toBe(1);
  });
});
