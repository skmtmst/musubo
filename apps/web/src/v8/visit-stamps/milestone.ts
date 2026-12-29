/*
 * 来店スタンプ（紙のカードと同じ決まり・rewardRule='milestone'）の表示の言葉。
 * 数の計算はしない。サーバーが返す progress・rewardGroups・状態を言葉にするだけ（画面で使用個数を引かない）。
 */
import type { VisitStampIssuedCard, VisitStampIssuedCardPage, VisitStampOperationStatus, VisitStampRewardGroup, VisitStampWallet } from '@line-crm/shared'

export const MILESTONE_KEEPS_STAMPS = '特典を使ってもスタンプは減りません'
export const MILESTONE_FULL_TITLE = 'ゴールしました！'
export const MILESTONE_FULL_NOTE = '最後の特典を使うか、次にスタンプが付くと、新しいカードになります'
export const MILESTONE_LEGACY_NOTE = 'このカードは、このまま最後まで使えます。次のカードから新しい決まりになります。'
export const MILESTONE_REVERSE_NOTE = '来店の取り消しだけでは、使った特典は使用済みのままです。戻すときは特典の使用を取り消してください'
export const MILESTONE_RECEIPT_BONUS_NOTE = '受け取りボーナスは、同じ種類のカードで最初の1回だけです'
export const MILESTONE_PENDING = '処理中です。少し待って、もう一度開いてください'
/** お客さまの画面で何分も処理中が続くとき。続ける操作は店の画面だけ。 */
export const MILESTONE_PENDING_LONG = '何分たっても変わらないときは、お店の人に声をかけてください'
/** 失効は1回に1枚。選んだカードの未使用の特典だけが対象。 */
export const MILESTONE_REVOKE_CONFIRM = 'このカードの未使用の特典が使えなくなります。ほかのカードはそのままです'
export const LEGACY_CORRECTION_EXPIRED = '期限が切れているため移せません'
/** 旧ルールの返却分を移す・使うときの添え書き（引き継ぎでは来店1回にも初回にも数えない。サーバーの試験で確かめ済み）。 */
export const LEGACY_CORRECTION_NO_VISIT = '来店回数と初回ボーナスは増えません'

export function isMilestone(wallet: Pick<VisitStampWallet, 'rewardRule'> | null | undefined): boolean {
  return wallet?.rewardRule === 'milestone'
}

/** 「2枚目　3 / 20」。発行の番号やマスの数が無いときは null（推し量って出さない）。 */
export function issuedCardLine(card: { ordinal?: number; progress?: number; slotCount?: number }): string | null {
  if (!Number.isSafeInteger(card.ordinal) || !Number.isSafeInteger(card.progress) || !Number.isSafeInteger(card.slotCount)) return null
  return `${card.ordinal}枚目　${card.progress} / ${card.slotCount}`
}

/** マスごとの特典の見出しと、その下の1行。 */
export function rewardGroupText(group: VisitStampRewardGroup, progress: number): { title: string; note: string } {
  const title = `${group.stamps}個の特典`
  switch (group.status) {
    case 'unreached': return { title, note: `あと${Math.max(group.stamps - progress, 0)}個` }
    case 'available': return { title, note: group.rewards.length > 1 ? '1つ選んで使えます' : '使えます' }
    case 'selected': {
      const picked = group.rewards.find((reward) => reward.id === group.selectedRewardId)
      return { title, note: picked ? `${picked.name}を選んでいます` : '選んでいます' }
    }
    case 'used': return { title, note: '使用済み' }
    case 'expired': return { title, note: '期限切れ' }
  }
}

/** 満杯の案内。満杯でなければ null。 */
export function fullCardText(card: Pick<VisitStampIssuedCard, 'status'> | Pick<VisitStampWallet, 'issuedStatus'>): { title: string; note: string } | null {
  const status = 'status' in card ? card.status : card.issuedStatus
  return status === 'full' ? { title: MILESTONE_FULL_TITLE, note: MILESTONE_FULL_NOTE } : null
}

/** 前のカードのうち、まだ使える特典があるものの数。 */
export function previousUsableCount(cards: readonly VisitStampIssuedCard[] | undefined): number {
  return (cards ?? []).reduce((sum, card) => sum + card.rewardGroups.filter((group) => group.status === 'available' || group.status === 'selected').length, 0)
}

/** 復元で使えなかった余りの理由（⑧）。 */
export function unavailableText(item: NonNullable<VisitStampOperationStatus['unavailable']>[number]): string {
  return item.code === 'source_card_expired'
    ? `元のカードの期限が切れたため、余り${item.quantity}個は履歴にだけ残しました`
    : `元のカードが失効しているため、余り${item.quantity}個は履歴にだけ残しました`
}

/** 処理中（根の操作が終わっていない）。 */
export function operationText(operation: Pick<VisitStampOperationStatus, 'status'>): string | null {
  return operation.status === 'pending' ? MILESTONE_PENDING : null
}

/** 前のカードを最後まで読む（1回20枚）。今のカードは入れない。同じ続きの印が2度返ったら止める。 */
export async function loadAllPreviousCards(readPage: (cursor: string | null) => Promise<VisitStampIssuedCardPage>, currentIssuedCardId?: string): Promise<VisitStampIssuedCard[]> {
  const cards: VisitStampIssuedCard[] = []
  const seen = new Set<string>()
  let cursor: string | null = null
  for (;;) {
    const page = await readPage(cursor)
    cards.push(...page.items.filter((card) => card.issuedCardId !== currentIssuedCardId))
    if (!page.nextCursor || seen.has(page.nextCursor)) return cards
    seen.add(page.nextCursor)
    cursor = page.nextCursor
  }
}

/** 店の画面の「前のカード」の欄。読めなかったとき（null）だけ数を出さない。 */
export function previousCardsText(cards: readonly VisitStampIssuedCard[] | null): string {
  return cards === null ? '数を確認できません' : cards.length === 0 ? 'なし' : `使える特典 ${previousUsableCount(cards)}件`
}

/** 見出し列を持たない1行表示の文言（お客さま画面の表記と共通）。 */
export function previousCardsInlineText(cards: readonly VisitStampIssuedCard[] | null): string {
  return cards === null ? '前のカード：数を確認できません' : cards.length === 0 ? '前のカード：なし' : `前のカードで使える特典 ${previousUsableCount(cards)}件`
}
