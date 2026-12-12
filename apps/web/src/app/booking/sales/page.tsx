'use client'

import { ListPageSection } from '@/components/templates'
import { PageHeading } from '@/components/templates/page-frame'

import { useEffect, useState } from 'react'
import SegmentedControl from '@/components/shared/segmented'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import { useAccount } from '@/contexts/account-context'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import {
  bookingApi,
  type BookingSalesSummary,
  type BookingSalesSummaryMenu,
} from '@/lib/api'
import { formatNumber, formatYen } from '@/lib/format'
import styles from './sales-v8.module.css'
import {
  formatCountDelta,
  formatPointDelta,
  formatRevenueDelta,
  salesPeriodRange,
  SALES_PERIOD_COMPARE_LABEL,
  type SalesPeriodKey,
} from './sales-period'

const PERIOD_OPTIONS: Array<{ value: SalesPeriodKey; label: string }> = [
  { value: 'week', label: '今週' },
  { value: 'month', label: '今月' },
  { value: 'quarter', label: '3か月' },
]

const WEEKDAYS = ['月', '火', '水', '木', '金', '土', '日']
/** strftime('%w') の並び（日曜=0）を月曜始まりに直す。 */
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0]

type TileKey = 'revenue' | 'bookings' | 'cancelRate' | 'noshowRate'

function percent(rate: number): string {
  return `${Math.round(rate * 1000) / 10}%`
}

function topMenus(menus: BookingSalesSummaryMenu[], pick: (menu: BookingSalesSummaryMenu) => number): BookingSalesSummaryMenu[] {
  return [...menus].sort((a, b) => pick(b) - pick(a)).slice(0, 5)
}

/**
 * 予約からの売上（ X26oo）。予約管理 → 売上。
 * 数は実データだけ。取れない数（読み込み前・失敗）は「—」。
 */
export default function BookingSalesPage() {
  const { selectedAccountId } = useAccount()
  const [period, setPeriod] = useState<SalesPeriodKey>('month')
  const [loaded, setLoaded] = useState<{ scope: string; data: BookingSalesSummary } | null>(null)
  const scope = `${selectedAccountId}:${period}`
  const summary = loaded?.scope === scope ? loaded.data : null
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [openTile, setOpenTile] = useState<TileKey | null>(null)

  usePageTitle('予約からの売上')
  usePageCrumbs([
    { label: '予約管理', href: '/booking/bookings' },
    { label: '売上' },
  ])

  useEffect(() => {
    if (!selectedAccountId) {
      setStatus('ready')
      setLoaded(null)
      return
    }
    let alive = true
    setStatus('loading')
    setLoaded(null)
    setOpenTile(null)
    const range = salesPeriodRange(period)
    bookingApi.getSalesSummary(selectedAccountId, range.from, range.to).then(
      (response) => {
        if (!alive) return
        if (!response?.success || !response.data) throw new Error('sales_unavailable')
        setLoaded({ scope, data: response.data })
        setStatus('ready')
      },
    ).catch(() => {
        if (!alive) return
        setLoaded(null)
        setStatus('error')
      })
    return () => {
      alive = false
    }
  }, [selectedAccountId, period, attempt, scope])

  const heading = <>
    <PageHeading inset="none" title="予約からの売上" />
    <div className={styles.head}><SegmentedControl aria-label="集計する期間" options={PERIOD_OPTIONS}
      value={period} onChange={next => { setPeriod(next); setOpenTile(null) }} /></div>
  </>
  if (!selectedAccountId || status !== 'ready' || !summary) {
    return <div>{heading}<ListState kind={!selectedAccountId ? 'empty' : status === 'error' ? 'error' : 'loading'}
      title={!selectedAccountId ? 'LINEアカウントを選んでください' : status === 'error' ? '売上を読み込めませんでした' : '売上を読み込んでいます'}
      description={!selectedAccountId ? '画面上部で、売上を確認するLINEアカウントを選んでください。' : status === 'error' ? '売上の集計を読み込めませんでした。期間を変更するか、もう一度読み込んでください。' : undefined}
      onRetry={status === 'error' ? () => setAttempt(value => value + 1) : undefined} /></div>
  }

  const { total, previous, menus, weekdays } = summary
  const compareLabel = SALES_PERIOD_COMPARE_LABEL[period]
  const revenueDelta = formatRevenueDelta(total.revenue, previous.revenue)
  const weekdayByNumber = new Map(weekdays.map((day) => [day.weekday, day]))
  const weekCounts = WEEKDAY_ORDER.map((number) => weekdayByNumber.get(number)?.bookings ?? 0)
  const peak = Math.max(0, ...weekCounts)
  const maxMenuRevenue = Math.max(0, ...menus.map((menu) => menu.revenue))

  const tiles: Array<{
    key: TileKey
    label: string
    value: string
    sub: string
    detailTitle: string
    detailRows: Array<{ name: string; value: string }>
  }> = [
    {
      key: 'revenue',
      label: '売上（確定した予約）',
      value: formatYen(total.revenue),
      sub: revenueDelta ? `${compareLabel}${revenueDelta}` : '—',
      detailTitle: 'メニュー別の売上',
      detailRows: topMenus(menus, (menu) => menu.revenue).map((menu) => ({
        name: menu.menu_name,
        value: formatYen(menu.revenue),
      })),
    },
    {
      key: 'bookings',
      label: '予約数',
      value: `${formatNumber(total.bookings)}件`,
      sub: `${compareLabel}${formatCountDelta(total.bookings, previous.bookings)}`,
      detailTitle: 'メニュー別の予約数',
      detailRows: topMenus(menus, (menu) => menu.bookings).map((menu) => ({
        name: menu.menu_name,
        value: `${formatNumber(menu.bookings)}件`,
      })),
    },
    {
      key: 'cancelRate',
      label: 'キャンセル率',
      value: percent(total.cancelRate),
      sub: `${compareLabel}${formatPointDelta(total.cancelRate, previous.cancelRate)}`,
      detailTitle: 'メニュー別のキャンセル率',
      detailRows: topMenus(menus, (menu) => menu.cancelRate).map((menu) => ({
        name: menu.menu_name,
        value: percent(menu.cancelRate),
      })),
    },
    {
      key: 'noshowRate',
      label: '来なかった率',
      value: percent(total.noshowRate),
      sub: `${formatNumber(total.noshow)}件`,
      detailTitle: 'メニュー別の来なかった率',
      detailRows: topMenus(menus, (menu) => menu.noshowRate).map((menu) => ({
        name: menu.menu_name,
        value: percent(menu.noshowRate),
      })),
    },
  ]
  const openDetail = openTile ? tiles.find((tile) => tile.key === openTile) : null

  return (
    <div>
      {heading}

      <KpiBand>
        {tiles.map((tile) => <KpiCard key={tile.key} title={tile.label} value={null} valueText={tile.value} unit="" detail={tile.sub} presentation="band"
          valueAction={{ label: `${tile.label}の明細を開く`, expanded: openTile === tile.key, onClick: () => setOpenTile((current) => current === tile.key ? null : tile.key) }} />)}
      </KpiBand>

      <ListPageSection inset="parent">
      <div hidden={!openDetail} className={`${styles.detail} ${openDetail ? styles.detailOpen : ''}`}>
        {openDetail ? (
          <div className={styles.detailCard}>
            <h2 className={styles.detailTitle}>{openDetail.detailTitle}</h2>
            {openDetail.detailRows.length === 0 ? (
              <ListState kind="empty" emptyPreset="readonly" title="明細はありません" description="期間を変えると、ほかの予約の内訳を確認できます。" />
            ) : (
              openDetail.detailRows.map((row) => (
                <div key={row.name} className={styles.detailRow}>
                  <span className={styles.detailName} title={row.name}>{row.name}</span>
                  <span className={styles.detailValue}>{row.value}</span>
                </div>
              ))
            )}
          </div>
        ) : null}
      </div>

      <div className={styles.panels}>
        <section className={styles.panel} aria-label="メニュー別">
          <h2 className={styles.panelTitle}>メニュー別</h2>
          {menus.length === 0 ? (
            <ListState kind="empty" emptyPreset="readonly" title="この期間の予約はありません" description="期間を変えるか、予約が入ってから確認してください。" />
          ) : (
            menus.map((menu) => (
              <div key={menu.menu_id} className={styles.menuRow}>
                <span className={styles.menuName} title={menu.menu_name}>{menu.menu_name}</span>
                <span className={styles.menuMeta}>
                  {formatYen(menu.revenue)}・{formatNumber(menu.bookings)}件・キャンセル{percent(menu.cancelRate)}
                </span>
                <span className={styles.menuTrack} aria-hidden="true">
                  <span
                    className={styles.menuFill}
                    style={{ width: `${maxMenuRevenue > 0 ? Math.max(2, Math.round((menu.revenue / maxMenuRevenue) * 100)) : 0}%` }}
                  />
                </span>
              </div>
            ))
          )}
        </section>

        <section className={styles.panel} aria-label="曜日別の予約数">
          <h2 className={styles.panelTitle}>曜日別の予約数</h2>
          <div className={styles.weekRow}>
            {WEEKDAY_ORDER.map((number, index) => {
              const count = weekCounts[index]
              const isPeak = peak > 0 && count === peak
              return (
                <div key={number} className={styles.weekCol}>
                  <span className={styles.weekCount}>{formatNumber(count)}</span>
                  <span className={styles.weekTrack} aria-hidden="true">
                    <span
                      className={`${styles.weekFill} ${isPeak ? styles.weekFillPeak : ''}`}
                      style={{ height: `${peak > 0 ? Math.max(3, Math.round((count / peak) * 100)) : 0}%` }}
                    />
                  </span>
                  <span className={styles.weekLabel}>{WEEKDAYS[index]}</span>
                </div>
              )
            })}
          </div>
        </section>
      </div>

      <p className={styles.note}>
        売上は、確定した予約のメニューの料金で数えます。決済をつないだ店は、実際の入金で数えます。上の数を押すと、その明細が開きます。
        {summary.revenueSource === 'paid' ? '（今は決済の入金で数えています）' : null}
      </p>
      </ListPageSection>
    </div>
  )
}
