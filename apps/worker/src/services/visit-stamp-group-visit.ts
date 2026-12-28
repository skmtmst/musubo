import type { CardRow } from './visit-stamp-definition-read.js';
import { markedVisitPlace, type HolderPlace, type VisitMark } from './visit-stamp-group-holder.js';
import { groupStoreAt } from './visit-stamp-group-read.js';
import { prepareGroupStamp } from './visit-stamp-group-transfer.js';

/**
 * 1件の来店を付けるカードと、そのカードを読む友だちと店。共通カードの店では共通カードだけに付け、前の店のカードには付けない。
 * 一度付いた来店は、店の出入りに関係なく、付けた方のカードだけに反映する（もう一度付けない・取り消しも戻しも同じカード）。
 */
export async function stampCardsForVisit(db: D1Database, cards: CardRow[], accountId: string, friendId: string, marks: VisitMark[], visited: boolean): Promise<{ cards: CardRow[]; place: HolderPlace }> {
  const here = { friendId, accountId };
  if (!cards.some(card => card.group_policy_json) && !marks.some(mark => mark.grouped)) return { cards, place: here };
  const marked = await markedVisitPlace(db, marks, accountId, friendId);
  if (marked) return marked;
  if (!visited) return { cards: [], place: here };
  if (!await groupStoreAt(db, accountId)) return { cards: cards.filter(card => !card.group_policy_json), place: here };
  await prepareGroupStamp(db, accountId, friendId);
  return { cards: cards.filter(card => card.group_policy_json), place: here };
}
