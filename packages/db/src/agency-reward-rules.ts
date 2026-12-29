/** 代理店の報酬の計算の決まり。DB は読まず、渡された値だけで決める。 */

export type RewardBase = 'basic' | 'all';
/** 紹介の数がこの数以上の月は、この割合にする。少ない順。 */
export type RewardTier = { from: number; ratePermille: number };
export type RewardTerm = { ratePermille: number; base: RewardBase; months: number | null; tiers: RewardTier[] };
export type RewardPatternTermRow = {
  pattern_id: string; rate_permille: number; base: RewardBase; months: number | null; tiers_json: string; effective_month: string; created_at: string;
};
export type RewardChoiceRow = { agency_id: string; pattern_id: string; effective_month: string; created_at: string };
/** 代理店報酬の中身と、代理店ごとの選択。どちらも足していくだけなので、どの月でも同じ答えになる。 */
export type RewardBook = { terms: readonly RewardPatternTermRow[]; choices: readonly RewardChoiceRow[] };
export type AgencyReward = { patternId: string; term: RewardTerm };

/** 月が締まる日。翌月のこの日の 0 時（日本時間）から、金額は変わらない。 */
export const REWARD_CLOSING_DAY = 5;

export function jstMonthOf(value: string | Date): string {
  const ms = value instanceof Date ? value.getTime()
    : Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value.replace(' ', 'T')}+09:00`);
  if (!Number.isFinite(ms)) throw new Error('AGENCY_REWARD_DATE_INVALID');
  return new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

function monthIndex(month: string): number {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
}

export function addMonths(month: string, count: number): string {
  const index = monthIndex(month) + count;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/** まだ締めていない、いちばん古い月。 */
export function openRewardMonth(now: Date): string {
  const month = jstMonthOf(now);
  const day = Number(new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(8, 10));
  return day >= REWARD_CLOSING_DAY ? month : addMonths(month, -1);
}

export function monthEnd(month: string): string {
  const day = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return `${month}-${String(day).padStart(2, '0')}`;
}

/** 月末締め・翌々月末払い。 */
export const rewardPayDate = (month: string): string => monthEnd(addMonths(month, 2));

/** その月までに効いている、いちばん新しい行。同じ月に2回変えた時は、後の方。 */
export function latestEffective<T extends { effective_month: string; created_at: string }>(rows: readonly T[], month: string): T | null {
  let found: T | null = null;
  for (const row of rows) {
    if (row.effective_month > month) continue;
    if (!found || row.effective_month > found.effective_month
      || (row.effective_month === found.effective_month && row.created_at >= found.created_at)) found = row;
  }
  return found;
}

export function patternTermFor(terms: readonly RewardPatternTermRow[], patternId: string, month: string): RewardTerm | null {
  const row = latestEffective(terms.filter((item) => item.pattern_id === patternId), month);
  return row && { ratePermille: row.rate_permille, base: row.base, months: row.months, tiers: JSON.parse(row.tiers_json) as RewardTier[] };
}

/** その月に、その代理店に効く条件。まだ選んでいない時は null。 */
export function agencyRewardFor(book: RewardBook, agencyId: string, month: string): AgencyReward | null {
  const choice = latestEffective(book.choices.filter((row) => row.agency_id === agencyId), month);
  const term = choice && patternTermFor(book.terms, choice.pattern_id, month);
  return choice && term ? { patternId: choice.pattern_id, term } : null;
}

/** 紹介の数で決まる割合。届いた段のうち、いちばん上。数の記録がまだ無い時は null（計算しない）。 */
export function rewardRateFor(term: RewardTerm, active: number | null | undefined): number | null {
  if (term.tiers.length === 0) return term.ratePermille;
  if (active === null || active === undefined) return null;
  return term.tiers.reduce((rate, tier) => (active >= tier.from ? tier.ratePermille : rate), term.ratePermille);
}

/** 税込の額を税抜きにする。1円未満は切り捨て。 */
export const taxExcluded = (gross: number): number => Math.floor((gross * 10) / 11);

export type RewardAmount = { baseYen: number; rewardYen: number; coveredMonths: number | null };

/** 入金の中で、何か月分かをまとめて払っている部分（税込）。 */
export type PrepaidPart = { yen: number; months: number };

/** 年払いの店が LINE を足した請求。更新月までをまとめて払う分と、その月だけの統括の料金に分ける。 */
export function lineAdditionPrepaid(snapshotJson: string, grossYen: number, paidMonth: string): PrepaidPart | null {
  const snapshot = JSON.parse(snapshotJson) as {
    price?: { headquartersIncrementMonthlyYen?: number }; quotedAt?: string;
    monthlyPeriod?: { start: string; end: string }; annualPeriod?: { end: string } | null;
  };
  if (!snapshot.annualPeriod) return null;
  let headquarters = 0;
  const monthly = snapshot.price?.headquartersIncrementMonthlyYen ?? 0;
  if (monthly > 0 && snapshot.monthlyPeriod && snapshot.quotedAt) {
    const day = (date: string) => Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / 86_400_000;
    const today = Math.floor((Date.parse(snapshot.quotedAt) + 9 * 60 * 60 * 1000) / 86_400_000);
    const end = day(snapshot.monthlyPeriod.end);
    headquarters = Math.floor((monthly * (end - today)) / (end - day(snapshot.monthlyPeriod.start)));
  }
  return { yen: Math.max(0, grossYen - headquarters), months: Math.max(1, monthIndex(snapshot.annualPeriod.end.slice(0, 7)) - monthIndex(paidMonth)) };
}

/** 入金1件の報酬。対象にならない時は null。basicYen は、請求のうち基本料金の額（税込）。 */
export function paymentReward(input: {
  grossYen: number; basicYen: number; prepaid: PrepaidPart | null;
  paidMonth: string; firstPaidMonth: string; term: Omit<RewardTerm, 'tiers'>;
}): RewardAmount | null {
  const { term, prepaid } = input;
  const target = term.base === 'all' ? input.grossYen : Math.min(input.grossYen, input.basicYen);
  if (target <= 0) return null;
  let base = taxExcluded(target);
  let coveredMonths: number | null = null;
  if (term.months !== null) {
    const remaining = term.months - (monthIndex(input.paidMonth) - monthIndex(input.firstPaidMonth));
    if (remaining <= 0) return null;
    if (prepaid && remaining < prepaid.months) {
      const whole = taxExcluded(Math.min(target, prepaid.yen));
      coveredMonths = remaining;
      base += Math.floor((whole * remaining) / prepaid.months) - whole;
    }
  }
  return { baseYen: base, rewardYen: Math.floor((base * term.ratePermille) / 1000), coveredMonths };
}

/** 返金の合計に合わせた、引く額の合計。全額を返した時は、元の報酬とぴったり同じになる。 */
export function refundedShare(amount: number, grossYen: number, refundedTotalYen: number): number {
  return refundedTotalYen >= grossYen ? amount : Math.floor((amount * refundedTotalYen) / grossYen);
}

export type RewardEntry = {
  tenant_id: string; company_name: string; invoice_id: string; kind: 'payment' | 'refund'; month: string; paid_month: string;
  gross_yen: number; base_yen: number; covered_months: number | null; reward_yen: number;
};
export type RewardPayout = { month: string; amount_yen: number; paid_on: string };
export type RewardLine = { companyName: string; paidAmount: number; reward: number; note?: string };
export type RewardMonth = {
  month: string; status: 'counting' | 'fixed' | 'paid'; companies: number; paidAmount: number;
  reward: number; payOn: string; lines: RewardLine[];
};

const yen = (value: number) => `¥${value.toLocaleString('en-US')}`;

/** 明細から月ごとの報酬を作る。引ききれない返金は、次の月に送る。新しい月が先。 */
export function buildRewardMonths(entries: readonly RewardEntry[], payouts: readonly RewardPayout[], now: Date): RewardMonth[] {
  if (entries.length === 0) return [];
  const open = openRewardMonth(now);
  const current = jstMonthOf(now);
  const sorted = [...new Set(entries.map((entry) => entry.month))].sort();
  const last = [sorted.at(-1)!, current].sort().at(-1)!;
  const result: RewardMonth[] = [];
  let carry = 0;
  for (let month = sorted[0]!; month <= last; month = addMonths(month, 1)) {
    const rows = entries.filter((entry) => entry.month === month);
    if (rows.length === 0 && carry === 0) continue;
    const lines: RewardLine[] = rows.map((row) => ({
      companyName: row.company_name,
      paidAmount: row.base_yen,
      reward: row.reward_yen,
      ...(row.kind === 'refund' ? { note: `${Number(row.paid_month.slice(5, 7))}月分の返金 ${yen(-row.base_yen)}` }
        : row.covered_months !== null ? { note: `年払いのうち ${row.covered_months}か月分 ${yen(row.base_yen)}` } : {}),
    }));
    if (carry < 0) lines.push({ companyName: '先月からの繰り越し', paidAmount: 0, reward: carry, note: '返金の引ききれなかった分' });
    const total = rows.reduce((sum, row) => sum + row.reward_yen, carry);
    carry = Math.min(0, total);
    const payout = payouts.find((item) => item.month === month);
    result.push({
      month,
      status: payout ? 'paid' : month < open ? 'fixed' : 'counting',
      companies: new Set(rows.filter((row) => row.kind === 'payment').map((row) => row.tenant_id)).size,
      paidAmount: rows.reduce((sum, row) => sum + row.base_yen, 0),
      reward: Math.max(0, total),
      payOn: payout?.paid_on ?? rewardPayDate(month),
      lines,
    });
  }
  return result.reverse();
}
