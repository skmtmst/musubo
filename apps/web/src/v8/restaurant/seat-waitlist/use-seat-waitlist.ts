'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { isViewDenied } from '@/lib/previous-view-denied'
import { restaurantTestApi, type SeatWaitlistEntry } from '@/lib/restaurant-test-api'
import type { SeatWaitlistStatus } from './model'

/** 口は状態ごとに希望の日時の古い順で100件まで返す。100件ちょうどの時は、その先の待ちを出せていない。 */
export const SEAT_WAITLIST_SERVER_LIMIT = 100
/** 空いた・知らせた・返事が来たで状態が変わるので、開いている間は30秒ごとに読み直す（予約台帳の今日と同じ）。 */
const POLL_MS = 30_000

export type SeatWaitlistState = {
  /** 今のアカウント・店の待ち。最初に読めるまで null（別の店の行を残さない）。 */
  rows: SeatWaitlistEntry[] | null
  /** 最後の読み込みの失敗。読めた行がある時も残す（一覧は前に読めた行のまま知らせる）。 */
  error: unknown
  loading: boolean
  /** どれかの状態で口の上限まで返った。 */
  truncated: boolean
  /** 押して読み直す・操作の後に読み直す。読み込み中でも新しく読み、前の応答は捨てる。 */
  reload: () => Promise<void>
  /** 読んでいるアカウント・店・状態の印。取り消しなどの操作が、切り替える前の行から送られないように使う。 */
  scope: string
}

type Loaded = { scope: string; rows: SeatWaitlistEntry[] | null; error: unknown; truncated: boolean }

/**
 * 席のキャンセル待ちを状態ごとに読む。取り消し済みの待ちや、終わった待ちの上限に押し出されて今の待ちが欠けることを避けるため、
 * 読みたい状態だけを1つずつ問い合わせて合わせる。アカウント・店を変えたら前の応答は捨てる。
 * 30秒ごとの読み直しは、同じ店の読み込み中なら重ねない。
 */
export function useSeatWaitlist(accountId: string, storeId: string, statuses: readonly SeatWaitlistStatus[], enabled = true): SeatWaitlistState {
  const statusKey = statuses.join(',')
  const scope = JSON.stringify([accountId, storeId, statusKey])
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const sequence = useRef(0)
  const inFlight = useRef<string | null>(null)
  const [loaded, setLoaded] = useState<Loaded>({ scope, rows: null, error: null, truncated: false })
  const [loading, setLoading] = useState(false)

  const run = useCallback(async (force: boolean) => {
    if (!enabled || !accountId || !storeId) return
    if (!force && inFlight.current === scope) return
    const request = scope
    const mine = ++sequence.current
    inFlight.current = request
    setLoading(true)
    try {
      const lists = await Promise.all(statusKey.split(',').map((status) => restaurantTestApi.listSeatWaitlist(accountId, { storeId, status })))
      if (mine !== sequence.current || scopeRef.current !== request) return
      const pages = lists.map((response) => (Array.isArray(response?.data?.waitlist) ? response.data.waitlist : null))
      if (pages.some((page) => page === null)) throw new Error('キャンセル待ちの応答を読めませんでした')
      setLoaded({ scope: request, rows: pages.flatMap((page) => page ?? []), error: null, truncated: pages.some((page) => (page?.length ?? 0) >= SEAT_WAITLIST_SERVER_LIMIT) })
    } catch (caught) {
      if (mine !== sequence.current || scopeRef.current !== request) return
      setLoaded((current) => (current.scope === request && !isViewDenied(caught) ? { ...current, error: caught } : { scope: request, rows: null, error: caught, truncated: false }))
    } finally {
      if (mine === sequence.current) {
        inFlight.current = null
        setLoading(false)
      }
    }
  }, [enabled, accountId, storeId, statusKey, scope])
  const reload = useCallback(() => run(true), [run])

  useEffect(() => {
    sequence.current += 1
    inFlight.current = null
    setLoading(false)
    if (!enabled) return
    void run(true)
    const timer = setInterval(() => { void run(false) }, POLL_MS)
    return () => {
      clearInterval(timer)
      sequence.current += 1
      inFlight.current = null
    }
  }, [run, enabled])

  const current = loaded.scope === scope
  return {
    rows: current ? loaded.rows : null,
    error: current ? loaded.error : null,
    loading: enabled && loading,
    truncated: current && loaded.truncated,
    reload,
    scope,
  }
}
