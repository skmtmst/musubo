import { seatBoardEntry } from '@line-crm/shared'
import type { FloorTableLiveState } from '@/components/shared/restaurant-floor-map'
import { resolveRowAllergyNotice } from '@/components/shared/reservation-allergy-notice'
import type { RestaurantMenuItem, RestaurantReservation, RestaurantTable } from '@/lib/restaurant-test-api'
import { compareInstant } from '@/lib/instant-order'
import { dayRange, hm, isHold, sameDay } from './format'

const startOf = (item: RestaurantReservation) => Date.parse(item.starts_at)
const endOf = (item: RestaurantReservation) => Date.parse(item.ends_at)

/** その瞬間に席を使う予定の予約か。0時をまたぐ予約も同じに数える。 */
export const coversInstant = (item: RestaurantReservation, at: number) => startOf(item) <= at && endOf(item) > at

/** その日に席を使う予約か。前の日から続く予約も含め、「盤」に帯が出る日とそろえる。 */
export function occupiesDay(item: RestaurantReservation, day: Date): boolean {
  return sameDay(new Date(item.starts_at), day) || coversInstant(item, Date.parse(dayRange(day).from))
}

function customerLabel(item: RestaurantReservation, wide: boolean): string {
  const raw = item.customer_name?.trim() ?? ''
  if (isHold(item)) return '仮押さえ'
  if (!raw) return `${item.guest_count}名`
  if (wide) return `${raw} ${item.guest_count}名`
  return raw.split(/[\s　]+/).filter(Boolean)[0] ?? raw
}

/** 座席表の卓ごとの状態。取り消し・来なかった予約は渡さない。退店した予約の卓は空きに戻す。 */
export function ledgerFloorStates(rows: readonly RestaurantReservation[], tables: readonly RestaurantTable[], courses: readonly RestaurantMenuItem[], day: Date, now: number): Record<string, FloorTableLiveState> {
  const from = Date.parse(dayRange(day).from), to = Date.parse(dayRange(day).to)
  const isToday = now >= from && now < to
  const carried = (item: RestaurantReservation) => startOf(item) < from
  const using = rows
    .filter((item) => !item.departed_at && item.status !== 'completed' && occupiesDay(item, day))
    // 前の日から続く予約は、今日なら予定の終わりまで。終わった後は今日の予約の卓として見せる。
    .filter((item) => !carried(item) || !isToday || endOf(item) > now)
    .map((item) => ({ item, tableIds: seatBoardEntry(item as unknown as Record<string, unknown>).resourceIds }))
    // ほかの日を見ている時は、明け方に空く卓よりその日の予約を先に見せる。
    .sort((a, b) => (isToday ? 0 : Number(carried(a.item)) - Number(carried(b.item))) || compareInstant(a.item.starts_at, b.item.starts_at))
  const states: Record<string, FloorTableLiveState> = {}
  for (const table of tables) {
    const items = using.filter(({ tableIds }) => tableIds.includes(table.id)).map(({ item }) => item)
    const active = items.find((item) => item.status === 'visited' || item.status === 'seated' || Boolean(item.arrived_at))
    const pending = items.find((item) => item.status === 'pending' && !isHold(item))
    const chosen = active ?? pending ?? items.find((item) => !isHold(item)) ?? items[0]
    if (!chosen) continue
    const wide = (table.width ?? 80) >= 110
    const time = carried(chosen) ? `〜${hm(chosen.ends_at)}` : hm(chosen.starts_at)
    const allergy = resolveRowAllergyNotice(chosen, courses).kind
    const warningTone = allergy === 'danger' ? 'danger' : allergy === 'friend_caution' || allergy === 'unreadable' ? 'caution' : undefined
    const label = customerLabel(chosen, wide)
    states[table.id] = chosen === active
      ? { status: 'active', timeLabel: wide ? `来店中 ${time}` : '来店中', customerLabel: label, warningTone }
      : chosen === pending
        ? { status: 'attention', timeLabel: time, customerLabel: label, warningTone: 'danger' }
        : isHold(chosen)
          ? { status: 'hold', timeLabel: time, customerLabel: label }
          : { status: 'reserved', timeLabel: time, customerLabel: label, warningTone }
  }
  return states
}
