import { useEffect, useState } from 'react'
import { lineDeliveryApi, type UberDirectConnection } from '@/lib/api/helpers/line-delivery'

/** Uber Direct をつないだ時・解除した時の合図。左のメニューをその場で出し直す。 */
export const LINE_DELIVERY_CHANGED = 'musubo:line-delivery-changed'

/**
 * つないだことのある店の、Uber Direct とのつながり。解除した後も履歴のために残る。
 * 使えない環境・つないだことのない店・確かめられない時は null（今ある画面をそのまま出す）。
 */
export function useLineDelivery(accountId: string | null, restaurant = true): UberDirectConnection | null {
  const [state, setState] = useState<{ accountId: string; data: UberDirectConnection } | null>(null)
  useEffect(() => {
    if (!accountId || !restaurant) return
    let active = true
    const load = () => void lineDeliveryApi.connection(accountId).then(({ data }) => { if (active) setState(data.connectedAt ? { accountId, data } : null) }).catch(() => undefined)
    load()
    window.addEventListener(LINE_DELIVERY_CHANGED, load)
    return () => { active = false; window.removeEventListener(LINE_DELIVERY_CHANGED, load) }
  }, [accountId, restaurant])
  return restaurant && state?.accountId === accountId ? state.data : null
}
export const useLineDeliveryOn = (accountId: string | null, restaurant = true): boolean => useLineDelivery(accountId, restaurant) !== null
