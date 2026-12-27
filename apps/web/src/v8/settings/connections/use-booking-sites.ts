'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchApi } from '@/lib/api'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import type { RestaurantChannel } from '@/v8/restaurant/inventory/public/channels/index'

export interface BookingSite {
  code: string
  connected: boolean
  /** 接続を解除している。つなぎ直す時は、保留のメールの扱いを決める画面へ進む。 */
  paused: boolean
  /** 途中まで進んでいる（確認のメールが届いている）。 */
  started: boolean
  verification: RestaurantChannel['verification']
  storeCode: string | null
  lastReceivedAt: string | null
  loginUrl: string | null
}

const connectedSite = (channel: RestaurantChannel): boolean =>
  channel.emailImportEnabled !== false && (channel.verification?.status === 'connected' || channel.lastReceivedAt !== null)

/** 予約サイトのつなぎ具合。失敗した時は null のままにし、「未接続」と見せない。 */
export function useBookingSites(accountId: string | null, storeId: string): { sites: BookingSite[] | null; failed: boolean; refresh: () => void } {
  const [state, setState] = useState<{ key: string; sites: BookingSite[] | null; failed: boolean }>({ key: '', sites: null, failed: false })
  const key = accountId && storeId ? `${accountId}/${storeId}` : ''
  const latest = useRef(key)
  latest.current = key
  const refresh = useCallback(() => {
    if (!accountId || !storeId) return
    void Promise.all([
      fetchApi<{ data: RestaurantChannel[] }>(`/api/restaurant-test/channels?account_id=${encodeURIComponent(accountId)}&storeId=${encodeURIComponent(storeId)}`),
      restaurantTestApi.mediaLinks(accountId, storeId),
    ]).then(([channels, links]) => {
      if (latest.current !== key) return
      const sites = channels.data.map((channel): BookingSite => ({
        code: channel.code, connected: connectedSite(channel), verification: channel.verification,
        paused: channel.emailImportEnabled === false,
        started: Boolean(channel.verification) && channel.verification?.status !== 'expired',
        storeCode: channel.storeCode ?? null, lastReceivedAt: channel.lastReceivedAt,
        loginUrl: links.data.find((row) => row.code === channel.code)?.loginUrl ?? null,
      }))
      setState({ key, sites, failed: false })
    }).catch(() => { if (latest.current === key) setState((current) => ({ key, sites: current.key === key ? current.sites : null, failed: true })) })
  }, [accountId, storeId, key])
  useEffect(refresh, [refresh])
  return state.key === key ? { sites: state.sites, failed: state.failed, refresh } : { sites: null, failed: false, refresh }
}
