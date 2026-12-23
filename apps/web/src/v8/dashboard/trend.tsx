'use client'

import { useState } from 'react'
import type { DashboardFriendTrendPoint } from '@/lib/api'
import SegmentedControl from '@/components/shared/segmented'
import { BarChart, BarChartLegend, toBarChartItems, type BarChartLegendItem } from '@/components/shared/bar-chart'
import FriendTrendTable from '@/components/dashboard/friend-trend-table'
import { DelayedSkeleton, Skeleton } from '@/components/shared/skeleton'
import { STATE_TEXT } from '@/components/shared/not-connected'
import styles from './dashboard.module.css'

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

/** `YYYY-MM-DD` 形式の日付文字列から月日・和文日付・曜日を作る（日付のみの値なので UTC 暦で曜日を算出する）。 */
export function trendDay(date: string): { md: string; jp: string; week: string } {
  const [y, m, d] = date.split('-').map(Number)
  const week = Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)
    ? WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
    : ''
  return { md: `${m}/${d}`, jp: `${m}月${d}日`, week }
}

/** 見出しの脇：「直近7日（9月24日〜9月30日）」。日が無いときは「直近7日」だけ。 */
export function trendRangeNote(trend: DashboardFriendTrendPoint[]): string {
  if (trend.length === 0) return '直近7日'
  return `直近7日（${trendDay(trend[0].date).jp}〜${trendDay(trend[trend.length - 1].date).jp}）`
}

type View = 'chart' | 'table'
const LEGEND: BarChartLegendItem[] = [{ label: '登録', tone: 'added' }, { label: 'ブロック', tone: 'removed' }]

/**
 * 友だち数の推移のグラフ（ 段A）。
 * 1日に「登録」と「ブロック」の2本の棒。いちばん新しい日だけ濃い緑と太字。
 * 表に切り替えると、管理画面 と同じ日ごとの表（前日比・有効友だちつき）を出す。
 */
export function FriendTrend({ trend, loading }: { trend: DashboardFriendTrendPoint[]; loading: boolean }) {
  const [view, setView] = useState<View>('chart')
  return (
    <>
      <div className={styles.trendTools}>
        <SegmentedControl
          size="small"
          aria-label="グラフか表か"
          value={view}
          onChange={setView}
          options={[{ value: 'chart', label: 'グラフ' }, { value: 'table', label: '表' }]}
        />
        {view === 'chart' ? <BarChartLegend items={LEGEND} layout="dashboard" /> : null}
      </div>
      {view === 'table' ? (
        <div className={styles.trendTable}><FriendTrendTable trend={trend} loading={loading} /></div>
      ) : loading && trend.length === 0 ? (
        <DelayedSkeleton loading skeleton={<Skeleton className="block h-full w-full" />}>
          <span className="sr-only">{STATE_TEXT.loading}</span>
        </DelayedSkeleton>
      ) : (
        <BarChart
          layout="dashboard"
          showLegend={false}
          items={toBarChartItems(trend.map(day => ({ date: day.date, added: day.added, removed: day.blocked })), {
            formatTitle: date => `${trendDay(date).jp}（${trendDay(date).week}）`,
            formatAxisLabel: date => `${trendDay(date).md}（${trendDay(date).week}）`,
          })}
          label="日ごとの登録とブロック"
          legend={LEGEND}
        />
      )}
    </>
  )
}
