import { useEffect, useState } from 'react'
import { lineDeliveryApi } from '@/lib/api/helpers/line-delivery'

/** Uber Direct をつないだ時・解除した時の合図。左のメニューをその場で出し直す。 */
export const LINE_DELIVERY_CHANGED = 'musubo:line-delivery-changed'

/** 「デリバリー受注」を左のメニューに出すか。つないだことのある店には、解除した後も履歴のために残す。 */
export function useLineDeliveryOn(accountId: string | null, restaurant: boolean): boolean {
  const [on, setOn] = useState<string | null>(null)
  useEffect(() => {
    if (!accountId || !restaurant) return
    let active = true
    const load = () => void lineDeliveryApi.connection(accountId).then(({ data }) => { if (active) setOn(data.connected || data.connectedAt ? accountId : null) }).catch(() => undefined)
    load()
    window.addEventListener(LINE_DELIVERY_CHANGED, load)
    return () => { active = false; window.removeEventListener(LINE_DELIVERY_CHANGED, load) }
  }, [accountId, restaurant])
  return restaurant && on !== null && on === accountId
}
