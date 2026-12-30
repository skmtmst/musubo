import { jstCalendar, jstDayStartIso } from './jst-datetime.js';

/** 切れた明細を延ばす日数。 */
export const STATEMENT_EXTENSION_DAYS = 30;

/**
 * 期限を延ばした時の新しい期限。延ばした日から30日後の、日本時間のその日の終わり（23:59:59.999）。
 * 「1/23まで」と書いた日のうちは、夜でも開ける。最初に作る明細の期限には使わない。
 */
export function extendedStatementExpiresAt(now: Date = new Date()): string {
  return new Date(Date.parse(jstDayStartIso(now, STATEMENT_EXTENSION_DAYS + 1)) - 1).toISOString();
}

/**
 * 延ばした期限の日付の文。「1/23」。延ばした日と年が違う時だけ「2027/1/23」と年を付ける。
 * 期限だけから決まるので、LINEの知らせも画面も、後から送り直しても同じ文になる。
 */
export function extendedStatementUntilText(expiresAt: string): string {
  const endMs = Date.parse(expiresAt);
  const end = jstCalendar(new Date(endMs));
  const extendedOn = jstCalendar(new Date(endMs - STATEMENT_EXTENSION_DAYS * 86_400_000));
  const monthDay = `${end.getUTCMonth() + 1}/${end.getUTCDate()}`;
  return end.getUTCFullYear() === extendedOn.getUTCFullYear() ? monthDay : `${end.getUTCFullYear()}/${monthDay}`;
}
