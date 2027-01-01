'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { AccountStyle } from '@line-crm/shared'
import { api, fetchApi } from '@/lib/api'
import { bookingPaymentAdminApi, type StripeConnection } from '@/lib/api/helpers/booking-payment-admin'
import { useReturnToPage } from '@/lib/use-return-to-page'
import { loadFeatureVisibility } from '@/lib/feature-visibility-cache'
import { restaurantGoogleApi } from '@/lib/restaurant-google-api'
import { bookingChannelsApi } from '@/v8/booking-menus/public/lib-booking-channels/index'
import { DESKTOP_APP } from '@/v8/mcp-connect/public/words/index'
import { lineDeliveryApi, type UberDirectConnection } from '@/lib/api/helpers/line-delivery'
import { shoppingApi, type ShoppingConnection } from '@/lib/api/helpers/shopping'
import type { ConnectionState } from './list'

/** 予約サイト以外の、つなぎ具合。`hidden` は、この店・この環境では使えないので行を出さない。 */
export type ServiceState = ConnectionState | 'hidden'
interface Loaded { states: Record<string, ServiceState>; stripe: StripeConnection | null; ecShop: 'ec_cube' | null; shopify: ShoppingConnection | null; uberDirect: UberDirectConnection | null }

const GOOGLE = { connected: 'on', pending_location: 'started', expired: 'paused', no_permission: 'paused', disconnected: 'off' } as const
const INSTAGRAM = { connected: 'on', expired: 'paused', disconnected: 'off', unconfigured: 'hidden' } as const
const MAIL = { connected: 'on', setup: 'started', pending: 'started', revoked: 'off', disconnected: 'off' } as const
const SHEETS = { connected: 'on', pending_target: 'started', expired: 'paused', disconnected: 'off' } as const
/** Uber Direct の行を出したことのある店。 */
const uberDirectSeen = new Set<string>()
const EMPTY: Loaded = { states: {}, stripe: null, ecShop: null, shopify: null, uberDirect: null }

type Update = Partial<Omit<Loaded, 'states'>> & { states: Record<string, ServiceState> }

/** 1つが読めなくても、ほかの行は出す。読めなかった行だけ `unknown` にする。 */
function readers(accountId: string, canManage: boolean, style: AccountStyle | null): Array<{ keys: string[]; read: () => Promise<Update> }> {
  // ChatGPT は、パソコンのアプリからつなぐ。戻り先からは名前が分からないので、総称の接続も ChatGPT として数える。
  return [
    { keys: ['google'], read: async () => ({ states: { google: GOOGLE[(await restaurantGoogleApi.connection(accountId)).connection.status] ?? 'unknown' } }) },
    { keys: ['instagram'], read: async () => {
      const result = await api.instagram.connection(accountId)
      return { states: { instagram: result.success ? INSTAGRAM[result.data.state] ?? 'unknown' : 'unknown' } }
    } },
    { keys: ['mail'], read: async () => {
      const result = await api.accountEmail.connection(accountId)
      if (result.success && result.data.issue === 'login_failed') return { states: { mail: 'paused' } }
      return { states: { mail: result.success ? MAIL[result.data.status] ?? 'unknown' : 'unknown' } }
    } },
    { keys: ['sheets'], read: async () => {
      const visible = await loadFeatureVisibility(accountId)
      if (visible.success && visible.data?.features?.external_integrations === false) return { states: { sheets: 'hidden' } }
      const result = await api.webhooks.googleSheets.connection(accountId)
      if (!result.success) return { states: { sheets: 'unknown' } }
      return { states: { sheets: result.data.oauthConfigured ? SHEETS[result.data.connection.status] ?? 'unknown' : 'hidden' } }
    } },
    { keys: ['stripe'], read: async () => {
      const { data } = await bookingPaymentAdminApi.connection(accountId)
      return { stripe: data, states: { stripe: data.connected ? 'on' : data.ready ? 'off' : 'hidden' } }
    } },
    { keys: ['shopify'], read: async () => {
      const { data } = await shoppingApi.connection(accountId)
      return { shopify: data, states: { shopify: data.unreadable ? 'paused' : data.connected ? data.published ? 'on' : 'started' : data.ready ? 'off' : 'hidden' } }
    } },
    ...(style === 'restaurant' ? [{ keys: ['uber-direct'], read: async (): Promise<Update> => {
      // 使えない環境や、お店の登録が無い時に「確かめられません」の行を出さない。一度出した店では、ほかと同じ扱いにする。
      const data = await lineDeliveryApi.connection(accountId).then((reply) => reply.data).catch((cause: unknown) => { if (uberDirectSeen.has(accountId)) throw cause; return null })
      if (!data) return { states: { 'uber-direct': 'hidden' } }
      if (data.ready) uberDirectSeen.add(accountId)
      return { uberDirect: data, states: { 'uber-direct': !data.ready ? 'hidden' : data.broken ? 'paused' : data.connected ? 'on' : 'off' } }
    } }] : []),
    ...(canManage ? [{ keys: ['claude', 'chatgpt'], read: async (): Promise<Update> => {
      const { data } = await fetchApi<{ data: Array<{ name: string; status: string; ready: boolean }> }>(`/api/ai-connect/connections?account_id=${encodeURIComponent(accountId)}`)
      const state = (...names: string[]): ServiceState => data.some((row) => names.includes(row.name) && row.status === 'active' && row.ready) ? 'on' : 'off'
      return { states: { claude: state('Claude'), chatgpt: state('ChatGPT', DESKTOP_APP) } }
    } }] : []),
    ...(style && style !== 'restaurant' ? [{ keys: ['hotpepper-beauty', 'epark', 'google-calendar'], read: async (): Promise<Update> => {
      const visible = await loadFeatureVisibility(accountId)
      if (visible.success && visible.data?.features?.booking === false) return { states: { 'hotpepper-beauty': 'hidden', epark: 'hidden', 'google-calendar': 'hidden' } }
      const result = await bookingChannelsApi.channels(accountId)
      if (!result.success) throw new Error(result.error)
      // 予約サイト側の仕組みが準備中の間は、押しても進めない行を出さない。
      const channel = (key: string): ServiceState => result.data.channels.some((row) => row.key === key && row.status === 'active') ? 'on' : 'hidden'
      const staff = result.data.staff.map((row) => row.status)
      const beauty = channel('hot_pepper_beauty')
      // ホットペッパービューティーはサロンだけ。つなぐ仕組みができるまでは、押せない「準備中」で出す。
      return { states: { 'hotpepper-beauty': style !== 'salon' ? 'hidden' : beauty === 'on' ? 'on' : 'preparing', epark: channel('epark'),
        'google-calendar': staff.includes('expired') ? 'paused' : staff.includes('connected') ? 'on' : 'off' } }
    } }] : []),
    ...(style === 'ec' ? [{ keys: ['shop'], read: async (): Promise<Update> => {
      const visible = await loadFeatureVisibility(accountId)
      if (visible.success && visible.data?.features?.ec_commerce === false) return { states: { shop: 'hidden' } }
      const result = await api.ecCommerce.connector(accountId)
      if (!result.success) return { states: { shop: 'unknown' } }
      const connector = result.data.connector
      return { ecShop: connector?.provider === 'ec_cube' ? 'ec_cube' : null, states: { shop: !connector ? 'hidden' : connector.status === 'connected' ? 'on' : 'paused' } }
    } }] : []),
  ]
}

export function useServiceStates(accountId: string | null, canManage: boolean, style: AccountStyle | null): Loaded & { refresh: () => void } {
  const key = accountId ? `${accountId}/${canManage}/${style}` : ''
  const [loaded, setLoaded] = useState<{ key: string } & Loaded>({ key: '', ...EMPTY })
  const latest = useRef(key)
  latest.current = key
  const load = useCallback((quiet: boolean) => {
    if (!accountId) return
    const merge = (update: Update) => {
      if (latest.current !== key) return
      setLoaded((current) => {
        const base = current.key === key ? current : { key, ...EMPTY }
        return { ...base, ...update, states: { ...base.states, ...update.states } }
      })
    }
    for (const { keys, read } of readers(accountId, canManage, style)) {
      void read().then(merge).catch(() => {
        // 戻った時の読み直しに失敗しても、いま出ている状態を消さない。
        if (!quiet) merge({ states: Object.fromEntries(keys.map((name) => [name, 'unknown' as const])) })
      })
    }
  }, [accountId, canManage, style, key])
  const refresh = useCallback(() => load(false), [load])
  useEffect(refresh, [refresh])
  // AI のアプリなど、ほかの画面でつないで戻った時に、押し直さなくても今の状態を出す。
  useReturnToPage(useCallback(() => load(true), [load]))
  return loaded.key === key ? { states: loaded.states, stripe: loaded.stripe, ecShop: loaded.ecShop, shopify: loaded.shopify, uberDirect: loaded.uberDirect, refresh } : { ...EMPTY, refresh }
}
