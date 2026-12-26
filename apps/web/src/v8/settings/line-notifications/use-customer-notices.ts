import { useEffect, useState } from 'react'
import { api } from '@/lib/api'

/**
 * 「顧客へのお知らせ」（注文の文の一覧と編集）を出す店か。null は確かめている間。
 * 編集できるのは EC-CUBE の店だけ。Shopify の注文は決まった文で届く。
 * 読めなかった時は、今ある設定を隠さないように出す。
 */
export function useCustomerNotices(accountId: string | null): boolean | null {
  const [loaded, setLoaded] = useState<{ accountId: string; shown: boolean } | null>(null)
  useEffect(() => {
    if (!accountId) return
    let active = true
    const settle = (shown: boolean) => { if (active) setLoaded({ accountId, shown }) }
    void (async () => api.ecCommerce.connector(accountId))()
      .then((result) => settle(!result.success || result.data?.connector === undefined || result.data.connector?.provider === 'ec_cube'))
      .catch(() => settle(true))
    return () => { active = false }
  }, [accountId])
  if (!accountId) return true
  return loaded?.accountId === accountId ? loaded.shown : null
}
