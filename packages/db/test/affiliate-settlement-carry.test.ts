import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { decideConversionApproval, setConversionApproval } from '../src/affiliate-offers.js';
import { getAffiliatePaymentSummaries } from '../src/affiliate-payments.js';
import {
  closeAffiliateAccountSettlement, createAffiliatePayoutBatch, getAffiliatePayoutBatchExport, getClosedAccountSettlement,
  prepareAffiliateStatement, previewAffiliateAccountSettlement, saveAffiliateBankProfile,
} from '../src/affiliate-payouts.js';
import { listAffiliateSettlementRecords } from '../src/affiliate-settlement-records.js';
import { ensureConversionRewardSnapshot, previewAffiliateSettlement } from '../src/affiliate-settlements.js';
import { asD1 } from './d1-test-helper.js';

/* 取り消しを何回かの締めに分けて引き、認め直された分を返す。金額を本物の表で確かめる。 */
const TENANT = '00000000-0000-4000-8000-000000000001';
const SCOPE = { tenantId: TENANT, lineAccountId: 'account-1' };
const month = (value: string) => ({ ...SCOPE, periodFrom: `2026-${value}-01T00:00:00.000Z`, periodTo: `2026-${value}-28T12:00:00.000Z` });
type Period = ReturnType<typeof month>;
const [AUG, SEPT, OCT, NOV, DEC] = ['08', '09', '10', '11', '12'].map(month) as [Period, Period, Period, Period, Period];
let sqlite: Database.Database;
let db: D1Database;

const add = async (id: string, approvedAt: string, amount: number, who = '1', shop = '1') => {
  sqlite.prepare(`INSERT INTO affiliate_offers (id, name, reward_amount, line_account_id, created_at) VALUES (?, ?, ?, ?, '2026-08-01')`).run(`o-${id}`, id, amount, `account-${shop}`);
  sqlite.prepare(`INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at) VALUES (?, ?, ?, ?, ?, '2026-08-01')`).run(`l-${id}`, `affiliate-${who}`, `r-${id}`, `account-${shop}`, `o-${id}`);
  sqlite.prepare(`INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, approved_at, value_snapshot)
    VALUES (?, ?, ?, ?, ?, 'approved', ?, 10000)`).run(id, `point-${shop}`, `friend-${who}`, `affiliate-${who}`, `r-${id}`, `${approvedAt}T00:00:00.000Z`);
  await ensureConversionRewardSnapshot(db, id, `${approvedAt}T00:00:00.000Z`);
};
const reject = (id = 'old') => decideConversionApproval(db, id, 'rejected', 'approved');
const reapprove = (id = 'old', on = db) => decideConversionApproval(on, id, 'approved', 'rejected');
const closeWith = async (period: Period, on = db, key = period.periodFrom) => closeAffiliateAccountSettlement(on, {
  ...period, actorId: 'staff-1', expectedPreviewVersion: (await previewAffiliateAccountSettlement(db, period)).previewVersion,
  idempotencyKey: key, requestFingerprint: key, now: period.periodTo,
});
/** 締めて、振り込む額を返す。締められなければ理由を返す。 */
const close = async (period: Period) => { const done = await closeWith(period); return done.kind === 'created' ? done.totalAmount : done.kind; };
/** 見込みの [払う額, 差し引き, 返す分, 繰り越し]。 */
const forecast = async (period: Period) => {
  const it = await previewAffiliateAccountSettlement(db, period);
  return [it.totalAmount, it.totalDeduction, it.totalReturned, it.carriedDeduction.amount];
};
const counts = () => ['affiliate_settlements', 'affiliate_settlement_lines', 'affiliate_reward_entries']
  .map((table) => (sqlite.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c);
/** 取り消しの行を指す、締めの行の額。 */
const debitLines = (id = 'old') => (sqlite.prepare(`SELECT sl.amount_minor AS amount FROM affiliate_settlement_lines sl
  JOIN affiliate_reward_entries d ON d.id = sl.entry_id AND d.entry_type = 'debit' WHERE d.conversion_event_id = ? ORDER BY sl.created_at`).all(id) as Array<{ amount: number }>).map((row) => row.amount);
/** まとめて書く直前に、1回だけ割り込む。 */
const interrupted = (step: () => Promise<unknown>): D1Database => {
  let done = false;
  return new Proxy(db, { get: (target, name) => name !== 'batch' ? Reflect.get(target, name) : async (statements: D1PreparedStatement[]) => {
    if (!done) { done = true; await step(); }
    return db.batch(statements);
  } });
};
/** 差し引き → 認め直し → 返す → 取り消し → 差し引き、まで進める。 */
const returnedOnceAndDeductedAgain = async () => {
  await add('sept', '2026-09-10', 1000);
  await reject();
  expect(await close(SEPT)).toBe(700);
  await reapprove();
  expect(await close(OCT)).toBe(300);
  await reject();
  await add('nov', '2026-11-10', 1000);
  expect(await close(NOV)).toBe(700);
  expect(debitLines()).toEqual([-300, 300, -300]);
};

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(import.meta.dirname, '..', 'bootstrap.sql'), 'utf8'));
  sqlite.exec(`
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id) VALUES ('account-1', 'c1', '本店', 't', 's', '${TENANT}'), ('account-2', 'c2', '別の店', 't', 's', '${TENANT}');
    INSERT INTO friends (id, line_user_id, display_name, line_account_id) VALUES ('friend-1', 'U1', '田中', 'account-1'), ('friend-2', 'U2', '佐藤', 'account-1'), ('friend-3', 'U3', '鈴木', 'account-2');
    INSERT INTO affiliates (id, name, code, commission_rate, friend_id, tenant_id, line_account_id, hold_days) VALUES
      ('affiliate-1', '田中', 'tanaka', 0, 'friend-1', '${TENANT}', 'account-1', 0), ('affiliate-2', '佐藤', 'sato', 0, 'friend-2', '${TENANT}', 'account-1', 0),
      ('affiliate-3', '鈴木', 'suzuki', 0, 'friend-3', '${TENANT}', 'account-2', 0);
    INSERT INTO conversion_points (id, name, event_type, value, line_account_id) VALUES ('point-1', '購入', 'purchase', 1, 'account-1'), ('point-2', '購入', 'purchase', 1, 'account-2');
    INSERT INTO mileage_programs (id, code, name, created_at, updated_at) VALUES ('default', 'default', 'マイル', '2026-08-01', '2026-08-01');
  `);
  db = asD1(sqlite);
  await add('old', '2026-08-20', 300);
  await add('big', '2026-08-21', 5000, '2');
  expect(await close(AUG)).toBe(5300);
});

describe('1つの取り消しを、何回かの締めに分けて引く', () => {
  it('5,000円を 2,000・2,000・1,000 に分けて引き、合計が5,000円で止まる', async () => {
    await reject('big');
    for (const [period, day, expected] of [[SEPT, '2026-09-10', [0, 2000, 0, 3000]], [OCT, '2026-10-10', [0, 2000, 0, 1000]], [NOV, '2026-11-10', [1000, 1000, 0, 0]]] as const) {
      await add(`new-${day}`, day, 2000, '2');
      expect(await forecast(period)).toEqual(expected);
      expect(await close(period)).toBe(expected[0]);
    }
    await add('last', '2026-12-10', 2000, '2');
    expect(await forecast(DEC)).toEqual([2000, 0, 0, 0]);
    expect(debitLines('big')).toEqual([-2000, -2000, -1000]);
  });

  it('見た後に別の締めが残りを使ったら、後の締めは1行も書かない', async () => {
    await reject('big');
    await add('s', '2026-09-10', 2000, '2');
    await close(SEPT);
    await add('o', '2026-10-10', 4000, '2');
    let after: number[] = [];
    const late = await closeWith(OCT, interrupted(async () => { expect((await closeWith(OCT, db, 'first')).kind).toBe('created'); after = counts(); }), 'second');
    expect(late).toEqual({ kind: 'changed' });
    expect(counts()).toEqual(after);
    expect(debitLines('big')).toEqual([-2000, -3000]);
  });
});

describe('差し引いた後に認め直された分を返す', () => {
  it.each([
    ['引いた後に認め直す', [reapprove], [1300, 0, 300, 0]],
    ['認め直した後、返す前にまた取り消す', [reapprove, reject], [1000, 0, 0, 0]],
    ['認め直しと取り消しを繰り返して、認めた所で終わる', [reapprove, reject, reapprove], [1300, 0, 300, 0]],
  ])('%s', async (_name, steps, expected) => {
    await add('sept', '2026-09-10', 1000);
    await reject();
    await close(SEPT);
    for (const step of steps) expect((await step()).outcome).toBe('updated');
    await add('oct', '2026-10-10', 1000);
    expect(await forecast(OCT)).toEqual(expected);
    expect(await close(OCT)).toBe(expected[0]);
    await add('nov', '2026-11-10', 1000);
    expect(await forecast(NOV)).toEqual([1000, 0, 0, 0]);
  });

  it('まだ引いていない取り消しは、認め直しても返さない', async () => {
    await reject();
    await reapprove();
    await add('sept', '2026-09-10', 1000);
    expect(await forecast(SEPT)).toEqual([1000, 0, 0, 0]);
  });

  it('一部だけ引いた後に認め直すと、引いた額だけを返す', async () => {
    await add('sept', '2026-09-10', 100);
    await reject();
    expect(await close(SEPT)).toBe(0);
    await reapprove();
    expect(await forecast(OCT)).toEqual([100, 0, 100, 0]);
  });

  it('返す分は、同じ人の別の取り消しに先に充てる', async () => {
    await add('sept', '2026-09-10', 1000);
    await reject();
    await close(SEPT);
    await reapprove();
    await reject('sept');
    expect(await forecast(OCT)).toEqual([0, 300, 300, 700]);
    expect(await close(OCT)).toBe(0);
    expect([debitLines('old'), debitLines('sept')]).toEqual([[-300, 300], [-300]]);
  });

  it('返した後にまた取り消すと、もう一度引く。次の認め直しは、額を添えて断る', async () => {
    await returnedOnceAndDeductedAgain();
    const before = counts();
    expect(await reapprove()).toEqual({ outcome: 'return_limit', currentStatus: 'rejected', amount: 300 });
    expect(await setConversionApproval(db, 'old', 'approved')).toBe('return_limit');
    expect([(sqlite.prepare(`SELECT approval_status AS s FROM conversion_events WHERE id = 'old'`).get() as { s: string }).s, counts()]).toEqual(['rejected', before]);
    expect((await reject()).outcome).toBe('already_set');
    await add('dec', '2026-12-10', 1000);
    expect(await forecast(DEC)).toEqual([1000, 0, 0, 0]);
  });

  it('返した後の取り消しをまだ引いていなければ、認め直せる', async () => {
    await add('sept', '2026-09-10', 1000);
    await reject();
    await close(SEPT);
    await reapprove();
    await close(OCT);
    await reject();
    expect((await reapprove()).outcome).toBe('updated');
    await add('nov', '2026-11-10', 1000);
    expect(await forecast(NOV)).toEqual([1000, 0, 0, 0]);
  });

  it('認め直しを書く直前に締めが2回目を引いたら、認め直しを断る', async () => {
    await add('sept', '2026-09-10', 1000);
    await reject();
    await close(SEPT);
    await reapprove();
    await close(OCT);
    await reject();
    await add('nov', '2026-11-10', 1000);
    const result = await reapprove('old', interrupted(async () => { expect(await close(NOV)).toBe(700); }));
    expect(result).toEqual({ outcome: 'return_limit', currentStatus: 'rejected', amount: 300 });
  });

  it.each([['認め直し', reapprove, async () => { await reject(); await close(SEPT); }], ['取り消し', reject, async () => { await reject(); await close(SEPT); await reapprove(); }]] as const)('締めを書く直前に%sが入ったら、何も書かずに見せ直す', async (_name, step, prepare) => {
    await add('sept', '2026-09-10', 1000);
    await prepare();
    await add('oct', '2026-10-10', 1000);
    const before = counts();
    expect(await closeWith(OCT, interrupted(async () => { expect((await step()).outcome).toBe('updated'); }))).toEqual({ kind: 'changed' });
    expect(counts()).toEqual(before);
  });

  it('2回目の返しが要る食い違いが残っていれば、額を黙って落とさずに締めを止める', async () => {
    await returnedOnceAndDeductedAgain();
    sqlite.exec(`UPDATE conversion_events SET approval_status = 'approved' WHERE id = 'old'; UPDATE affiliate_reward_entries SET status = 'settled' WHERE conversion_event_id = 'old' AND entry_type = 'credit'`);
    const before = counts();
    expect(await closeWith(DEC)).toEqual({ kind: 'debit_left', affiliateCount: 1, amount: 300 });
    expect(counts()).toEqual(before);
  });
});

describe('返す分だけの締めと、明細・振込データ・記録', () => {
  beforeEach(async () => {
    await add('sept', '2026-09-10', 1000);
    await reject();
    await close(SEPT);
    await reapprove();
  });
  const closeReturn = async () => {
    const done = await closeWith(OCT);
    if (done.kind !== 'created') throw new Error(done.kind);
    return done;
  };

  it('成果が1件も無くても締められ、どの画面の額と件数も同じになる', async () => {
    const seen = await previewAffiliateAccountSettlement(db, OCT);
    expect(seen.affiliates).toEqual([{ affiliateId: 'affiliate-1', affiliateName: '田中', code: 'tanaka', bankProfileRegistered: false, amount: 300, grossAmount: 0, deduction: 0, returned: 300, conversionCount: 0, transferRequired: true }]);
    const done = await closeReturn();
    expect(done).toMatchObject({ totalAmount: 300, conversionCount: 0 });
    expect(await closeWith(OCT)).toMatchObject({ kind: 'duplicate', totalAmount: 300, conversionCount: 0 });
    expect(await getClosedAccountSettlement(db, OCT)).toMatchObject({ totalAmount: 300, conversionCount: 0, affiliates: [{ amount: 300, conversionCount: 0 }] });
    const { items } = await listAffiliateSettlementRecords(db, { ...SCOPE, affiliateId: 'affiliate-1' });
    expect(items.map((item) => [item.amount, item.conversionCount])).toEqual([[300, 0], [700, 1], [300, 1]]);
    await saveAffiliateBankProfile(db, {
      ...SCOPE, affiliateId: 'affiliate-1', bankCode: '0001', bankName: '銀行', branchCode: '001', branchName: '本店', accountType: 'ordinary',
      encryptedAccountNumber: 'x', accountLast4: '4567', accountHolderName: 'ﾀﾅｶ', accountFingerprint: 'f', expectedVersion: 0, idempotencyKey: 'b', requestFingerprint: 'b',
    });
    const batch = await createAffiliatePayoutBatch(db, { ...SCOPE, settlementId: done.settlementId, expectedVersion: 1, bankFormat: 'zengin_csv', actorId: 's', idempotencyKey: 'p', requestFingerprint: 'p' });
    if (batch.kind !== 'created') throw new Error(batch.kind);
    const file = await getAffiliatePayoutBatchExport(db, { ...SCOPE, batchId: batch.batch.id });
    expect(file!.lines.reduce((sum, line) => sum + line.amount, 0)).toBe(300);
  });

  it('明細に、返す額と、差し引いた月を分けて出す。台帳の行が消えても成果に数えない', async () => {
    await add('oct', '2026-10-10', 1000);
    const { settlementId } = await closeReturn();
    const statement = () => prepareAffiliateStatement(db, { ...SCOPE, settlementId, affiliateId: 'affiliate-1' });
    const amounts = { totalAmount: 1300, grossAmount: 1000, deductionAmount: 0, returnedAmount: 300 };
    expect(await statement()).toMatchObject({ ...amounts, returnedFrom: ['2026-09'] });
    sqlite.exec(`PRAGMA foreign_keys = ON; DELETE FROM affiliate_reward_entries WHERE conversion_event_id = 'old'`);
    expect(await statement()).toMatchObject({ ...amounts, returnedFrom: [] });
    expect(await getClosedAccountSettlement(db, OCT)).toMatchObject({ conversionCount: 1 });
  });

  it('ほかの人と別の店の締めには入らない', async () => {
    await add('other', '2026-10-10', 500, '2');
    await add('shop2', '2026-10-10', 500, '3', '2');
    expect((await previewAffiliateAccountSettlement(db, OCT)).affiliates.map((row) => [row.affiliateId, row.amount, row.returned]).sort()).toEqual([['affiliate-1', 300, 300], ['affiliate-2', 500, 0]]);
    expect((await previewAffiliateAccountSettlement(db, { ...OCT, lineAccountId: 'account-2' })).affiliates.map((row) => [row.affiliateId, row.returned])).toEqual([['affiliate-3', 0]]);
  });

  it('確定済みの報酬の合計に、再承認の額が戻る', async () => {
    const settled = async () => (await getAffiliatePaymentSummaries(db, SCOPE.lineAccountId, SCOPE.tenantId, OCT.periodTo)).find((row) => row.affiliateId === 'affiliate-1');
    expect(await settled()).toMatchObject({ settledReward: 1300 });
    await reject();
    expect(await settled()).toMatchObject({ settledReward: 1000 });
  });
});

describe('差し引きなどで0円になった人', () => {
  const bank = (who: string) => saveAffiliateBankProfile(db, {
    ...SCOPE, affiliateId: `affiliate-${who}`, bankCode: '0001', bankName: '銀行', branchCode: '001', branchName: '本店', accountType: 'ordinary',
    encryptedAccountNumber: 'x', accountLast4: '4567', accountHolderName: 'ﾀﾅｶ', accountFingerprint: 'f', expectedVersion: 0, idempotencyKey: `b${who}`, requestFingerprint: 'b',
  });
  const payout = async (period: Period) => {
    const ledger = (await getClosedAccountSettlement(db, period))!;
    return { ledger, made: await createAffiliatePayoutBatch(db, { ...SCOPE, settlementId: ledger.settlementId, expectedVersion: 1, bankFormat: 'zengin_csv', actorId: 's', idempotencyKey: `p${period.periodFrom}`, requestFingerprint: 'p' }) };
  };
  const batches = () => (sqlite.prepare('SELECT COUNT(*) AS c FROM affiliate_payout_batches').get() as { c: number }).c;
  /** 田中さん：300円を返し、別の500円の取り消しから300円を引いて、0円（残り200円）。 */
  const offset = async () => {
    await add('sept', '2026-09-10', 500);
    await reject();
    expect(await close(SEPT)).toBe(200);
    await reapprove();
    await reject('sept');
  };

  it('振込先が無くても、ほかの人の振込データを作れる。振込の行と人数に入れない', async () => {
    await offset();
    await add('other', '2026-10-10', 1000, '2');
    await add('other-2', '2026-10-11', 400, '2');
    const seen = await previewAffiliateAccountSettlement(db, OCT);
    expect(seen.affiliates.map((row) => [row.affiliateId, row.amount, row.transferRequired])).toEqual([['affiliate-2', 1400, true], ['affiliate-1', 0, false]]);
    expect(await close(OCT)).toBe(1400);
    expect((await payout(OCT)).made).toEqual({ kind: 'bank_missing', missingAffiliateIds: ['affiliate-2'] });
    await bank('2');
    const { ledger, made } = await payout(OCT);
    expect(ledger.affiliates.map((row) => [row.affiliateId, row.amount, row.transferRequired]).sort()).toEqual([['affiliate-1', 0, false], ['affiliate-2', 1400, true]]);
    if (made.kind !== 'created') throw new Error(made.kind);
    expect(made.batch).toMatchObject({ lineCount: 1, totalAmount: 1400 });
    expect((await getAffiliatePayoutBatchExport(db, { ...SCOPE, batchId: made.batch.id }))!.lines.map((line) => [line.affiliateId, line.amount])).toEqual([['affiliate-2', 1400]]);
  });

  it('0円の人の行が入ったままのバッチでも、CSVには出さない', async () => {
    await offset();
    await add('other', '2026-10-10', 1000, '2');
    await close(OCT);
    await bank('2');
    const { made } = await payout(OCT);
    if (made.kind !== 'created') throw new Error(made.kind);
    const put = sqlite.prepare(`INSERT INTO affiliate_payout_batch_lines (id, batch_id, settlement_line_id, affiliate_id, amount_minor, bank_code, bank_name, branch_code, branch_name, account_type, account_number_encrypted, account_last4, account_holder_name)
      SELECT 'old-' || id, ?, id, affiliate_id, amount_minor, '0001', '銀行', '001', '本店', 'ordinary', 'x', '1111', 'ﾀﾅｶ' FROM affiliate_settlement_lines WHERE affiliate_id = 'affiliate-1' AND settlement_id = ?`);
    expect(put.run(made.batch.id, made.batch.settlementId).changes).toBe(2);
    expect((await getAffiliatePayoutBatchExport(db, { ...SCOPE, batchId: made.batch.id }))!.lines.map((line) => [line.affiliateId, line.amount])).toEqual([['affiliate-2', 1000]]);
  });

  it('全員が0円なら、口座があっても振込データを作らない', async () => {
    await offset();
    await bank('1');
    expect(await close(OCT)).toBe(0);
    expect((await payout(OCT)).made).toEqual({ kind: 'nothing_to_transfer' });
    expect(batches()).toBe(0);
  });

  it('締めの行・明細・確定の記録に、相殺した中身を残す', async () => {
    await offset();
    expect(await close(OCT)).toBe(0);
    const { ledger } = await payout(OCT);
    expect([debitLines('old'), debitLines('sept')]).toEqual([[-300, 300], [-300]]);
    expect(await prepareAffiliateStatement(db, { ...SCOPE, settlementId: ledger.settlementId, affiliateId: 'affiliate-1' }))
      .toMatchObject({ totalAmount: 0, grossAmount: 0, deductionAmount: 300, returnedAmount: 300, returnedFrom: ['2026-09'] });
    expect((await listAffiliateSettlementRecords(db, { ...SCOPE, affiliateId: 'affiliate-1' })).items[0])
      .toMatchObject({ amount: 0, transferRequired: false, deduction: 300, returned: 300, statementIssuable: true });
  });

  it('続けて締めても、同じ分を二度引かず、二度返さない。払っていない分にも残らない', async () => {
    await offset();
    expect(await close(OCT)).toBe(0);
    const unpaid = async (period: Period) => (await getAffiliatePaymentSummaries(db, SCOPE.lineAccountId, TENANT, period.periodTo)).find((row) => row.affiliateId === 'affiliate-1');
    expect(await unpaid(OCT)).toMatchObject({ unsettledConversions: 0, unsettledReward: 0 });
    expect((await previewAffiliateAccountSettlement(db, NOV)).affiliates).toEqual([]);
    await add('nov', '2026-11-10', 200);
    expect(await forecast(NOV)).toEqual([0, 200, 0, 0]);
    expect(await close(NOV)).toBe(0);
    expect(await unpaid(NOV)).toMatchObject({ unsettledConversions: 0, unsettledReward: 0 });
    expect([debitLines('old'), debitLines('sept')]).toEqual([[-300, 300], [-300, -200]]);
    await add('dec', '2026-12-10', 1000);
    expect(await forecast(DEC)).toEqual([1000, 0, 0, 0]);
    expect(await close(DEC)).toBe(1000);
  });

  it('1件ずつの確定も、同じ判定で振込の有無を返す', async () => {
    const single = () => previewAffiliateSettlement(db, { ...SCOPE, affiliateId: 'affiliate-1', now: SEPT.periodTo });
    expect(await single()).toMatchObject({ amount: 0, transferRequired: false });
    await add('sept', '2026-09-10', 500);
    expect(await single()).toMatchObject({ amount: 500, transferRequired: true });
  });
});

describe('842 の索引', () => {
  const line = (id: string, settlement: string, amount: number) => sqlite.prepare(`INSERT INTO affiliate_settlement_lines (id, settlement_id, affiliate_id, entry_id, amount_minor)
    SELECT ?, s.id, 'affiliate-1', e.id, ? FROM affiliate_settlements s, affiliate_reward_entries e WHERE s.idempotency_key = ? AND e.conversion_event_id = 'old' AND e.entry_type = 'credit'`).run(id, amount, settlement);
  it('0円以上は全部の締めで1回、差し引きは同じ締めの中で1回', async () => {
    await add('sept', '2026-09-10', 1000);
    await close(SEPT);
    expect(() => line('a', SEPT.periodFrom, 300)).toThrow(/UNIQUE/);
    expect(() => line('b', SEPT.periodFrom, 0)).toThrow(/UNIQUE/);
    line('c', SEPT.periodFrom, -100);
    line('d', AUG.periodFrom, -100);
    expect(() => line('e', SEPT.periodFrom, -50)).toThrow(/UNIQUE/);
  });
});
