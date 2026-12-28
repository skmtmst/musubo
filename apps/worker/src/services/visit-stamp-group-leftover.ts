import { peekStampIssueContext, readIssueWallet } from './visit-stamp-issues.js';

/** 前の店のカードに、まだ使える特典が残っているか。残っている間だけ、お客さまの画面に前のカードも出す。 */
export async function hasLeftoverRewards(db: D1Database, cardId: string, friendId: string, accountId: string): Promise<boolean> {
  const ctx = await peekStampIssueContext(db, cardId, friendId, accountId);
  if (!ctx?.issue) return false;
  const wallet = await readIssueWallet(db, ctx, true);
  return [wallet.rewardGroups ?? [], ...(wallet.previousCards ?? []).map(card => card.rewardGroups)].some(groups => groups.some(group => group.status === 'available' || group.status === 'selected'));
}
