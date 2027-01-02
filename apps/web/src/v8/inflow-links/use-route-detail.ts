'use client'

import { useCallback, useEffect, useState } from 'react'
import type { ApiResponse, EntryRoute, EntryRouteFunnel, EntryRouteOrderSummary, TrafficPool } from '@line-crm/shared'
import { ApiError, api, fetchApi } from '@/lib/api'
import { isPoolsFeatureAvailable } from '@/lib/pools-availability'
import type { AttributedFriend } from './detail-friends-table'
import type { LoadState, OrdersState } from './detail-stats'
import { routeByRef } from './redirect-target'
import { firstMessageTemplates, type MessageTemplate, type RouteCandidates } from './route-form'

type Loaded<T, S extends string = LoadState> = { key: string; state: S; data: T }

/** 選んだ経路と、その経路の数・友だち・注文の合計。どれも別々に読み、遅れて届いた別の経路の分は捨てる。 */
export function useRouteDetail(id: string, requestedRefCode: string) {
  const [routes, setRoutes] = useState<EntryRoute[]>([])
  const [folders, setFolders] = useState<string[]>([])
  const [listed, setListed] = useState(false)
  const [route, setRoute] = useState<EntryRoute | null>(null)
  const [routeState, setRouteState] = useState<LoadState | 'missing'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [funnel, setFunnel] = useState<Loaded<EntryRouteFunnel | null>>({ key: '', state: 'loading', data: null })
  const [funnelAttempt, setFunnelAttempt] = useState(0)
  const [friends, setFriends] = useState<Loaded<AttributedFriend[]>>({ key: '', state: 'loading', data: [] })
  const [friendsAttempt, setFriendsAttempt] = useState(0)
  const [orders, setOrders] = useState<Loaded<EntryRouteOrderSummary | null, OrdersState>>({ key: '', state: 'loading', data: null })
  const [ordersAttempt, setOrdersAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    void Promise.allSettled([api.entryRoutes.list(), api.entryRouteGenres.list()]).then(([list, genres]) => {
      if (cancelled) return
      if (list.status === 'fulfilled' && list.value.success) setRoutes(list.value.data)
      if (genres.status === 'fulfilled' && genres.value.success) setFolders(genres.value.data.map((genre) => genre.name))
      setListed(true)
    })
    return () => { cancelled = true }
  }, [])

  const selectedId = id || routeByRef(requestedRefCode, routes)?.id || ''

  useEffect(() => {
    setRoute(null)
    if (!selectedId) return
    let cancelled = false
    setRouteState('loading')
    void api.entryRoutes.get(selectedId).then((response) => {
      if (cancelled) return
      if (!response.success) { setRouteState('error'); return }
      setRoute(response.data)
      setRouteState('ready')
    }).catch((error: unknown) => {
      if (!cancelled) setRouteState(error instanceof ApiError && error.status === 404 ? 'missing' : 'error')
    })
    return () => { cancelled = true }
  }, [selectedId, attempt])

  useEffect(() => {
    if (!selectedId) return
    let cancelled = false
    const done = (state: LoadState, data: EntryRouteFunnel | null) => { if (!cancelled) setFunnel({ key: selectedId, state, data }) }
    done('loading', null)
    void api.entryRoutes.funnel(selectedId).then((response) => response.success ? done('ready', response.data) : done('error', null)).catch(() => done('error', null))
    return () => { cancelled = true }
  }, [selectedId, attempt, funnelAttempt])

  const refCode = route && route.id === selectedId ? route.refCode : ''
  useEffect(() => {
    if (!refCode) return
    let cancelled = false
    const done = (state: LoadState, data: AttributedFriend[]) => { if (!cancelled) setFriends({ key: refCode, state, data }) }
    done('loading', [])
    void fetchApi<{ success: boolean; data?: { friends?: AttributedFriend[] } }>(`/api/analytics/ref/${encodeURIComponent(refCode)}`)
      .then((response) => response.success && Array.isArray(response.data?.friends) ? done('ready', response.data.friends) : done('error', []))
      .catch(() => done('error', []))
    return () => { cancelled = true }
  }, [refCode, friendsAttempt])

  useEffect(() => {
    if (!refCode) return
    let cancelled = false
    const done = (state: OrdersState, data: EntryRouteOrderSummary | null) => { if (!cancelled) setOrders({ key: refCode, state, data }) }
    done('loading', null)
    void api.entryRoutes.orderSummary(refCode)
      .then((response) => response.success && response.data?.summary ? done('ready', response.data) : done('error', null))
      .catch((error: unknown) => done(error instanceof ApiError && error.status === 403 ? 'forbidden' : 'error', null))
    return () => { cancelled = true }
  }, [refCode, ordersAttempt])

  /** 保存・停止・再開の応答を画面へ入れる。待つ間に別の経路へ移っていたら、一覧の分だけ直す。 */
  const applyRoute = useCallback((next: EntryRoute) => {
    setRoute((current) => current?.id === next.id ? next : current)
    setRoutes((current) => current.map((item) => item.id === next.id ? next : item))
  }, [])

  const waiting = { state: 'loading' as const }
  return {
    routes, listed, selectedId, applyRoute,
    folderNames: [...new Set([...folders, ...routes.map((item) => item.genre).filter((name): name is string => Boolean(name))])],
    route: route && route.id === selectedId ? route : null,
    routeState,
    retryRoute: () => setAttempt((value) => value + 1),
    funnel: funnel.key === selectedId ? funnel : { ...waiting, data: null },
    retryFunnel: () => setFunnelAttempt((value) => value + 1),
    friends: friends.key === refCode ? friends : { ...waiting, data: [] },
    retryFriends: () => setFriendsAttempt((value) => value + 1),
    orders: orders.key === refCode ? orders : { ...waiting, data: null },
    retryOrders: () => setOrdersAttempt((value) => value + 1),
  }
}

const EMPTY: RouteCandidates = { tags: [], pools: [], scenarios: [], templates: [] }

/** 選ぶ欄の候補。この経路のアカウントの物だけ（別のアカウントの同じ名前を混ぜない）。 */
export function useRouteCandidates(route: EntryRoute | null) {
  const [candidates, setCandidates] = useState<RouteCandidates>(EMPTY)
  const [status, setStatus] = useState<LoadState>('loading')
  const [attempt, setAttempt] = useState(0)
  const routeId = route?.id ?? ''
  const accountId = route?.lineAccountId ?? undefined
  useEffect(() => {
    if (!routeId) return
    let cancelled = false
    setCandidates(EMPTY)
    setStatus('loading')
    // グループは補助の情報。使えると分かった時だけ読み、読めなくても設定は変えられる。
    const pools: Promise<ApiResponse<TrafficPool[]>> = isPoolsFeatureAvailable().then((available) => available
      ? api.pools.list({ suppressFeatureDisabledEvent: true }) : { success: false as const, error: 'feature_disabled' })
    const params = accountId ? { accountId } : undefined
    void Promise.allSettled([api.tags.list(params), api.scenarios.list(params), api.templates.list(undefined, accountId), pools]).then(([tags, scenarios, templates, pool]) => {
      if (cancelled) return
      const rows = <T,>(result: PromiseSettledResult<ApiResponse<T[]>>): T[] | null => result.status === 'fulfilled' && result.value.success ? result.value.data : null
      const loaded = { tags: rows(tags), scenarios: rows(scenarios), templates: rows(templates) as MessageTemplate[] | null }
      setCandidates({ tags: loaded.tags ?? [], scenarios: loaded.scenarios ?? [], templates: firstMessageTemplates(loaded.templates ?? []), pools: rows(pool) ?? [] })
      setStatus(Object.values(loaded).some((value) => value === null) ? 'error' : 'ready')
    })
    return () => { cancelled = true }
  }, [routeId, accountId, attempt])
  return { candidates, status, retry: () => setAttempt((value) => value + 1) }
}
