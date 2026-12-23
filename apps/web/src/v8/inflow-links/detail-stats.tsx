'use client'

import { formatYen, type EntryRoute, type EntryRouteFunnel, type EntryRouteOrderSummary } from '@line-crm/shared'
import { formatNumber } from '@/lib/format'
import { emptyValue } from '@/components/shared/empty-value'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import { thisMonthKey } from './detail-months'

export type LoadState = 'loading' | 'ready' | 'error'
/** 注文は権限の無い人には出せないので、読み込みの失敗とは分けて持つ。 */
export type OrdersState = LoadState | 'forbidden'

export const LOAD_FAILED = '読み込めませんでした'
const unknown = emptyValue('unknown')
const count = (value: number | null | undefined, unit: string) => value == null ? unknown : `${formatNumber(value)}${unit}`
const percent = (part: number | null | undefined, whole: number | null | undefined, digits: 0 | 1) => {
  if (part == null || !whole) return null
  const scale = digits === 1 ? 10 : 1
  return `${Math.round((part / whole) * 100 * scale) / scale}%`
}

/** この経路の数。読めなかった数は「—」にし、0 とは出さない。 */
export default function RouteStats({ route, funnel, funnelState, orders, ordersState, onRetryFunnel, onRetryOrders }: {
  route: EntryRoute
  funnel: EntryRouteFunnel | null
  funnelState: LoadState
  orders: EntryRouteOrderSummary | null
  ordersState: OrdersState
  onRetryFunnel: () => void
  onRetryOrders: () => void
}) {
  const loading = funnelState === 'loading'
  const failed = funnelState === 'error'
  const since = `${Number(route.createdAt.slice(5, 7))}月${Number(route.createdAt.slice(8, 10))}日から`
  // 読み直しの口は1つだけ。同じ失敗を枚数ぶん並べない。
  const first = failed ? { detail: LOAD_FAILED, onRetry: onRetryFunnel } : null
  const text = (detail: string) => failed ? LOAD_FAILED : detail

  if (route.couponEnabled) return (
    <KpiBand frame="card" aria-label={`${route.name}のクーポン概要`}>
      <KpiCard presentation="band" loading={loading} title="読み取り" value={funnel?.click_count} unit="回" detail={since} {...first} />
      <KpiCard presentation="band" loading={loading} title="友だち追加" value={funnel?.new_friend_add_count} unit="人" detail={text('新しく友だちになった人')} />
      <KpiCard presentation="band" loading={loading} title="受け取った" value={funnel?.coupon_received_count} unit="人" detail={text('前からの友だちを含む')} />
      <KpiCard presentation="band" loading={loading} title="使った" value={funnel?.coupon_used_count} unit="人" detail={text('受け取ったあとに使った人')} />
    </KpiBand>
  )

  const month = funnel?.monthly?.find((item) => item.month === thisMonthKey())?.friendAddCount ?? (funnel?.monthly ? 0 : null)
  const addRate = percent(funnel?.friend_add_count, funnel?.click_count, 1)
  const blockRate = percent(funnel?.blockedCount, funnel?.friend_add_count, 0)
  const ordersDetail = ordersState === 'forbidden' ? '注文を見る権限がありません'
    : ordersState === 'error' ? LOAD_FAILED
      : `${formatYen(orders?.summary.totalAmount, unknown)}${orders?.summary.refunded ? `・返金 ${formatNumber(orders.summary.refunded)}件` : ''}`
  return (
    <KpiBand frame="card" maxColumns={5} gridClassName="grid grid-cols-5" aria-label={`${route.name}の概要`}>
      <KpiCard presentation="band" loading={loading} title="クリック" value={funnel?.click_count} unit="回" detail={since} {...first} />
      <KpiCard presentation="band" loading={loading} title="友だち追加" value={funnel?.friend_add_count} unit="人"
        detail={text(`${addRate ? `追加率 ${addRate}・` : ''}今月\u00a0${month == null ? unknown : `+${formatNumber(month)}`}`)} />
      <KpiCard presentation="band" loading={loading} title="いま残っている" value={funnel?.remainingCount} unit="人"
        detail={text(`ブロック ${count(funnel?.blockedCount, '人')}${blockRate ? `（${blockRate}）` : ''}`)} />
      <KpiCard presentation="band" loading={loading} title="成果" value={funnel?.cv_count} unit="件" detail={text(`フォーム ${count(funnel?.form_submission_count, '件')}`)} />
      <KpiCard presentation="band" loading={ordersState === 'loading'} title="購入" value={ordersState === 'ready' ? orders?.total : null} unit="件" detail={ordersDetail}
        onRetry={ordersState === 'error' ? onRetryOrders : undefined} />
    </KpiBand>
  )
}
