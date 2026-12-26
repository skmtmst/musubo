import type { CardRow } from './visit-stamp-definition-read.js';
import { groupStoreAt } from './visit-stamp-group-read.js';
import { prepareGroupStamp } from './visit-stamp-group-transfer.js';

/**
 * 1件の来店を付けるカード。共通カードの店では共通カードだけに付け、前の店のカードには付けない。
 * 店が加わる前に前のカードへ付けた来店は、共通カードへ二重に付けない。取り消しは、付けた方のカードに反映する。
 */
export async function stampCardsForVisit(db: D1Database, cards: CardRow[], accountId: string, friendId: string, visitKey: string, visited: boolean): Promise<CardRow[]> {
  if (!cards.some(card => card.group_policy_json) || !await groupStoreAt(db, accountId)) return cards;
  if (!visited) return cards;
  await prepareGroupStamp(db, accountId, friendId);
  const before = await db.prepare(`SELECT 1 FROM visit_stamp_entries e JOIN visit_stamp_cards c ON c.id=e.card_id WHERE e.visit_key=? AND e.line_account_id=? AND e.kind='visit' AND c.group_policy_json IS NULL LIMIT 1`)
    .bind(visitKey, accountId).first();
  return cards.filter(card => before ? !card.group_policy_json : card.group_policy_json);
}
