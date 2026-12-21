'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { restaurantTestApi, type RestaurantStore } from '@/lib/restaurant-test-api'
import { selectAccountStore } from '@/v8/restaurant/dashboard/public/use-store-today/index'

export type WaitlistStoreState = {
  /** 開いている店。決まるまで・決められない時は空。 */
  storeId: string
  store: RestaurantStore | null
  /** URL で指定した店が、見られる店に無い（別の店へ黙って切り替えない）。 */
  missing: boolean
  /** 見られる店が1つも無い。 */
  empty: boolean
  /** 店の一覧・選択中の店を読めない、または店を1つに決められない。 */
  error: unknown
  loading: boolean
  reload: () => void
}

type Loaded = { key: string; stores: RestaurantStore[] | null; storeId: string; missing: boolean; error: unknown }

/**
 * キャンセル待ちを見る店を決める。URL の `?store=`（ダッシュボード・予約台帳から開いた店）を優先し、
 * 無ければダッシュボード・枠を閉じる知らせと同じく、選択中のアカウントの店（選択が無く1店ならその店）を開く。
 * 複数店で選択が無い・選択した店が候補外の時は、推測せずに確認先を案内する。アカウントを変えたら前の応答は捨てる。
 */
export function useWaitlistStore(accountId: string, requested: string): WaitlistStoreState {
  const key = JSON.stringify([accountId, requested])
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [loading, setLoading] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const latest = useRef(0)

  useEffect(() => {
    const mine = ++latest.current
    if (!accountId) { setLoading(false); return }
    setLoading(true)
    void (async () => {
      try {
        const [stores, context] = await Promise.all([restaurantTestApi.listStores(accountId), requested ? null : restaurantTestApi.storeContext(accountId)])
        if (mine !== latest.current) return
        const list = Array.isArray(stores?.data?.stores) ? stores.data.stores : null
        if (!list) throw new Error('店舗の一覧を読めませんでした')
        if (requested) {
          const found = list.some((store) => store.id === requested)
          setLoaded({ key, stores: list, storeId: found ? requested : '', missing: !found, error: null })
          return
        }
        const storeId = selectAccountStore(list, accountId, context?.data?.selectedStore?.id) ?? ''
        setLoaded({ key, stores: list, storeId, missing: false, error: null })
      } catch (caught) {
        // 読めない時は店を決めない（空の一覧に見せない）。理由と読み直しを出す。
        if (mine === latest.current) setLoaded({ key, stores: null, storeId: '', missing: false, error: caught })
      } finally {
        if (mine === latest.current) setLoading(false)
      }
    })()
  }, [accountId, requested, key, attempt])

  const reload = useCallback(() => setAttempt((value) => value + 1), [])
  const current = loaded?.key === key ? loaded : null
  return {
    storeId: current?.storeId ?? '',
    store: current?.stores?.find((store) => store.id === current.storeId) ?? null,
    missing: current?.missing ?? false,
    empty: Boolean(current && !current.error && !current.missing && !current.storeId),
    error: current?.error ?? null,
    loading: loading || (Boolean(accountId) && !current),
    reload,
  }
}
