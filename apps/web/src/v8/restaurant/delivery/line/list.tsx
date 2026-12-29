import { ChevronRight } from 'lucide-react'
import type { KeyboardEvent } from 'react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import ListState from '@/components/shared/list-state'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import type { DeliveryOrderSummary } from '@/lib/restaurant-delivery-api'
import { DASH, formatClock, formatOrderNumber, formatYen } from '../format'
import styles from './rows.module.css'

interface Actions {
  canManage: boolean
  isBusy: (id: string) => boolean
  onOpen: (id: string) => void
  onAccept: (order: DeliveryOrderSummary) => void
  onReady: (order: DeliveryOrderSummary) => void
  onHandOver: (order: DeliveryOrderSummary) => void
}

const minutesTo = (time: string, nowMs: number) => Math.ceil((Date.parse(time) - nowMs) / 60000)

/** 左端の大きな時刻。何時までに作るか。渡し終えた注文は、お客さまに届く時刻。 */
function due(order: DeliveryOrderSummary, nowMs: number): { at: string; left: string; soon: boolean } {
  if (['new', 'cooking', 'ready'].includes(order.status)) {
    const time = order.courier?.pickupAt ?? order.wantedAt
    const minutes = time ? minutesTo(time, nowMs) : Number.NaN
    if (time && Number.isFinite(minutes)) return { at: formatClock(time), left: minutes >= 0 ? `あと${minutes}分` : `${-minutes}分すぎ`, soon: minutes <= 5 }
  }
  const at = order.courier?.deliveredAt ?? order.courier?.dropoffAt
  return at && order.status === 'handed_over' ? { at: formatClock(at), left: order.courier?.deliveredAt ? 'お届け' : 'お届け予定', soon: false } : { at: DASH, left: '', soon: false }
}

/** 状態は1つの言葉だけ。困っている注文は、段階よりもその事を先に出す。 */
function state(order: DeliveryOrderSummary, nowMs: number): { tone: StatusBadgeTone; label: string; note?: string } {
  const stage = order.courier?.stage
  if (stage === 'not_found') return { tone: 'danger', label: '手配できません' }
  if (stage === 'returned') return { tone: 'danger', label: '届けられません' }
  if (order.status === 'new') {
    const left = order.acceptBy ? minutesTo(order.acceptBy, nowMs) : Number.NaN
    return { tone: 'info', label: '新着', note: Number.isFinite(left) ? left > 0 ? `${left}分以内に受け付け` : 'まもなく期限' : undefined }
  }
  if (stage === 'at_store') return { tone: 'warning', label: '配達パートナーが到着' }
  if (order.status === 'cooking') return { tone: 'warning', label: '調理中' }
  if (order.status === 'handed_over') return { tone: 'success', label: stage === 'delivered' ? 'お届け済み' : 'お届け中' }
  return { tone: order.status === 'ready' ? 'success' : 'neutral', label: order.statusLabel || DASH }
}

function Row({ order, nowMs, actions }: { order: DeliveryOrderSummary; nowMs: number; actions: Actions }) {
  const time = due(order, nowMs)
  const now = state(order, nowMs)
  const busy = actions.isBusy(order.id)
  const open = () => actions.onOpen(order.id)
  const next = !actions.canManage || order.pendingResult || now.tone === 'danger' ? null
    : order.status === 'new' ? <Button variant="primary" busy={busy} onClick={() => actions.onAccept(order)}>受け付ける</Button>
      : order.status === 'cooking' ? <Button textTone="accent" busy={busy} onClick={() => actions.onReady(order)}>準備完了</Button>
        : order.status === 'ready' ? <Button textTone="accent" busy={busy} onClick={() => actions.onHandOver(order)}>受け渡し済み</Button> : null
  const onKey = (event: KeyboardEvent<HTMLLIElement>) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); open() } }
  return <li className={styles.row} data-kind="order" role="link" tabIndex={0} aria-label={`${order.customer ? `${order.customer.name} 様・` : ''}注文${order.orderNumber}の詳細を開く`} onClick={open} onKeyDown={onKey}>
    <span className={styles.due} data-soon={time.soon || undefined}><strong>{time.at}</strong><small>{time.left}</small></span>
    <span className={styles.id}>{formatOrderNumber(order.orderNumber)}</span>
    <span className={styles.what}><strong>{order.itemSummary || DASH}</strong>{order.customer ? <small>{order.customer.name} 様</small> : null}</span>
    <span className={styles.state}><StatusBadge tone={now.tone} size="delivery">{now.label}</StatusBadge>{now.note ? <small>{now.note}</small> : null}</span>
    <span className={styles.price}>{formatYen(order.totalAmount)}</span>
    <span className={styles.next} onClick={(event) => event.stopPropagation()} data-empty={next ? undefined : ''}>{next}</span>
    <ChevronRight className={styles.go} size={20} aria-hidden="true" />
  </li>
}

/** LINE の注文の一覧。行のどこを押しても詳細が開く。行に置くボタンは、次にすること1つだけ。 */
export default function LineOrderList({ orders, nowMs, all, ...actions }: Actions & { orders: DeliveryOrderSummary[]; nowMs: number; /** 「すべて」のタブか。 */ all: boolean }) {
  return <Card overflow="hidden">
    {orders.length === 0
      ? <ListState kind="empty" title={all ? '注文はまだありません' : 'この状態の注文はありません'} description="新しい注文が届くと、ここに表示されます。" />
      : <ul className={styles.rows} aria-label="デリバリーの注文一覧">{orders.map((order) => <Row key={order.id} order={order} nowMs={nowMs} actions={actions} />)}</ul>}
  </Card>
}
