'use client'

import { useEffect, useState } from 'react'
import { restaurantCourseServesIn, restaurantServicePeriodOfPart, type RestaurantOpeningDay, type RestaurantServicePeriodBoundary } from '@line-crm/shared'
import Notice from '@/components/shared/notice'
import { restaurantTestApi, type RestaurantMenuItem } from '@/lib/restaurant-test-api'

const PERIOD_LABELS: Record<string, string> = { lunch: 'ランチ', dinner: 'ディナー' }

/** コースに決めた時間帯（ランチ・ディナー）。読めない値は「決まりなし」と同じに扱う。 */
function servicePeriodsOf(course: Pick<RestaurantMenuItem, 'service_periods_json'> | null | undefined): string[] {
  try {
    const stored: unknown = JSON.parse(course?.service_periods_json || '[]')
    return Array.isArray(stored) ? stored.filter((period): period is string => typeof period === 'string' && period in PERIOD_LABELS) : []
  } catch { return [] }
}

const minuteOf = (time: string): number => {
  const [hour, minute] = time.split(':').map(Number)
  return hour * 60 + minute
}

/**
 * 選んだ日時が、コースに決めた時間帯の外か。外なら、そのコースの時間帯の名前を返す。
 * お客さまの予約画面と同じ決まり（営業時間の区切りと、店が決めたディナーの始まり）で見る。
 * 時間帯を分けられない日・営業時間の外は、注意を出さない。
 */
export function courseOutsidePeriod(
  course: Pick<RestaurantMenuItem, 'service_periods_json'> | null | undefined,
  hours: readonly RestaurantOpeningDay[] | null | undefined,
  boundary: RestaurantServicePeriodBoundary | null,
  date: string,
  time: string,
): string | null {
  const servicePeriods = servicePeriodsOf(course)
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay(), at = minuteOf(time)
  if (!servicePeriods.length || !hours || !boundary || !Number.isFinite(weekday) || !Number.isFinite(at)) return null
  const periods = hours.find((day) => day.weekday === weekday)?.periods ?? []
  const part = periods.find((period) => {
    const start = minuteOf(period.opensAt), end = minuteOf(period.closesAt)
    return start <= at && at < (end <= start ? end + 24 * 60 : end)
  })
  if (!part || restaurantCourseServesIn({ servicePeriods }, restaurantServicePeriodOfPart(periods, part, boundary, at))) return null
  return servicePeriods.map((period) => PERIOD_LABELS[period]).join('・')
}

/**
 * 時間帯の違うコースを選んだ時の注意。お店の判断で入れられるよう、保存は止めない。
 * `hours` を持たない窓では、ここで読む。読めない時は、言い切れないので出さない。
 */
export default function CoursePeriodNotice({ accountId, storeId, course, date, time, hours }: {
  accountId: string | null | undefined
  storeId: string
  course: RestaurantMenuItem | null | undefined
  /** 店の日付（YYYY-MM-DD）と時刻（HH:MM）。 */
  date: string
  time: string
  hours?: readonly RestaurantOpeningDay[] | null
}) {
  const limited = servicePeriodsOf(course).length > 0
  const readsHours = hours === undefined
  const scope = JSON.stringify([accountId, storeId]), hoursScope = JSON.stringify([accountId, storeId, date])
  const [boundary, setBoundary] = useState<{ scope: string; value: RestaurantServicePeriodBoundary } | null>(null)
  const [readHours, setReadHours] = useState<{ scope: string; value: RestaurantOpeningDay[] | null } | null>(null)

  useEffect(() => {
    if (!limited || !accountId || !storeId) return
    let current = true
    void Promise.resolve().then(() => restaurantTestApi.servicePeriodBoundary(accountId, storeId)).then((res) => {
      if (!current || res?.data?.storeId !== storeId) return
      const { dinnerFromMinute, defaultDinnerFromMinute } = res.data
      setBoundary({ scope, value: { dinnerFromMinute: dinnerFromMinute ?? defaultDinnerFromMinute, saved: dinnerFromMinute !== null } })
    }).catch(() => undefined)
    return () => { current = false }
  }, [limited, accountId, storeId, scope])

  useEffect(() => {
    if (!limited || !readsHours || !accountId || !storeId || !date) return
    let current = true
    void Promise.resolve().then(() => restaurantTestApi.openingHours(accountId, storeId, date)).then((res) => {
      if (current) setReadHours({ scope: hoursScope, value: res?.data?.hours ?? null })
    }).catch(() => undefined)
    return () => { current = false }
  }, [limited, readsHours, accountId, storeId, date, hoursScope])

  const label = courseOutsidePeriod(
    course,
    readsHours ? (readHours?.scope === hoursScope ? readHours.value : null) : hours,
    boundary?.scope === scope ? boundary.value : null,
    date, time,
  )
  return label ? <Notice tone="warn" role="status">{`このコースは${label}の時間帯のコースです。このまま予約を入れることもできます。`}</Notice> : null
}
