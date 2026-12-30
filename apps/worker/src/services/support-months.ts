import { jstCalendar } from '@line-crm/shared';

/** お問い合わせの集計に使う、今月と先月の初め（日本時間）。 */
export function supportMonthStarts(): { monthStart: string; prevMonthStart: string } {
  const now = jstCalendar();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const start = (y: number, m: number) => `${y}-${String(m + 1).padStart(2, '0')}-01T00:00:00.000+09:00`;
  return { monthStart: start(year, month), prevMonthStart: month === 0 ? start(year - 1, 11) : start(year, month - 1) };
}
