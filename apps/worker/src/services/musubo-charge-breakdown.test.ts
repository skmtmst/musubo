import { DEFAULT_MUSUBO_PRICE_SCHEDULE, type AppliedMusuboCondition } from '@line-crm/shared';
import { describe, expect, it } from 'vitest';
import { musuboChargeLines, musuboCoreCharge, musuboOptionsCharge, upcomingChargeDate } from './musubo-charge-breakdown.js';

const condition: AppliedMusuboCondition = { sourceConditionId: 'x', sourceVersion: 1, internalName: '条件', appliedAt: '2026-11-09',
  trialPeriod: { unit: 'days', value: 30 }, lineBasicDiscountPercent: 10, discountEndsOn: '2027-06-27', schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE };
const line = (friends: number, googleBusiness = 0) => ({ friends, googleBusiness, instagram: 0 });

describe('請求の内訳', () => {
  it('内訳の合計は、割引を引いた後の請求額と同じになる', () => {
    const terms = { condition, quote: null, interval: 'month' as const };
    const usage = [line(18_000, 2), line(200, 1)];
    const core = musuboCoreCharge(terms, usage, '2027-05-28');
    const options = musuboOptionsCharge(terms, usage);
    const lines = musuboChargeLines({ terms, core, options });
    expect(lines).toEqual([
      { label: 'LINE基本料金（2個）', amountYen: 13_800 },
      { label: '統括コンソール', amountYen: 5_500 },
      { label: '友だちの追加', amountYen: 1_100, note: '18,200人（15,000人を超えた分）' },
      { label: '連携の追加', amountYen: 3_300, note: '追加の枠 1つ' },
      { label: '割引', amountYen: -1_380, note: '2027年6月27日まで' },
    ]);
    expect(lines.reduce((sum, item) => sum + item.amountYen, 0)).toBe(core.amountYen + options.amountYen);
    // 割引が終わった後の請求には、割引の行を出さない。
    expect(musuboChargeLines({ terms, core: musuboCoreCharge(terms, usage, '2027-06-28') })).toEqual([{ label: 'LINE基本料金（2個）', amountYen: 13_800 }]);
  });

  it('記録がまだ届いていない間は、次の請求日を先へ送る。月末の契約は31日に戻す', () => {
    expect(upcomingChargeDate('2027-05-28', '2027-01-28', 'month', '2027-05-28')).toBe('2027-05-28');
    expect(upcomingChargeDate('2027-05-28', '2027-01-28', 'month', '2027-05-29')).toBe('2027-06-28');
    expect(upcomingChargeDate('2027-02-28', '2027-01-31', 'month', '2027-03-01')).toBe('2027-03-31');
    expect(upcomingChargeDate('2027-12-31', '2027-12-31', 'month', '2028-02-01')).toBe('2028-02-29');
    expect(upcomingChargeDate('2028-02-29', '2028-02-29', 'year', '2028-03-01')).toBe('2029-02-28');
  });
});
