import { emptyValue } from '@/components/shared/empty-value'
import type { RestaurantMenuItem, RestaurantStore } from '@/lib/restaurant-test-api'

/** 所要時間が空のコースに出す理由。一覧と編集で同じ文を使う。 */
export const COURSE_DURATION_BOOKING_REASON = '所要時間が未設定のコースは、お客さまの予約画面に出ません。'

type DurationOf = Pick<RestaurantMenuItem, 'kind' | 'duration_minutes'>

/** 所要時間が入っていないコース。単品は所要時間を使わないので含めない。 */
export function courseMissingDuration(item: DurationOf): boolean {
  return item.kind === 'course' && item.duration_minutes == null
}

/** 一覧・閲覧の所要時間の表示。コースで空なら「未設定」、単品や読めない値は「—」。 */
export function courseDurationLabel(item: DurationOf): string {
  if (item.duration_minutes) return `${item.duration_minutes}分`
  return courseMissingDuration(item) ? emptyValue('unconfigured') : emptyValue('unknown')
}

/**
 * 所要時間が空であることだけが理由で、お客さまの予約画面のコースの候補に出ないコース。
 * 候補になるのは、止めていない店（LINE公式アカウントにつながっている）の、公開中のコースで、所要時間が1〜1440分のものだけ。
 * 下書き・停止中・単品と、止めている店やLINEにつながっていない店のコースは、所要時間を入れても候補に出ないので数えない。
 * 0分などの範囲外の値は空ではないので、ここには含めない。
 */
export function coursesHiddenForMissingDuration(items: readonly RestaurantMenuItem[], stores: readonly RestaurantStore[]): RestaurantMenuItem[] {
  const bookableStores = new Set(stores.filter(store => store.status === 'active' && store.line_account_id).map(store => store.id))
  return items.filter(item => item.status === 'active' && courseMissingDuration(item) && bookableStores.has(item.store_id))
}
