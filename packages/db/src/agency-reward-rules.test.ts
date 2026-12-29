import { describe, expect, it } from 'vitest';
import {
  addMonths, agencyRewardFor, buildRewardMonths, jstMonthOf, lineAdditionPrepaid, openRewardMonth, paymentReward, refundedShare, rewardPayDate, rewardRateFor, taxExcluded,
  type RewardBook, type RewardEntry,
} from './agency-reward-rules.js';

const term = { ratePermille: 200, base: 'basic' as const, months: 12 };
const paid = { grossYen: 35_200, basicYen: 35_200, prepaid: null, paidMonth: '2026-10', firstPaidMonth: '2026-10', term };
const entry = (input: Partial<RewardEntry>): RewardEntry => ({
  tenant_id: 't1', company_name: '見本カフェ', invoice_id: 'in_1', kind: 'payment', month: '2026-10', paid_month: '2026-10',
  gross_yen: 35_200, base_yen: 32_000, covered_months: null, reward_yen: 6_400, ...input,
});

describe('月の区切り', () => {
  it('日本時間で区切り、時差の無い古い記録は日本時間として読む', () => {
    expect(jstMonthOf('2026-10-31T15:00:00Z')).toBe('2026-11');
    expect(jstMonthOf('2026-10-31T23:59:59+09:00')).toBe('2026-10');
    expect(jstMonthOf('2026-10-31T23:59:59')).toBe('2026-10');
  });
  it('翌月5日の0時に締まり、翌々月の末に支払う', () => {
    expect(openRewardMonth(new Date('2026-12-04T23:59:59+09:00'))).toBe('2026-11');
    expect(openRewardMonth(new Date('2026-12-05T00:00:00+09:00'))).toBe('2026-12');
    expect(rewardPayDate('2026-12')).toBe('2027-02-28');
    expect(rewardPayDate('2026-10')).toBe('2026-12-31');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
  });
});

describe('入金1件の報酬', () => {
  it('税抜きにしてから割合を掛け、1円未満は切り捨てる', () => {
    expect(taxExcluded(35_200)).toBe(32_000);
    expect(taxExcluded(100)).toBe(90);
    expect(paymentReward(paid)).toEqual({ baseYen: 32_000, rewardYen: 6_400, coveredMonths: null });
  });
  it('追加の料金は「利用料ぜんぶ」の時だけ入れる', () => {
    expect(paymentReward({ ...paid, basicYen: 0 })).toBeNull();
    // 追加料金の契約に入っている統括の料金は、基本料金として数える。
    expect(paymentReward({ ...paid, basicYen: 5_500 })).toEqual({ baseYen: 5_000, rewardYen: 1_000, coveredMonths: null });
    expect(paymentReward({ ...paid, basicYen: 0, term: { ...term, base: 'all' } })?.rewardYen).toBe(6_400);
  });
  it('期間が終わった後は付かず、期間なしなら続く', () => {
    expect(paymentReward({ ...paid, paidMonth: '2027-09' })?.rewardYen).toBe(6_400);
    expect(paymentReward({ ...paid, paidMonth: '2027-10' })).toBeNull();
    expect(paymentReward({ ...paid, paidMonth: '2030-10', term: { ...term, months: null } })?.rewardYen).toBe(6_400);
  });
  it('年払いは、残りの月数の分だけを対象にする', () => {
    const year = { ...paid, grossYen: 396_000, basicYen: 396_000, prepaid: { yen: 396_000, months: 12 } };
    expect(paymentReward(year)).toEqual({ baseYen: 360_000, rewardYen: 72_000, coveredMonths: null });
    expect(paymentReward({ ...year, term: { ...term, months: 3 } })).toEqual({ baseYen: 90_000, rewardYen: 18_000, coveredMonths: 3 });
    expect(paymentReward({ ...year, paidMonth: '2027-10', term: { ...term, months: 18 } })?.coveredMonths).toBe(6);
  });
  it('年払いの途中で足した LINE は、更新の月までのうち期間の分だけ。統括の料金は月割りしない', () => {
    const snapshot = JSON.stringify({ price: { headquartersIncrementMonthlyYen: 5_500 }, quotedAt: '2026-12-16T03:00:00.000Z',
      monthlyPeriod: { start: '2026-12-01', end: '2027-01-01' }, annualPeriod: { start: '2026-10-01', end: '2027-10-01' } });
    // 統括の料金は 5,500円 × 16日 / 31日 = 2,838円。残りが 10か月分の LINE の料金。
    const prepaid = lineAdditionPrepaid(snapshot, 57_838, '2026-12');
    expect(prepaid).toEqual({ yen: 55_000, months: 10 });
    const added = { ...paid, grossYen: 57_838, basicYen: 57_838, prepaid, paidMonth: '2026-12' };
    expect(paymentReward({ ...added, term: { ...term, months: 3 } })).toEqual({ baseYen: 7_580, rewardYen: 1_516, coveredMonths: 1 });
    expect(paymentReward({ ...added, term: { ...term, months: null } })?.baseYen).toBe(52_580);
    expect(lineAdditionPrepaid(JSON.stringify({ annualPeriod: null }), 5_000, '2026-12')).toBeNull();
  });
  it('何回に分けて返しても、全額を返した時の合計は元の報酬と同じ', () => {
    expect(refundedShare(6_401, 35_201, 10_000)).toBe(1_818);
    expect(refundedShare(6_401, 35_201, 35_201)).toBe(6_401);
  });
});

describe('月ごとの条件', () => {
  const term = (pattern_id: string, effective_month: string, rate_permille: number, created_at: string, tiers_json = '[]') =>
    ({ pattern_id, effective_month, rate_permille, base: 'basic' as const, months: null, tiers_json, created_at });
  const book: RewardBook = {
    terms: [term('p', '2026-10', 200, '1'), term('p', '2027-01', 250, '2'), term('q', '2026-10', 300, '3'), term('q', '2026-10', 350, '4')],
    choices: [
      { agency_id: 'a', pattern_id: 'p', effective_month: '2026-10', created_at: '1' },
      { agency_id: 'a', pattern_id: 'q', effective_month: '2026-12', created_at: '2' },
      { agency_id: 'b', pattern_id: 'p', effective_month: '2026-11', created_at: '3' },
    ],
  };
  it('その月に選んでいた代理店報酬の、その月に効く中身を使う。選ぶ前の月は計算しない', () => {
    const rate = (agency: string, month: string) => agencyRewardFor(book, agency, month)?.term.ratePermille ?? null;
    expect(rate('a', '2026-09')).toBeNull();
    expect(rate('a', '2026-11')).toBe(200);
    expect(rate('a', '2026-12')).toBe(350);
    expect(rate('b', '2026-10')).toBeNull();
    expect(rate('b', '2026-12')).toBe(200);
    expect(rate('b', '2027-01')).toBe(250);
    expect(rate('c', '2027-01')).toBeNull();
  });
  it('紹介の数が届いた段のうち、いちばん上の割合にする。数がまだ無い月は計算しない', () => {
    const tiered = { ratePermille: 200, base: 'basic' as const, months: null, tiers: [{ from: 5, ratePermille: 250 }, { from: 10, ratePermille: 300 }] };
    expect([0, 4, 5, 9, 10, 40].map((active) => rewardRateFor(tiered, active))).toEqual([200, 200, 250, 250, 300, 300]);
    expect(rewardRateFor(tiered, null)).toBeNull();
    expect(rewardRateFor({ ...tiered, tiers: [] }, null)).toBe(200);
  });
});

describe('月ごとのまとめ', () => {
  const now = new Date('2026-12-27T12:00:00+09:00');
  it('集計中・確定・支払い済みを分け、新しい月から並べる', () => {
    const months = buildRewardMonths([entry({}), entry({ month: '2026-11', invoice_id: 'in_2' }), entry({ month: '2026-12', invoice_id: 'in_3' })],
      [{ month: '2026-10', amount_yen: 6_400, paid_on: '2026-12-26' }], now);
    expect(months.map((row) => [row.month, row.status, row.reward, row.payOn])).toEqual([
      ['2026-12', 'counting', 6_400, '2027-02-28'], ['2026-11', 'fixed', 6_400, '2027-01-31'], ['2026-10', 'paid', 6_400, '2026-12-26'],
    ]);
  });
  it('返金を引き、引ききれない分は次の月に送る', () => {
    const months = buildRewardMonths([entry({}), entry({ kind: 'refund', month: '2026-11', gross_yen: -35_200, base_yen: -32_000, reward_yen: -6_400 }),
      entry({ month: '2026-12', invoice_id: 'in_3', base_yen: 40_000, reward_yen: 8_000 })], [], now);
    expect(months.map((row) => [row.month, row.reward])).toEqual([['2026-12', 1_600], ['2026-11', 0], ['2026-10', 6_400]]);
    expect(months[1]!.lines[0]!.note).toBe('10月分の返金 ¥32,000');
    expect(months[0]!.lines.at(-1)).toMatchObject({ companyName: '先月からの繰り越し', reward: -6_400 });
  });
});
