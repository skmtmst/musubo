import type { VisitStampIssuedCard, VisitStampLeftoverCard, VisitStampSettings } from '@line-crm/shared';
import { latestStampCard, stampSeriesId, type CardRow } from './visit-stamp-definition-read.js';
import { groupStoreAt, type GroupStoreRow } from './visit-stamp-group-read.js';
import { stampIssueHistory } from './visit-stamp-history.js';
import { peekStampIssueContext, readIssueWallet } from './visit-stamp-issues.js';
import { StampError } from './visit-stamp-rules.js';

const hasUsable = (groups: VisitStampIssuedCard['rewardGroups']) => groups.some(group => group.status === 'available' || group.status === 'selected');

/** 前の店のカードに、まだ使える特典が残っているか。残っている間だけ、お客さまの画面に前のカードも出す。 */
export async function hasLeftoverRewards(db: D1Database, cardId: string, friendId: string, accountId: string): Promise<boolean> {
  const ctx = await peekStampIssueContext(db, cardId, friendId, accountId);
  if (!ctx?.issue) return false;
  const wallet = await readIssueWallet(db, ctx, true);
  return [wallet.rewardGroups ?? [], ...(wallet.previousCards ?? []).map(card => card.rewardGroups)].some(hasUsable);
}

/** これから共通カードへ数を移す人か。移すと今の1枚は閉じ、その特典は前のカードでは使えなくなる。 */
async function awaitsTransfer(db: D1Database, store: GroupStoreRow, programId: string, friendId: string): Promise<boolean> {
  if (store.transfer_mode !== 'move' || store.previous_card_id !== programId || !(await latestStampCard(db, store.card_id)).active) return false;
  return !await db.prepare('SELECT 1 FROM visit_stamp_transfers WHERE from_card_id=? AND from_friend_id=? AND occasion=? AND applied_at IS NOT NULL')
    .bind(store.previous_card_id, friendId, store.joined_at).first();
}

/** 共通カードを使う店で、この友だちの前の店のカードに残った使える特典。読むだけで、数を移したり本人を結び付けたりしない。 */
export async function leftoverStampCards(db: D1Database, tenantId: string, friendId: string, accountId: string): Promise<VisitStampLeftoverCard[]> {
  if (!await db.prepare('SELECT 1 FROM friends f JOIN line_accounts a ON a.id=f.line_account_id WHERE f.id=? AND a.id=? AND a.tenant_id=?').bind(friendId, accountId, tenantId).first())
    throw new StampError('お客さまの店舗を確認してください', 403);
  const store = await groupStoreAt(db, accountId);
  if (!store) return [];
  const rows = (await db.prepare(`SELECT c.* FROM visit_stamp_card_accounts a JOIN visit_stamp_cards c ON c.id=a.card_id
    WHERE a.line_account_id=? AND c.tenant_id=? AND c.is_current=1 AND c.active=1 AND c.group_policy_json IS NULL ORDER BY c.rowid`).bind(accountId, tenantId).all<CardRow>()).results;
  const found: VisitStampLeftoverCard[] = [];
  for (const row of rows) {
    const ctx = await peekStampIssueContext(db, row.id, friendId, accountId);
    // 種類のあるカードは、今の種類から1回だけ読む。前の種類に残った分も同じ並びに入っている。
    if (!ctx?.issue || ctx.member.series_id !== stampSeriesId(row)) continue;
    const moving = await awaitsTransfer(db, store, ctx.member.program_id, friendId) ? ctx.issue.id : null;
    let cursor: string | undefined;
    do {
      const page = await stampIssueHistory(db, row.id, friendId, accountId, cursor);
      for (const issued of page.items) {
        if (issued.issuedCardId === moving || !hasUsable(issued.rewardGroups)) continue;
        const card = await latestStampCard(db, issued.cardId, tenantId);
        if (card.active) found.push({ name: card.name, tier: (JSON.parse(card.settings_json) as VisitStampSettings).tier ?? null, issued });
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }
  return found;
}
