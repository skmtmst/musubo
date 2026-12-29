import {
  friendAllowanceForLineCount, lineBasicDiscountForDate, linkedAccountSlots, musuboIndividualQuotePrice, musuboPrice,
  type AppliedMusuboCondition, type MusuboIndividualQuote,
} from '@line-crm/shared';

export interface MusuboChargeUsage {
  friends: number;
  googleBusiness: number;
  instagram: number;
}

export interface MusuboChargeTerms {
  condition: AppliedMusuboCondition;
  quote: MusuboIndividualQuote | null;
  interval: 'month' | 'year';
}

export interface MusuboChargeLine {
  label: string;
  amountYen: number;
  note?: string;
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** LINE基本料金。請求する日の割引で決まる。 */
export function musuboCoreCharge(terms: MusuboChargeTerms, usage: readonly MusuboChargeUsage[], chargeDate: string): {
  lineCount: number; beforeDiscountYen: number; amountYen: number;
} {
  const { quote, condition, interval } = terms;
  if (quote && quote.plannedLineCount > 10) {
    const price = musuboIndividualQuotePrice(quote);
    const amountYen = interval === 'year' ? price.finalAnnualLineChargeYen! : price.finalLineBasicMonthlyYen;
    return { lineCount: quote.plannedLineCount, beforeDiscountYen: amountYen, amountYen };
  }
  const charge = (lineBasicDiscountPercent: number) => {
    const price = musuboPrice({
      lineCount: usage.length, friendCountExcludingBlocked: sum(usage.map((row) => row.friends)), interval,
      schedule: quote?.finalSchedule ?? condition.schedule, lineBasicDiscountPercent,
      individualQuoteContext: Boolean(quote),
    });
    return interval === 'year' ? price.annualLineChargeYen : price.lineBasicMonthlyYen;
  };
  return { lineCount: usage.length, beforeDiscountYen: charge(0),
    amountYen: charge(quote ? 0 : lineBasicDiscountForDate(condition, chargeDate)) };
}

/** 毎月の追加の料金：統括コンソール・友だちの追加・連携の追加。 */
export function musuboOptionsCharge(terms: MusuboChargeTerms, usage: readonly MusuboChargeUsage[]): {
  headquartersYen: number; friendsYen: number; linkedYen: number; amountYen: number;
  friendCount: number; friendAllowance: number; linkedSlots: number;
} {
  const schedule = terms.quote?.finalSchedule ?? terms.condition.schedule;
  const planned = terms.quote?.plannedLineCount ?? 0;
  const friendCount = sum(usage.map((row) => row.friends));
  const friendAllowance = friendAllowanceForLineCount(planned > 10 ? planned : usage.length, schedule);
  const friendsYen = Math.ceil(Math.max(0, friendCount - friendAllowance) / schedule.extraFriendBlockSize)
    * schedule.extraFriendBlockYen;
  const linkedSlots = sum(usage.map((row) => linkedAccountSlots(row)));
  const headquartersYen = usage.length > 1 ? schedule.headquartersYen : 0;
  const linkedYen = linkedSlots * schedule.linkedAccountSlotYen;
  return { headquartersYen, friendsYen, linkedYen, amountYen: headquartersYen + friendsYen + linkedYen,
    friendCount, friendAllowance, linkedSlots };
}

const longDate = (value: string) => {
  const [year, month, day] = value.split('-').map(Number);
  return `${year}年${month}月${day}日`;
};

/** 画面とメールに出す内訳。0円の行は出さない。合計は、実際に請求する額と同じになる。 */
export function musuboChargeLines(input: {
  terms: MusuboChargeTerms;
  core?: ReturnType<typeof musuboCoreCharge>;
  options?: ReturnType<typeof musuboOptionsCharge>;
}): MusuboChargeLine[] {
  const { terms, core, options } = input;
  const lines: MusuboChargeLine[] = [];
  if (core) {
    lines.push({ label: `LINE基本料金（${core.lineCount}個${terms.interval === 'year' ? '・1年分' : ''}）`, amountYen: core.beforeDiscountYen });
  }
  if (options?.headquartersYen) lines.push({ label: '統括コンソール', amountYen: options.headquartersYen });
  if (options?.friendsYen) {
    lines.push({ label: '友だちの追加', amountYen: options.friendsYen,
      note: `${options.friendCount.toLocaleString('ja-JP')}人（${options.friendAllowance.toLocaleString('ja-JP')}人を超えた分）` });
  }
  if (options?.linkedYen) lines.push({ label: '連携の追加', amountYen: options.linkedYen, note: `追加の枠 ${options.linkedSlots}つ` });
  if (core && core.amountYen < core.beforeDiscountYen) {
    lines.push({ label: '割引', amountYen: core.amountYen - core.beforeDiscountYen,
      ...(terms.condition.discountEndsOn ? { note: `${longDate(terms.condition.discountEndsOn)}まで` } : {}) });
  }
  return lines;
}

/** 次の請求日。まだ支払いの記録が届いていない間は、保存した日を1か月（1年）ずつ先へ送る。 */
export function upcomingChargeDate(saved: string, firstChargeDate: string | null, interval: 'month' | 'year', today: string): string {
  const [year, month, day] = saved.slice(0, 10).split('-').map(Number);
  const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const firstDay = Number(firstChargeDate?.slice(8, 10) ?? 0);
  // 31日始まりの契約は、2月は28日でも、3月は31日に戻る。
  const anchor = day === lastDay(year!, month!) ? Math.max(day!, firstDay) : day!;
  let current = saved.slice(0, 10);
  for (let step = 1; current < today && step <= 240; step += 1) {
    const total = year! * 12 + month! - 1 + step * (interval === 'year' ? 12 : 1);
    const y = Math.floor(total / 12); const m = total % 12 + 1;
    current = `${y}-${String(m).padStart(2, '0')}-${String(Math.min(anchor, lastDay(y, m))).padStart(2, '0')}`;
  }
  return current;
}
