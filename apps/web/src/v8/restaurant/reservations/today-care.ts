import { withHonorific, type RestaurantReservationAllergyNotice } from '@line-crm/shared'
import { resolveRowAllergyNotice, type ReservationCourseRef } from '@/components/shared/reservation-allergy-notice'
import { formatNumber } from '@/lib/format'
import { compareInstant } from '@/lib/instant-order'
import type { RestaurantReservation } from '@/lib/restaurant-test-api'
import { INACTIVE_STATUSES, hm, isHold } from './format'

/*
 * 「今日 気をつけること」のアレルギーの数え方と言葉。予約台帳の今日とダッシュボードの「今日の確認」が同じ関数を使う。
 * 取消・無断・仮押さえは数えない。来店中と退店済みは数える。
 */

export type TodayAllergies = {
  /** 注意が要る予約（アレルギーあり・友だち情報にだけある・友だち情報を読めない）。来店の早い順。 */
  items: { item: RestaurantReservation; notice: RestaurantReservationAllergyNotice }[]
  /** 「なし」と確かめられた予約の数。 */
  none: number
  /** 予約でも友だち情報でも答えていない予約の数。「なし」とは別に扱う。 */
  unset: number
}

export function collectTodayAllergies(rows: readonly RestaurantReservation[], courses: readonly ReservationCourseRef[] = []): TodayAllergies {
  const result: TodayAllergies = { items: [], none: 0, unset: 0 }
  for (const item of rows) {
    if (INACTIVE_STATUSES.includes(item.status) || isHold(item)) continue
    const notice = resolveRowAllergyNotice(item, courses)
    if (notice.needsTodayNotice) result.items.push({ item, notice })
    else if (notice.kind === 'none') result.none += 1
    else result.unset += 1
  }
  result.items.sort((a, b) => compareInstant(a.item.starts_at, b.item.starts_at))
  return result
}

export const allergyCountText = (count: number) => `アレルギー ${count}件`

/** 注意の箱の見出し（時刻・お名前・人数）。 */
export const allergyNoticeHeading = (item: RestaurantReservation) => `${hm(item.starts_at)} ${withHonorific(item.customer_name, 'さま')}・${formatNumber(item.guest_count)}名`

/** 共通の一覧（ReservationAllergyTodayList）へ渡す形。 */
export const allergyNoticeListItems = (items: TodayAllergies['items']) => items.map(({ item, notice }) => ({ id: item.id, heading: allergyNoticeHeading(item), notice }))
