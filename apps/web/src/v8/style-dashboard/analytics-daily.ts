import { isCalendarDate } from '@line-crm/shared'
import type { IndustryStyle, StyleAnalyticsData, StyleMetric } from '@line-crm/shared'
import { formatNumber } from '@/lib/format'
import { barChartTicks } from '@/components/shared/bar-chart'
import type { StyleAnalytics } from './model'

const count = (metric: StyleMetric | undefined): number | null => metric?.status === 'available'
  && typeof metric.value === 'number' && Number.isFinite(metric.value) && metric.value >= 0 ? metric.value : null
const validDate = isCalendarDate

/** 目盛りは上から順に、等しい間隔の整数。いちばん上の数をグラフの高さにするので、線の高さと数が必ず合う。 */
export function chartScale(values: ReadonlyArray<number>, label: (value: number) => string): { max: number; ticks: string[] } {
  const ticks = barChartTicks(Math.max(0, ...values)).reverse()
  return { max: ticks[0], ticks: ticks.map(label) }
}

/** Pair the same ordinal day of the selected and comparison periods. */
export function dailyAnalyticsSeries(style: IndustryStyle, comparison: StyleAnalyticsData['dailyComparison']): NonNullable<StyleAnalytics['chart']> {
  const key = style === 'restaurant' ? 'bookings' : 'visits'
  const currentDays = Array.isArray(comparison?.current) ? comparison.current : []
  const previousDays = Array.isArray(comparison?.previous) ? comparison.previous : []
  const points = currentDays.map((day, index) => {
    const previous = previousDays[index]
    const currentDate = validDate(day?.date) ? day.date : null
    const previousDate = validDate(previous?.date) ? previous.date : null
    return { label: currentDate ?? '日付不明', now: currentDate ? count(day?.metrics?.[key]) : null, prev: previousDate ? count(previous?.metrics?.[key]) : null, previousLabel: previousDate ?? undefined }
  })
  const values = points.flatMap(p => [p.now, p.prev]).filter((value): value is number => value !== null)
  const axisIdx = points.length ? [0, Math.floor(points.length / 4), Math.floor(points.length / 2), Math.floor(points.length * 3 / 4), points.length - 1] : []
  const axis = [...new Set(axisIdx)].map(index => {
    if (!validDate(points[index].label)) return '日付不明'
    const date = new Date(`${points[index].label}T00:00:00Z`)
    return `${date.getUTCMonth() + 1}/${date.getUTCDate()}`
  })
  return {
    title: style === 'salon' ? '日ごとの来店（来店日で数える）' : style === 'hotel' ? '日ごとのご利用（ご利用日で数える）' : style === 'consult' ? '日ごとの実施した面談（面談日で数える）' : style === 'lesson' ? '日ごとの出席' : '日ごとの予約（来店日で数える）',
    help: '選択した期間と比較期間の同じ順番の日を並べます。取得できていない値は表示しません。',
    ...chartScale(values, formatNumber), axis, points,
    ...(values.length ? {} : { emptyMessage: '日ごとの集計はまだ取得できていません。' }),
  }
}
