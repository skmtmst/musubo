import type { VisitStampGroupCandidate, VisitStampGroupStat, VisitStampGroupSummary } from '@line-crm/shared';
import { stampProgramCards, stampSeriesId } from './visit-stamp-definition-read.js';
import { StampError } from './visit-stamp-rules.js';

/**
 * 共通カードの、店ごとの月の数。日本時間の月で区切る。given は押したスタンプの個数、used は使った特典の件数。
 * 店のカードや紙から移した分（kind='paper' と移した印）と、取り消しになった分は入れない。
 */
export async function groupCardStats(db: D1Database, cardId: string, accountIds: string[], month: string): Promise<VisitStampGroupStat[]> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new StampError('月を確認してください');
  const [year, index] = month.split('-').map(Number);
  const from = new Date(Date.UTC(year, index - 1, 1, -9)).toISOString(), to = new Date(Date.UTC(year, index, 1, -9)).toISOString();
  const cards = `SELECT id FROM visit_stamp_cards WHERE COALESCE(series_id,id) IN (SELECT value FROM json_each(?))`;
  const series = JSON.stringify((await stampProgramCards(db, cardId)).map(stampSeriesId));
  // 取り消し中の来店がもう一度来店へ戻ると、restore で数を戻す。
  const given = (await db.prepare(`SELECT e.line_account_id AS account_id,SUM(e.delta) AS n FROM visit_stamp_entries e
    WHERE e.card_id IN (${cards}) AND e.kind IN ('visit','manual','restore') AND e.delta>0
    AND julianday(e.occurred_at)>=julianday(?) AND julianday(e.occurred_at)<julianday(?)
    AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=e.id AND r.kind='reverse') GROUP BY e.line_account_id`)
    .bind(series, from, to).all<{ account_id: string; n: number }>()).results;
  const used = (await db.prepare(`SELECT line_account_id AS account_id,COUNT(*) AS n FROM visit_stamp_redemptions
    WHERE card_id IN (${cards}) AND status='used' AND substr(request_id,1,9)<>'transfer:' AND julianday(used_at)>=julianday(?) AND julianday(used_at)<julianday(?) GROUP BY line_account_id`)
    .bind(series, from, to).all<{ account_id: string; n: number }>()).results;
  const pick = (rows: Array<{ account_id: string; n: number }>, id: string) => rows.find(row => row.account_id === id)?.n ?? 0;
  // 共通カードを使わなくなった店も、その月に動きがあれば出す。
  return [...new Set([...accountIds, ...given.map(row => row.account_id), ...used.map(row => row.account_id)])]
    .map(accountId => ({ accountId, given: pick(given, accountId), used: pick(used, accountId) }));
}

/** 統括の一覧。上のランクのカードは先頭のカードに含める。持っている人は、受け取ったお客さまの人数。 */
export async function groupCardSummaries(db: D1Database, tenantId: string, month: string): Promise<VisitStampGroupSummary[]> {
  const roots = (await db.prepare(`SELECT COALESCE(c.series_id,c.id) AS id,c.name,c.active FROM visit_stamp_cards c JOIN visit_stamp_cards first ON first.id=COALESCE(c.series_id,c.id)
    WHERE c.tenant_id=?1 AND c.is_current=1 AND c.group_policy_json IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM visit_stamp_cards p WHERE p.tenant_id=?1 AND p.is_current=1 AND p.group_policy_json IS NOT NULL
      AND json_extract(p.settings_json,'$.completion')='next_card' AND json_extract(p.settings_json,'$.nextCardId')=COALESCE(c.series_id,c.id))
    ORDER BY first.created_at,first.id`).bind(tenantId).all<{ id: string; name: string; active: number }>()).results;
  const list: VisitStampGroupSummary[] = [];
  for (const root of roots) {
    const accountIds = (await db.prepare('SELECT line_account_id AS id FROM visit_stamp_group_stores WHERE card_id=? ORDER BY line_account_id').bind(root.id).all<{ id: string }>()).results.map(row => row.id);
    const people = (await db.prepare('SELECT COUNT(DISTINCT holder_key) AS n FROM visit_stamp_series_members WHERE program_id=? AND friend_id IS NOT NULL').bind(root.id).first<{ n: number }>())!.n;
    const stats = await groupCardStats(db, root.id, accountIds, month);
    list.push({ id: root.id, name: root.name, active: !!root.active, accountIds, people,
      given: stats.reduce((sum, row) => sum + row.given, 0), used: stats.reduce((sum, row) => sum + row.used, 0) });
  }
  return list;
}

/** 統括で店を選ぶ時に出す、店ごとの今のカード。店のカードは、使っている物を1枚だけ見る。 */
export async function groupCandidates(db: D1Database, tenantId: string, visibleIds: string[]): Promise<VisitStampGroupCandidate[]> {
  const list: VisitStampGroupCandidate[] = [];
  // 保管した店も、使っている間は出す。出さないと統括の画面から外せない。
  const kept = (await db.prepare('SELECT s.line_account_id AS id,a.name FROM visit_stamp_group_stores s JOIN line_accounts a ON a.id=s.line_account_id WHERE a.tenant_id=? AND a.archived_at IS NOT NULL').bind(tenantId).all<{ id: string; name: string }>()).results;
  for (const accountId of new Set([...visibleIds, ...kept.map(store => store.id)])) {
    const card = await db.prepare(`SELECT COALESCE(c.series_id,c.id) AS id,c.name,1 AS in_group FROM visit_stamp_group_stores s JOIN visit_stamp_cards c ON COALESCE(c.series_id,c.id)=s.card_id AND c.is_current=1 WHERE s.line_account_id=?1
      UNION ALL SELECT COALESCE(c.series_id,c.id),c.name,0 FROM visit_stamp_card_accounts a JOIN visit_stamp_cards c ON c.id=a.card_id AND c.is_current=1 AND c.active=1 AND c.group_policy_json IS NULL WHERE a.line_account_id=?1
      ORDER BY 3 DESC LIMIT 1`).bind(accountId).first<{ id: string; name: string; in_group: number }>();
    const archived = kept.find(store => store.id === accountId);
    const people = card && !card.in_group ? (await db.prepare(`SELECT COUNT(*) AS n FROM (SELECT friend_id FROM visit_stamp_series_members WHERE series_id=?1 AND friend_id IS NOT NULL
      UNION SELECT w.friend_id FROM visit_stamp_wallets w JOIN visit_stamp_cards c ON c.id=w.card_id WHERE COALESCE(c.series_id,c.id)=?1)`).bind(card.id).first<{ n: number }>())!.n : 0;
    list.push({ accountId, state: card ? card.in_group ? 'group' : 'own' : 'none', cardId: card?.id ?? null, cardName: card?.name ?? null, people, ...(archived ? { archivedName: archived.name } : {}) });
  }
  return list;
}
