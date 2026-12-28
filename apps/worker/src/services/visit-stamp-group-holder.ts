import type { CardRow } from './visit-stamp-definition-read.js';
import { latestStampCard, stampProgramCards, stampSeriesId } from './visit-stamp-definition-read.js';

export interface HolderPlace { friendId: string; accountId: string }

/** 共通カードを持つ人の、今もそのカードを使っている店の友だち。押した店や初めに開いた店が抜けた後も、残った店の側から同じ1枚を直せる。 */
export async function holderPlaceInGroup(db: D1Database, card: CardRow, holderKey: string, preferred: string | null): Promise<HolderPlace | null> {
  if (!card.group_policy_json) return null;
  const program = (await stampProgramCards(db, card.id))[0];
  return db.prepare(`SELECT f.id AS friendId,f.line_account_id AS accountId FROM visit_stamp_holder_aliases x JOIN friends f ON x.alias_kind='friend' AND f.id=x.alias_id
    JOIN visit_stamp_card_accounts a ON a.card_id=? AND a.line_account_id=f.line_account_id WHERE x.program_id=? AND x.holder_key=? ORDER BY f.id IS NOT ?,f.id LIMIT 1`)
    .bind(program.id, stampSeriesId(program), holderKey, preferred).first<HolderPlace>();
}

export interface VisitMark { series: string; friend_id: string; grouped: number }
/** この来店が、すでに付いているカード。来店を付けるカードと同じ往復で読む。 */
export const visitMarksStatement = (db: D1Database, visitKey: string, accountId: string) => db.prepare(`SELECT DISTINCT COALESCE(c.series_id,c.id) AS series,e.friend_id,c.group_policy_json IS NOT NULL AS grouped
  FROM visit_stamp_entries e JOIN visit_stamp_cards c ON c.id=e.card_id WHERE e.visit_key=? AND e.line_account_id=? AND e.kind='visit'`).bind(visitKey, accountId);

/** すでに付いた来店の押印から、付いたカードと、そのカードを今読める友だちと店を引く。 */
export async function markedVisitPlace(db: D1Database, marks: VisitMark[], accountId: string, friendId: string): Promise<{ cards: CardRow[]; place: HolderPlace } | null> {
  if (!marks.length) return null;
  const cards: CardRow[] = [];
  let place: HolderPlace = { friendId, accountId };
  for (const mark of marks) {
    const card = await latestStampCard(db, mark.series);
    cards.push(card);
    if (!card.group_policy_json || await db.prepare('SELECT 1 FROM visit_stamp_card_accounts WHERE card_id=? AND line_account_id=?').bind(card.id, accountId).first()) continue;
    const member = await db.prepare('SELECT holder_key FROM visit_stamp_series_members WHERE series_id=? AND friend_id=?').bind(mark.series, mark.friend_id).first<{ holder_key: string }>();
    place = (member && await holderPlaceInGroup(db, card, member.holder_key, mark.friend_id)) ?? place;
  }
  return { cards, place };
}
