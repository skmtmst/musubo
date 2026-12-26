import type { VisitStampGroupStat } from '@line-crm/shared';
import { stampProgramCards, stampSeriesId } from './visit-stamp-definition-read.js';
import { StampError } from './visit-stamp-rules.js';

/**
 * 共通カードの、店ごとの月の数。日本時間の月で区切る。given は押したスタンプの個数、used は使った特典の件数。
 * 店のカードや紙から移した分（kind='paper' と移した印）と、取り消した分は入れない。
 */
export async function groupCardStats(db: D1Database, cardId: string, accountIds: string[], month: string): Promise<VisitStampGroupStat[]> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new StampError('月を確認してください');
  const [year, index] = month.split('-').map(Number);
  const from = new Date(Date.UTC(year, index - 1, 1, -9)).toISOString(), to = new Date(Date.UTC(year, index, 1, -9)).toISOString();
  const cards = `SELECT id FROM visit_stamp_cards WHERE COALESCE(series_id,id) IN (SELECT value FROM json_each(?))`;
  const series = JSON.stringify((await stampProgramCards(db, cardId)).map(stampSeriesId));
  // 取り消した来店がもう一度来店へ戻ると、restore で数を戻す。
  const given = (await db.prepare(`SELECT e.line_account_id AS account_id,SUM(e.delta) AS n FROM visit_stamp_entries e
    WHERE e.card_id IN (${cards}) AND e.kind IN ('visit','manual','restore') AND e.delta>0
    AND julianday(e.occurred_at)>=julianday(?) AND julianday(e.occurred_at)<julianday(?)
    AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=e.id AND r.kind='reverse') GROUP BY e.line_account_id`)
    .bind(series, from, to).all<{ account_id: string; n: number }>()).results;
  const used = (await db.prepare(`SELECT line_account_id AS account_id,COUNT(*) AS n FROM visit_stamp_redemptions
    WHERE card_id IN (${cards}) AND status='used' AND substr(request_id,1,9)<>'transfer:' AND julianday(used_at)>=julianday(?) AND julianday(used_at)<julianday(?) GROUP BY line_account_id`)
    .bind(series, from, to).all<{ account_id: string; n: number }>()).results;
  const pick = (rows: Array<{ account_id: string; n: number }>, id: string) => rows.find(row => row.account_id === id)?.n ?? 0;
  // 外した店も、その月に動きがあれば出す。
  return [...new Set([...accountIds, ...given.map(row => row.account_id), ...used.map(row => row.account_id)])]
    .map(accountId => ({ accountId, given: pick(given, accountId), used: pick(used, accountId) }));
}
