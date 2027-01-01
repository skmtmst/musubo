import Notice from '@/components/shared/notice'
import { needsPerRecipientDelivery } from '@line-crm/shared'

const LINK = /https?:\/\/(?:\{\{[^{}]+\}\}|[^\s"<>{}\\])+/g

/** 人ごとに変わる値がリンクの中に入っているか。本文・カード・画像のどの吹き出しでも同じに見る。 */
export function hasPersonalLink(content: unknown): boolean {
  if (typeof content === 'string') return (content.match(LINK) ?? []).some(needsPerRecipientDelivery)
  if (!content || typeof content !== 'object') return false
  return Object.values(content).some(hasPersonalLink)
}

/** クリックを数える設定でも数えないリンクがある時だけ、送る前に伝える。 */
export function BroadcastPersonalLinkNotice({ visible, content }: { visible: boolean; content: unknown }) {
  if (!visible || !hasPersonalLink(content)) return null
  return <Notice tone="info" className="mb-3" message="名前などを入れたリンクは、クリック数を数えません。" />
}
