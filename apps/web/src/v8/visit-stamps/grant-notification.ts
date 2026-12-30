import { notifyToast } from '@/components/shared/toast'
import { formatNumber as polishFormatNumber } from '@/lib/format'
import { grantPlacementNote } from './display'

/** 押印の内訳と全文表示の条件を、PCと店舗端末でそろえる。 */
export function notifyStampGrant(count: number, placements: Parameters<typeof grantPlacementNote>[0]) {
  notifyToast(`${polishFormatNumber(count)} 個 押しました。${grantPlacementNote(placements)}`, { fullMessage: placements?.some(placement => !placement.current) })
}
