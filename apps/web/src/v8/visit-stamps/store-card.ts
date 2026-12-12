import type { VisitStampCard } from '@line-crm/shared'

/**
 * いまの店で管理するカード。お客さまの画面（LIFF）がその店で初めての人に出すカードとそろえる。
 * - その店が「押せる店」に入っているカードだけから選ぶ。無ければ未作成（ほかの店のカードを代わりに出さない。
 *   代わりに出すと、管理画面では有効に見えるのにお客さまの画面は準備中になり、保存すると別の店のカードを書き換える）。
 * - 止めていないカードを先にする（LIFF は止めたカードを出さない）。
 * - 同じ店の止めていないカードから「次のカード」に指定されたカードは、前のカードを使い切るまで LIFF に出ないので後にする。
 * 独立した有効なカードが2枚以上ある時は、受け取った順の先頭（管理と LIFF の並び順はそろえていない）。
 */
export function storeStampCard(cards: readonly VisitStampCard[], accountId: string | null): VisitStampCard | null {
  if (!accountId) return null
  const own = cards.filter(card => card.accountIds.includes(accountId))
  const live = own.filter(card => card.active)
  const waiting = new Set(live.map(card => (card.settings.completion === 'next_card' ? card.settings.nextCardId : null)).filter(Boolean))
  return live.find(card => !waiting.has(card.id)) ?? live[0] ?? own[0] ?? null
}
