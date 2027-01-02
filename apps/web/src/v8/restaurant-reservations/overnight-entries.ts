import { useCallback, useEffect, useMemo, useState } from 'react'
import { seatBoardEntry, type ReservationBoardEntry, type RestaurantOpeningHours } from '@line-crm/shared'
import { isViewDenied } from '@/lib/previous-view-denied'
import { restaurantTestApi, type RestaurantReservation } from '@/lib/restaurant-test-api'
import { INACTIVE_STATUSES, toYmd } from '@/v8/restaurant/reservations/public/format/index'

const DAY_MS = 86_400_000
/** 翌日のこの時刻より前に始まる予約を、前の日の夜の続きとして扱う。 */
const DAWN_MS = 6 * 3_600_000
const dayStart = (date: string) => Date.parse(`${date}T00:00:00+09:00`)
const nextDate = (date: string) => toYmd(new Date(dayStart(date) + DAY_MS))

/** その曜日の営業が0時をまたぐか。終わりが始まり以下なら日をまたぐ（共有の営業時間の決まりと同じ）。0時ちょうどに閉まる店はまたがない。 */
export function opensPastMidnight(hours: RestaurantOpeningHours['hours'] | undefined, date: string): boolean {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay()
  return Boolean(hours?.find((row) => row.weekday === weekday)?.periods.some((part) => part.closesAt <= part.opensAt && (part.closesAt !== '00:00' || part.opensAt === '00:00')))
}

/** その日に始まり、0時を過ぎて終わる予約があるか。営業時間が読めない店でも、続きを見落とさないために使う。 */
export function hasBookingPastMidnight(rows: readonly RestaurantReservation[], date: string): boolean {
  const start = dayStart(date), midnight = start + DAY_MS
  return rows.some((row) => !INACTIVE_STATUSES.includes(row.status) && Date.parse(row.starts_at) >= start && Date.parse(row.starts_at) < midnight && Date.parse(row.ends_at) > midnight)
}

/** 盤の24時より後ろに続ける、翌日の明け方までの予約。 */
export function overnightEntries(rows: readonly RestaurantReservation[], date: string): ReservationBoardEntry[] {
  const midnight = dayStart(date) + DAY_MS
  return rows
    .filter((row) => !INACTIVE_STATUSES.includes(row.status) && Date.parse(row.starts_at) >= midnight && Date.parse(row.starts_at) < midnight + DAWN_MS)
    .map((row) => seatBoardEntry(row as unknown as Record<string, unknown>))
}

const NONE: RestaurantReservation[] = []

/** 翌日の予約、取得できた営業時間、最後の読み込みに失敗したか。通信に失敗した時は先に読めた分を残し、見る権限が無くなった時は消す。 */
export type OvernightRows = { rows: RestaurantReservation[]; openingHours: RestaurantOpeningHours | null; failed: boolean; retry: () => void }

/**
 * 営業が0時をまたぐ日だけ、翌日の予約を読む。またがない店・分からない店は読まず、空を返す。
 * refreshKey は当日の予約を読み直すたびに変わる値。翌日の分も同じ間隔で新しくする。
 */
export function useOvernightRows({ accountId, storeId, date, rows, refreshKey }: {
  accountId: string; storeId: string; date: string; rows: readonly RestaurantReservation[]; refreshKey: unknown
}): OvernightRows {
  const scope = JSON.stringify([accountId, storeId, date])
  const [hours, setHours] = useState<{ scope: string; past: boolean; data: RestaurantOpeningHours | null } | null>(null)
  const [failure, setFailure] = useState('')
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt((count) => count + 1), [])
  const [next, setNext] = useState<{ scope: string; rows: RestaurantReservation[] } | null>(null)
  useEffect(() => {
    // 読めるまでは、当日の予約を読み直すたびに営業時間も読み直す。
    if (!accountId || !storeId || !date || hours?.scope === scope) return
    let current = true
    restaurantTestApi.openingHours(accountId, storeId, date)
      .then((res) => { if (current) setHours({ scope, past: opensPastMidnight(res?.data?.hours, date), data: res?.data ?? null }) })
      .catch(() => { /* 営業時間が読めない時は、0時をまたぐ予約の有無だけで決める */ })
    return () => { current = false }
  }, [accountId, storeId, date, scope, hours, refreshKey])
  const crossing = useMemo(() => hasBookingPastMidnight(rows, date), [rows, date])
  const past = (hours?.scope === scope && hours.past) || crossing
  useEffect(() => {
    if (!past || !accountId || !storeId) return
    let current = true
    restaurantTestApi.reservationsDay(accountId, storeId, nextDate(date))
      .then((res) => {
        if (!Array.isArray(res?.data?.reservations)) throw new Error('読み込めませんでした')
        if (current) { setNext({ scope, rows: res.data.reservations }); setFailure('') }
      })
      .catch((error: unknown) => {
        if (!current) return
        if (isViewDenied(error)) setNext(null)
        setFailure(scope) /* 当日の盤は出したまま、呼び出し側が知らせる */
      })
    return () => { current = false }
  }, [past, accountId, storeId, date, scope, refreshKey, attempt])
  return {
    rows: past && next?.scope === scope ? next.rows : NONE,
    openingHours: hours?.scope === scope ? hours.data : null,
    failed: past && failure === scope,
    retry,
  }
}
