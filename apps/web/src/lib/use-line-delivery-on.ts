import { useCallback, useEffect, useState } from 'react'
import { lineDeliveryApi, type UberDirectConnection } from '@/lib/api/helpers/line-delivery'

/** Uber Direct をつないだ時・解除した時の合図。左のメニューをその場で出し直す。 */
export const LINE_DELIVERY_CHANGED = 'musubo:line-delivery-changed'

type Loaded = { status: 'loading' | 'failed' | 'ready'; connection: UberDirectConnection | null }

/**
 * つないだことのある店の、Uber Direct とのつながり。解除した後も履歴のために残る。
 * 使えない環境・つないだことのない店では、確かめ終わっても connection は null。
 */
export function useLineDelivery(accountId: string | null, restaurant = true): Loaded & { reload: () => void } {
  const [state, setState] = useState<(Loaded & { accountId: string }) | null>(null)
  const reload = useCallback(() => {
    if (!accountId || !restaurant) return
    void lineDeliveryApi.connection(accountId).then(({ data }) => setState({ accountId, status: 'ready', connection: data.connectedAt ? data : null }))
      // 一度読めた後の失敗では、いま出ている状態を消さない。
      .catch(() => setState((now) => now?.accountId === accountId && now.status === 'ready' ? now : { accountId, status: 'failed', connection: null }))
  }, [accountId, restaurant])
  useEffect(() => {
    reload()
    window.addEventListener(LINE_DELIVERY_CHANGED, reload)
    return () => window.removeEventListener(LINE_DELIVERY_CHANGED, reload)
  }, [reload])
  const known = restaurant && state?.accountId === accountId ? state : null
  return { status: known?.status ?? 'loading', connection: known?.connection ?? null, reload }
}
export const useLineDeliveryOn = (accountId: string | null, restaurant = true): boolean => useLineDelivery(accountId, restaurant).connection !== null
