import { seatBoardEntry, type ReservationBoardEntry } from '@line-crm/shared'
import type { RestaurantReservation } from '@/lib/restaurant-test-api'
import { INACTIVE_STATUSES } from '@/v8/restaurant/reservations/public/format/index'

const HOUR = 3_600_000
/** 翌日のこの時刻より前に始まる予約を、前の日の夜の続きとして扱う。 */
const DAWN_HOUR = 6

/** その日の営業が0時をまたぐ時だけ、翌日の明け方までの予約を返す。またがない店の盤には何も足さない。 */
export function overnightEntries(rows: readonly RestaurantReservation[], date: string): ReservationBoardEntry[] {
  const midnight = Date.parse(`${date}T00:00:00+09:00`) + 24 * HOUR
  const live = rows.filter((row) => !INACTIVE_STATUSES.includes(row.status))
  const crosses = live.some((row) => Date.parse(row.starts_at) < midnight && Date.parse(row.starts_at) >= midnight - 24 * HOUR && Date.parse(row.ends_at) > midnight)
  if (!crosses) return []
  const seen = new Set<string>()
  return live
    .filter((row) => {
      const start = Date.parse(row.starts_at)
      if (start < midnight || start >= midnight + DAWN_HOUR * HOUR || seen.has(row.id)) return false
      seen.add(row.id)
      return true
    })
    .map((row) => seatBoardEntry(row as unknown as Record<string, unknown>))
}
