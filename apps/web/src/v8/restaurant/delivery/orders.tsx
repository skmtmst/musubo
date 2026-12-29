'use client'
import { knownValue } from '@/lib/known-value'
import { useNarrowViewport } from '@/lib/use-narrow-viewport'

/*
 * ★V8 デリバリー受注・注文一覧（板 `kDQHr`）。
 *
 * 画面は受け取った数と状態を出すだけにする。送信・状態の進みは親（delivery.tsx）が持つ。
 * 急ぎ度の判定はWorker側だけで行い、ここには結果と理由の文しか来ない（内部の仕組みの名称は出さない）。
 */

import { Banknote, Clock, History, ShoppingBag, Timer, Zap, type LucideIcon } from 'lucide-react'
import { useState } from 'react'
import BulkBar from '@/components/shared/bulk-bar'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import Checkbox from '@/components/shared/checkbox'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListToolbar from '@/components/shared/list-toolbar'
import { PREPARING_WORD } from '@/components/shared/preparing-dialog'
import Pagination from '@/components/shared/pagination'
import MobileTableCards, { type MobileTableCard } from '@/components/shared/mobile-table-cards'
import Notice from '@/components/shared/notice'
import PageSizeSelect from '@/components/shared/page-size-select'
import { RowMenu } from '@/components/shared/row-actions'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import { ActionCell, DataTable, StatusCell, TableHeadRow, TableStateRow, Td, Th, Tr } from '@/components/shared/table'
import { Tabs, type TabItem } from '@/components/shared/tabs'
import TruncatedText from '@/components/shared/truncated-text'
import {
  DELIVERY_SERVICE_LABELS,
  type DeliveryConnectionStatus,
  type DeliveryIntakeStatus,
  type DeliveryOrderStatus,
  type DeliveryOrderSummary,
  type DeliveryOrderTab,
  type DeliveryOrdersData,
  type DeliveryPendingResult,
  type DeliveryService,
  type DeliveryServiceState,
  type DeliveryUrgency,
} from '@/lib/restaurant-delivery-api'
import {
  COURIER_WORDS,
  DASH,
  SERVICE_TONES,
  formatClock,
  formatElapsed,
  formatOrderNumber,
  formatYen,
  urgencyLabel,
} from './format'
import { IntakeStatus } from './line/intake'
import { visitWord } from './line/order'
import { useOrderSound, useSoundOn } from './line/sound'
import styles from './delivery.module.css'
import { intakeActionReason } from './intake-access'
import { IntakeCheckNotice, IntakeSyncLine } from './intake-sync'
import { moneyDeferredRunner } from '@/components/shared/bulk-runner'
import { isBulkAcceptOrder } from './bulk-accept'
import { isPendingSending, pendingActionWord, pendingBlockReason } from './pending-result'

const CONNECTION_LABELS: Record<DeliveryConnectionStatus, string> = {
  connected: '接続済み',
  disconnected: '未接続',
  error: '接続の異常',
}

const CONNECTION_TONES: Record<DeliveryConnectionStatus, StatusBadgeTone> = {
  connected: 'success',
  disconnected: 'neutral',
  error: 'danger',
}

const INTAKE_LABELS: Record<DeliveryIntakeStatus, string> = { open: '受付中', stopped: '停止中' }
/* 絵（kDQHr）の札の地と字。受付中は青（$info-soft/$action）、停止中は灰（$ink-faint）。 */
const INTAKE_TONES: Record<DeliveryIntakeStatus, StatusBadgeTone> = { open: 'info', stopped: 'neutral' }

/* 絵（kDQHr）のサービス印に出す一文字。 */
const SERVICE_MARKS: Record<DeliveryService, string> = {
  line: 'L',
  ubereats: 'U',
  demaecan: '出',
  rocketnow: 'ロ',
}

/* キャンセル・拒否は色で責めない（起きたことを文字で伝えるだけ）。 */
const STATUS_TONES: Record<DeliveryOrderStatus, StatusBadgeTone> = {
  new: 'info',
  cooking: 'warning',
  ready: 'success',
  handed_over: 'success',
  canceled: 'neutral',
  rejected: 'neutral',
}

const URGENCY_TONES: Record<DeliveryUrgency, StatusBadgeTone> = {
  urgent: 'danger',
  watch: 'warning',
  normal: 'neutral',
}

/*
 * 絵（kDQHr）の急ぎ度の札は色の点ではなく12pxの印＋字。
 * 急ぎは雷（`ATXE5`）、注意は時計（`qtesW`）、ふつうは印なしの字だけ（`C0hA1v`）。
 */
const URGENCY_ICONS: Record<DeliveryUrgency, LucideIcon | null> = {
  urgent: Zap,
  watch: Clock,
  normal: null,
}

/**
 * 急ぎ度の印（絵 `HbgSR`/`O1JQq`/`C0hA1v`）。点は出さず、印＋字にする。
 * 注文の詳細の窓（絵 `hjdqV`）も同じ形なので、そこからも使う。
 *
 * 札そのものは共通の `StatusBadge` が描く。ここは急ぎ度ごとの色と印を
 * 決めて渡すだけの差し込みで、札を自作しているわけではない。2つの画面で
 * 同じ形にするため置き場所は1つに保ち、見張りの「状態の札を自作」と
 * 読み違えない名前にしている。
 */
export function UrgencyMark({ urgency }: { urgency: DeliveryUrgency }) {
  const Icon = knownValue<LucideIcon | null>(URGENCY_ICONS, urgency, null)
  return (
    <StatusBadge tone={knownValue(URGENCY_TONES, urgency, 'neutral')} size="delivery" dot={false}>
      {Icon ? <Icon size={16} aria-hidden="true" /> : null}
      {urgencyLabel(urgency)}
    </StatusBadge>
  )
}

/** 送った結果が分からない注文の印。一覧と詳細で同じ形にする。 */
export function PendingResultMark({ pending }: { pending: DeliveryPendingResult }) {
  const sending = isPendingSending(pending)
  return (
    <span className={styles.urgencyCell} title={`${pendingActionWord(pending.action)}：${pendingBlockReason(pending)}`}>
      <StatusBadge tone={sending ? 'info' : 'warning'} size="delivery">{sending ? '送信中' : '確認待ち'}</StatusBadge>
    </span>
  )
}

const TAB_LABELS: Record<DeliveryOrderTab, string> = {
  new: '新着',
  cooking: '調理中',
  handed_over: '受け渡し済み',
  all: 'すべて',
}

const TAB_ORDER: DeliveryOrderTab[] = ['new', 'cooking', 'handed_over', 'all']

export function OrderStateTabs({ tab, onTab }: { tab: DeliveryOrderTab; onTab: (tab: DeliveryOrderTab) => void }) {
  return <Tabs label="注文の状態" items={TAB_ORDER.map(value => ({ label: TAB_LABELS[value], current: tab === value, onClick: () => onTab(value) }))} />
}


/** 表の列数（選ぶ・注文番号・サービス・注文内容・金額・経過・急ぎ度・状態・操作）。 */
const COLUMN_COUNT = 9
/** 閲覧のみ権限では「選ぶ」の列を出さないため1つ少ない。 */
const COLUMN_COUNT_VIEW_ONLY = COLUMN_COUNT - 1

/** 数を推測しない。取れないときは「—」にする（D021/D024）。0 は 0 のまま出す。 */
function countText(value: number | null | undefined, unit = '件'): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value}${unit}` : DASH
}

/** 増減の札。取れないときは札を出さない。 */
function signedCount(value: number | null | undefined, unit: string): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  if (value === 0) return `±0${unit}`
  return `${value > 0 ? '+' : '-'}${Math.abs(value)}${unit}`
}

function signedPercent(value: number | null | undefined): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  if (value === 0) return '±0%'
  return `${value > 0 ? '+' : '-'}${Math.abs(value)}%`
}

/** Uber Direct をつないだ店の札。つないでいるのは1つだけなので、横いっぱいの1行にする。 */
function UberDirectCard({ state, lockedReason, onChanged }: { state: DeliveryServiceState; lockedReason?: string; onChanged: () => void }) {
  const connected = state.connectionStatus === 'connected'
  return <Card appearance="outlined" layout="vertical" gap="tight" className={styles.directCard} aria-label="Uber Direct">
    <img className={styles.directMark} src="/service-icons/uber-direct.webp" alt="" width={40} height={40} />
    <span className={styles.directWords}><strong>Uber Direct</strong><span className={styles.muted}>LINE で受けた注文をお届けします</span></span>
    <span className={styles.serviceBadges}>
      <StatusBadge tone={knownValue(CONNECTION_TONES, state.connectionStatus, 'neutral')} size="delivery">{knownValue(CONNECTION_LABELS, state.connectionStatus, '接続を確認できません')}</StatusBadge>
    </span>
    {connected ? <span className={styles.directAction}><IntakeStatus intake={state.intake ?? { status: state.intakeStatus === 'stopped' ? 'paused' : 'open', minutes: 0, until: state.stopUntil ?? null }} lockedReason={lockedReason} onChanged={onChanged} /></span> : null}
  </Card>
}

function ServiceCard({
  state,
  canManage,
  busy,
  onStop,
  onResume,
  uberConnectionStatus,
  intakeDisabledReason,
  nowMs,
  syncVisible,
  intakeLockedReason,
  onReload,
  unavailable = false,
}: {
  onReload: () => void
  nowMs: number
  /** いま選んでいる店の状態か。切り替え中は前の店の結果を出さない。 */
  syncVisible: boolean
  unavailable?: boolean
  state: DeliveryServiceState
  uberConnectionStatus: DeliveryConnectionStatus | null
  intakeDisabledReason?: string
  intakeLockedReason?: string
  canManage: boolean
  busy: boolean
  onStop: (service: DeliveryService) => void
  onResume: (service: DeliveryService) => void
}) {
  const label = state.label || knownValue(DELIVERY_SERVICE_LABELS, state.service, 'サービスを確認できません')
  const preparing = state.service === 'ubereats'
  const connectionStatus = unavailable ? null : preparing ? uberConnectionStatus : state.connectionStatus
  const stopped = state.intakeStatus === 'stopped'
  const actionReason = unavailable ? '読み込み中です' : intakeDisabledReason ?? intakeActionReason(state, stopped ? 'resume' : 'stop')
  /* 押せない理由は、権限でも接続の不備でも同じ見せ方（灰色のまま選べて、理由が読める）にそろえる。 */
  const lockedReason = canManage ? actionReason : intakeLockedReason
  const actionDisabled = canManage ? busy : !lockedReason
  /* 絵（kDQHr）の札は1行。いつまで止めているかは札の説明に入れ、行を増やさない。 */
  const stopClock = stopped && state.stopUntil ? formatClock(state.stopUntil) : DASH
  const stopNote = stopClock !== DASH ? `${stopClock} まで停止` : undefined
  /* 数は推測しない。取れないときは「—」で、単位も出さない（D021/D024）。 */
  const hasCount = typeof state.todayCount === 'number' && Number.isFinite(state.todayCount) && state.todayCount >= 0
  const action = stopped ? (
      <Button
        size="compact"
        textTone="accent"
        lockedReason={lockedReason}
        disabled={actionDisabled}
        busy={canManage ? busy : false}
        busyLabel=""
        doneLabel=""
        aria-label={`${label}の受付を再開`}
        onClick={() => { if (canManage) onResume(state.service) }}
      >
        再開
      </Button>
    ) : (
      <Button
        size="compact"
        textTone="danger"
        lockedReason={lockedReason}
        disabled={actionDisabled}
        aria-label={`${label}の受付を止める`}
        onClick={() => { if (canManage) onStop(state.service) }}
      >
        止める
      </Button>
    )
  if (state.service === 'line' && !unavailable) return <UberDirectCard state={state} lockedReason={canManage ? undefined : intakeLockedReason} onChanged={onReload} />
  return (
    <Card appearance="outlined" layout="vertical" gap="tight" className={styles.serviceCard} aria-label={unavailable ? undefined : label}>
      {/* 1段目：印・名前・操作。2段目：札・数。狭い幅でも札と数が重ならないよう、2段に分ける。 */}
      <div className={styles.serviceTop}>
        <span className={styles.serviceMark} aria-hidden="true">
          {knownValue(SERVICE_MARKS, state.service, '')}
        </span>
        <span className={styles.serviceName}>{label}</span>
        <span className={styles.spacer} />
        {action}
      </div>
      <div className={styles.serviceBottom}>
        <span className={styles.serviceStatus}>
          <span className={styles.serviceBadges}>
            <StatusBadge tone={connectionStatus ? knownValue(CONNECTION_TONES, connectionStatus, 'neutral') : 'neutral'} size="delivery">
              {connectionStatus ? knownValue(CONNECTION_LABELS, connectionStatus, '接続を確認できません') : '接続未確認'}
            </StatusBadge>
            {!unavailable && (preparing || connectionStatus === 'connected') ? <span title={preparing ? undefined : stopNote}>
              <StatusBadge tone={preparing ? 'neutral' : knownValue(INTAKE_TONES, state.intakeStatus, 'neutral')} size="delivery">
                {preparing ? PREPARING_WORD : knownValue(INTAKE_LABELS, state.intakeStatus, '受付状態を確認できません')}
              </StatusBadge>
            </span> : null}
          </span>
          {syncVisible && !unavailable ? <IntakeSyncLine state={state} nowMs={nowMs} showConfirmed={!preparing && connectionStatus === 'connected'} /> : null}
        </span>
        <span className={styles.spacer} />
        <div className={styles.serviceStat}>
          <span className={styles.serviceCount}>
            {hasCount ? state.todayCount : DASH}
            {hasCount ? <span className={styles.serviceCountUnit}>件</span> : null}
          </span>
          <span className={styles.serviceCaption}>本日の注文</span>
        </div>
      </div>
    </Card>
  )
}

/** 新着を受け付けるまでの残り。 */
function acceptLeft(acceptBy: string, nowMs: number): string {
  const minutes = Math.ceil((Date.parse(acceptBy) - nowMs) / 60000)
  return Number.isFinite(minutes) && minutes > 0 ? `受け付けは あと${minutes}分` : 'まもなく取り消し'
}

/** お店が料理を渡す時刻。手配した後は、配達パートナーがお店に着く時刻。渡し終えた注文には出さない。 */
function handOver(order: DeliveryOrderSummary, nowMs: number): { at: string; left: string; soon: boolean } | null {
  const time = order.courier?.pickupAt ?? order.wantedAt
  if (!time || !['new', 'cooking', 'ready'].includes(order.status)) return null
  const minutes = Math.ceil((Date.parse(time) - nowMs) / 60000)
  if (!Number.isFinite(minutes)) return null
  return { at: formatClock(time), left: minutes >= 0 ? `あと${minutes}分` : `${-minutes}分すぎ`, soon: minutes <= 5 }
}

/** 1品だけで、足した物も無い注文は、最初から全部見えている。 */
const foldableOrder = (order: DeliveryOrderSummary) => (order.items?.length ?? 0) > 1 || Boolean(order.items?.some((item) => item.options?.length || item.note))

/** 注文ごとの料理を、全部見せる・しまう。 */
function DishesButton({ order, open, onToggle }: { order: DeliveryOrderSummary; open: boolean; onToggle: (id: string) => void }) {
  return <span className={styles.dishToggle}><Button size="compact" aria-expanded={open} aria-label={`注文${order.orderNumber}の料理を${open ? 'しまう' : '全部見る'}`} onClick={(event) => { event.stopPropagation(); onToggle(order.id) }}>{open ? 'しまう' : `全部見る（${order.items?.length ?? 0}品）`}</Button></span>
}
function Dishes({ order }: { order: DeliveryOrderSummary }) {
  return <span role="list" className={styles.dishes} aria-label={`注文${order.orderNumber}の料理`}>{(order.items ?? []).map((item, index) => <span role="listitem" key={`${item.name}-${index}`}><strong>{item.quantity}</strong><span>{item.name}{item.options?.map((option) => <small key={option.name}>＋ {option.name}{option.quantity > 1 ? ` ×${option.quantity}` : ''}</small>)}{item.note ? <small>{item.note}</small> : null}</span></span>)}</span>
}

/** スマホの幅の1件。表の横長をやめ、次にすること1つを大きく出す。 */
function orderCard(order: DeliveryOrderSummary, nowMs: number, busy: boolean, props: Pick<OrdersBoardProps, 'canManage' | 'uberOrderActionsEnabled' | 'onOpenOrder' | 'onAccept' | 'onReady' | 'onHandOver'> & { opened: boolean; onToggle: (id: string) => void }): MobileTableCard {
  const open = <Button size="compact" onClick={() => props.onOpenOrder(order.id)}>詳細を見る</Button>
  const locked = !props.canManage || Boolean(order.pendingResult) || (order.service === 'ubereats' && !props.uberOrderActionsEnabled)
  const next = locked ? null
    : order.courier?.stage === 'not_found' ? <Button size="compact" textTone="danger" onClick={() => props.onOpenOrder(order.id)}>確かめる</Button>
      : order.status === 'new' ? <Button size="compact" variant="primary" busy={busy} onClick={() => props.onAccept(order)}>受け付ける</Button>
        : order.status === 'cooking' ? <Button size="compact" textTone="accent" busy={busy} onClick={() => props.onReady(order)}>準備完了にする</Button>
          : order.status === 'ready' ? <Button size="compact" textTone="accent" busy={busy} onClick={() => props.onHandOver(order)}>受け渡し済みにする</Button> : null
  const give = order.service === 'line' ? handOver(order, nowMs) : null
  const note = order.status === 'new' && order.acceptBy ? acceptLeft(order.acceptBy, nowMs) : order.courier ? COURIER_WORDS[order.courier.stage].label : formatElapsed(order.receivedAt, nowMs)
  return {
    id: order.id,
    nameTitle: `${order.customer ? `${order.customer.name} 様・` : ''}注文${order.orderNumber}`,
    name: order.customer ? `${order.customer.name}　${formatYen(order.totalAmount)}` : `${formatOrderNumber(order.orderNumber)}　${formatYen(order.totalAmount)}`,
    status: order.pendingResult ? <PendingResultMark pending={order.pendingResult} /> : <StatusBadge tone={knownValue(STATUS_TONES, order.status, 'neutral')} size="delivery">{order.statusLabel || DASH}</StatusBadge>,
    summary: order.service === 'line' ? <span className={styles.dishCell}>{order.customer ? <span className={styles.muted}>{formatOrderNumber(order.orderNumber)}・{visitWord(order.customer.orderCount)}</span> : null}{give ? <span className={styles.handOver} data-soon={give.soon || undefined}>お渡し {give.at}<small>{give.left}</small></span> : null}{props.opened ? <Dishes order={order} /> : <span>{order.itemSummary || DASH}</span>}{foldableOrder(order) ? <DishesButton order={order} open={props.opened} onToggle={props.onToggle} /> : null}</span> : `${order.serviceLabel || knownValue(DELIVERY_SERVICE_LABELS, order.service, DASH)}・${order.itemSummary || DASH}`,
    metric: note,
    primaryAction: next ?? open,
    onSelect: () => props.onOpenOrder(order.id),
    onSelectLabel: `注文${order.orderNumber}の詳細`,
  }
}

function OrderRow({
  order,
  nowMs,
  busy,
  bulkBusy,
  canManage,
  uberOrderActionsEnabled,
  checked,
  selectable,
  selectionDisabledReason,
  showOrderStatus,
  opened,
  onToggle,
  onToggleSelect,
  onOpen,
  onAccept,
  onReject,
  onReady,
  onHandOver,
}: {
  order: DeliveryOrderSummary
  nowMs: number
  busy: boolean
  bulkBusy: boolean
  canManage: boolean
  uberOrderActionsEnabled: boolean
  /** まとめて受け付ける相手として選んでいるか。 */
  checked: boolean
  /** 新着だけ選べる（受け付けたあとの注文はまとめて受け付けられない）。 */
  selectable: boolean
  /** 店舗の照合ずれなどで選択操作を止めている理由。 */
  selectionDisabledReason?: string
  /** 確認待ち・送信中の印の下に、注文の段階を出すか。 */
  showOrderStatus: boolean
  /** 注文の料理を全部見せているか。 */
  opened: boolean
  onToggle: (id: string) => void
  onToggleSelect: (id: string, checked: boolean) => void
  onOpen: (id: string) => void
  onAccept: (order: DeliveryOrderSummary) => void
  onReject: (order: DeliveryOrderSummary) => void
  onReady: (order: DeliveryOrderSummary) => void
  onHandOver: (order: DeliveryOrderSummary) => void
}) {
  const preparing = order.service === 'ubereats' && !uberOrderActionsEnabled
  const pending = order.pendingResult ?? null
  /* 選べない理由。確認待ちの注文はまとめて受け付けから外す。 */
  const selectReason = selectionDisabledReason ?? (pending && order.status === 'new' ? pendingBlockReason(pending) : undefined)
  const [menuOpen, setMenuOpen] = useState(false)
  /* 行の右端：主な操作は1つだけボタン、残りは「…」（共通の ActionCell）。 */
  const direct = order.service === 'line'
  const give = direct ? handOver(order, nowMs) : null
  const openItem = { id: 'open', label: '詳細を見る', onSelect: () => onOpen(order.id) }
  return (
    <Tr selected={canManage && checked} data-table-layout="columns">
      {/* 閲覧のみの人には「選ぶ」を押せない形で置かずに列ごと出さない（★V8 2026-10-06）。 */}
      {canManage && !direct ? (
        <Td>
          <Checkbox
            aria-label={`注文${order.orderNumber}を選ぶ`}
            checked={checked}
            disabled={Boolean(selectionDisabledReason) || !selectable || busy || bulkBusy}
            title={selectReason}
            aria-description={selectReason}
            onCheckedChange={(next) => onToggleSelect(order.id, next)}
          />
        </Td>
      ) : null}
      <Td><span className={styles.dishToggle}>
        <Button
          variant="text" textTone="ink"
          size="inline"
          className={styles.orderNumberButton}
          aria-label={`注文${order.orderNumber}の詳細`}
          onClick={() => onOpen(order.id)}
        >
          {direct && order.customer ? <span className={styles.who}><strong>{order.customer.name}</strong><small>{formatOrderNumber(order.orderNumber)}・{visitWord(order.customer.orderCount)}</small></span> : formatOrderNumber(order.orderNumber)}
        </Button></span>
      </Td>
      {direct ? null : <Td>
        {/* サービス札（kDQHr `jrPce` ほか）は点なしの丸い札。状態札とは違い点を出さない。 */}
        <StatusBadge tone={knownValue(SERVICE_TONES, order.service, 'neutral')} size="compact" dot={false}>
          {order.serviceLabel || knownValue(DELIVERY_SERVICE_LABELS, order.service, 'サービスを確認できません')}
        </StatusBadge>
      </Td>}
      <Td grow>
        {direct ? <span className={styles.dishCell} data-row>{opened ? <Dishes order={order} /> : <TruncatedText value={order.itemSummary || DASH} />}{foldableOrder(order) ? <DishesButton order={order} open={opened} onToggle={onToggle} /> : null}</span> : <TruncatedText value={order.itemSummary || DASH} />}
      </Td>
      <Td align="right" data-list-number>
        <span className={styles.amount}>{formatYen(order.totalAmount)}</span>
      </Td>
      {/* 経過は狭い幅（白い板が 1100 未満）では畳む。急ぎ度の札が同じ知らせを持つ。 */}
      {direct ? <Td>{give ? <span className={styles.handOver} data-soon={give.soon || undefined}>{give.at}<small>{give.left}</small></span> : <span className={styles.muted}>{DASH}</span>}</Td> : <Td data-list-number collapseAt="narrow">
        <span className={styles.elapsed}>{formatElapsed(order.receivedAt, nowMs)}</span>
      </Td>}
      {direct ? null : <Td>
        {/* 一覧は印だけ。理由の文は幅を押し広げるので注文の詳細（hjdqV）で出す。 */}
        <span className={styles.urgencyCell} title={order.urgencyReason || undefined}>
          <UrgencyMark urgency={order.urgency} />
        </span>
      </Td>}
      {/* 確認待ち・送信中の間も、注文がいまどの段階かを2行目に残す（印だけだと新着か調理中か分からない）。「新着」のタブは全部が新着なので出さない。 */}
      {pending ? (
        <StatusCell primary={<PendingResultMark pending={pending} />}>
          {showOrderStatus ? <span className={styles.muted}>{order.statusLabel || DASH}</span> : null}
        </StatusCell>
      ) : order.status === 'new' && order.acceptBy ? (
        <StatusCell><span className={styles.directStatus}>
          <span><StatusBadge tone="info" size="delivery">{order.statusLabel || DASH}</StatusBadge></span>
          <span className={styles.muted}>{acceptLeft(order.acceptBy, nowMs)}</span>
        </span></StatusCell>
      ) : order.courier ? (
        <StatusCell><span className={styles.directStatus}>
          <span><StatusBadge tone={knownValue(STATUS_TONES, order.status, 'neutral')} size="delivery">{order.statusLabel || DASH}</StatusBadge></span>
          <span className={styles.muted} data-courier={order.courier.stage}>{COURIER_WORDS[order.courier.stage].label}{order.courier.stage === 'to_store' && order.courier.pickupAt ? `（${formatClock(order.courier.pickupAt)} 着）` : ''}</span>
        </span></StatusCell>
      ) : (
        <Td>
          <StatusBadge tone={knownValue(STATUS_TONES, order.status, 'neutral')} size="delivery">
            {order.statusLabel || DASH}
          </StatusBadge>
        </Td>
      )}
      <ActionCell>
        <span className={styles.rowActions}>
          {/* 確認待ちの間は、もう一度送る操作を出さない。詳細を開く入口だけにし、送信中は結果をまだ記録できないので言葉も分ける。 */}
          {pending ? (
            <>
              <Button
                size="compact" textTone="accent"
                aria-label={isPendingSending(pending) ? `注文${order.orderNumber}の詳細を見る` : `注文${order.orderNumber}の結果を確かめる`}
                onClick={() => onOpen(order.id)}
              >
                {isPendingSending(pending) ? '詳細を見る' : '結果を確かめる'}
              </Button>
              <RowMenu size="row" label={`注文${order.orderNumber}のその他の操作`} open={menuOpen} onOpenChange={setMenuOpen} items={[openItem]} />
            </>
          ) : order.status === 'new' && canManage ? (
            <>
              <Button
                variant="primary"
                size="compact"
                busy={busy}
                disabled={preparing || bulkBusy || Boolean(selectionDisabledReason)}
                title={preparing ? PREPARING_WORD : (selectionDisabledReason ?? (bulkBusy ? 'まとめて受け付けを実行中です' : undefined))}
                busyLabel="受付中"
                doneLabel="受付済"
                aria-label={`注文${order.orderNumber}を受け付ける`}
                onClick={() => onAccept(order)}
              >
                受け付ける
              </Button>
              <RowMenu
                size="row"
                label={`注文${order.orderNumber}のその他の操作`}
                open={menuOpen}
                onOpenChange={setMenuOpen}
                items={[openItem, { id: 'reject', label: '断る', disabled: busy || bulkBusy || preparing || Boolean(selectionDisabledReason), onSelect: () => onReject(order) }]}
              />
            </>
          ) : order.courier?.stage === 'not_found' ? (
            <>
              <Button size="compact" textTone="danger" aria-label={`注文${order.orderNumber}の配達を確かめる`} onClick={() => onOpen(order.id)}>確かめる</Button>
              <RowMenu size="row" label={`注文${order.orderNumber}のその他の操作`} open={menuOpen} onOpenChange={setMenuOpen} items={[openItem]} />
            </>
          ) : (order.status === 'cooking' || order.status === 'ready') && canManage ? (
            <>
              <Button
                size="compact"
                textTone="accent"
                busy={busy}
                disabled={preparing || bulkBusy || Boolean(selectionDisabledReason)}
                title={preparing ? PREPARING_WORD : (selectionDisabledReason ?? (bulkBusy ? 'まとめて受け付けを実行中です' : undefined))}
                busyLabel="変更中"
                doneLabel={order.status === 'cooking' ? '準備済' : '受渡済'}
                aria-label={order.status === 'cooking'
                  ? `注文${order.orderNumber}を準備完了にする`
                  : `注文${order.orderNumber}を受け渡し済みにする`}
                onClick={() => order.status === 'cooking' ? onReady(order) : onHandOver(order)}
              >
                {order.status === 'cooking' ? '準備完了にする' : '受け渡し済みにする'}
              </Button>
              <RowMenu
                size="row"
                label={`注文${order.orderNumber}のその他の操作`}
                open={menuOpen}
                onOpenChange={setMenuOpen}
                items={[openItem]}
              />
            </>
          ) : (
            <RowMenu
              size="row"
              label={`注文${order.orderNumber}のその他の操作`}
              open={menuOpen}
              onOpenChange={setMenuOpen}
              items={[openItem]}
            />
          )}
        </span>
      </ActionCell>
    </Tr>
  )
}

export interface OrdersBoardProps {
  data: DeliveryOrdersData
  uberConnectionStatus: DeliveryConnectionStatus | null
  /** 見せているページ（1から）と1ページの件数（10・20・50）。 */
  page: number
  perPage: number
  /** 送信中の注文（二重送信を防ぐため、その行のボタンだけ回す）。 */
  busyOrderId: string | null
  /** 受付の再開を送っているサービス。 */
  busyService: DeliveryService | null
  canManage: boolean
  uberOrderActionsEnabled: boolean
  intakeDisabledReason?: string
  intakeLockedReason?: string
  nowMs: number
  /** まとめて受け付ける相手として選んでいる注文の id。 */
  selected: string[]
  /** 全ページの選べる新着注文の総数（一括バーの「n件すべてを選択する」用）。 */
  totalSelectable?: number
  /** まとめて受け付けている間。 */
  bulkBusy: boolean
  /** 注文単位で送信中かどうか（照合ずれやタブ移動をまたいでも同じ注文の二重押しを塞ぐ）。 */
  isOrderBusy?: (orderId: string) => boolean
  /** 店舗の照合ずれなどで選択を止めている理由。 */
  selectionDisabledReason?: string
  onToggleSelect: (id: string, checked: boolean) => void
  onToggleSelectAll: (checked: boolean, pageOrders?: DeliveryOrderSummary[]) => void
  /** 一括バーから全ページの選べる新着注文をすべて選ぶ。 */
  onSelectAllOrders?: () => void
  /** 一括バーから全ページの選択を外す。 */
  onClearSelection?: () => void
  /** 選んだ新着注文をまとめて受け付ける。 */
  onBulkAccept: () => void
  onTab: (tab: DeliveryOrderTab) => void
  /** 数の帯の「…」をやめた行き先。注文履歴・売上（OzHLO）へは道具の段のボタンから行く。 */
  onOpenHistory: () => void
  onOpenOrder: (id: string) => void
  onAccept: (order: DeliveryOrderSummary) => void
  onReject: (order: DeliveryOrderSummary) => void
  onReady: (order: DeliveryOrderSummary) => void
  onHandOver: (order: DeliveryOrderSummary) => void
  onStopService: (service: DeliveryService) => void
  onResumeService: (service: DeliveryService) => void
  /** いま選んでいる店の受付の状態を読めているか。 */
  syncVisible?: boolean
  checkingService?: DeliveryService | null
  onCheckService?: (service: DeliveryService) => void
  /** 受け付けの状態を変えた後に読み直す。 */
  onReload?: () => void
  onPage: (page: number) => void
  onPerPage: (perPage: number) => void
}

export function DeliveryOverview({ data, uberConnectionStatus, intakeDisabledReason, intakeLockedReason, canManage, busyService, onStopService, onResumeService, syncVisible = false, checkingService = null, onCheckService, onReload = () => undefined, nowMs = 0 }: Pick<OrdersBoardProps, 'onReload' | 'syncVisible' | 'checkingService' | 'onCheckService' | 'uberConnectionStatus' | 'intakeDisabledReason' | 'intakeLockedReason' | 'canManage' | 'busyService' | 'onStopService' | 'onResumeService'> & { data: DeliveryOrdersData | null; nowMs?: number }) {
  const kpis = data?.kpis
  const direct = Boolean(data?.services.some(({ service }) => service === 'line'))
  const services: DeliveryServiceState[] = data?.services ?? (['ubereats', 'demaecan', 'rocketnow'] as DeliveryService[]).map(service => ({ service, label: DELIVERY_SERVICE_LABELS[service], connectionStatus: 'disconnected' as const, intakeStatus: 'open' as const, stopUntil: null, todayCount: Number.NaN, todayAmount: Number.NaN }))
  return <>
      <div className={styles.serviceRow} data-direct={direct || undefined}>
        {services.map((state) => (
          <ServiceCard
            unavailable={!data}
            nowMs={nowMs}
            syncVisible={syncVisible}
            key={state.service}
            intakeDisabledReason={intakeDisabledReason}
            intakeLockedReason={intakeLockedReason}
            state={state}
            uberConnectionStatus={uberConnectionStatus}
            canManage={canManage}
            busy={busyService === state.service}
            onStop={onStopService}
            onResume={onResumeService}
            onReload={onReload}
          />
        ))}
      </div>

      {data && syncVisible && onCheckService ? services.filter((state) => state.sync === 'needs_check').map((state) => (
        <IntakeCheckNotice
          key={state.service}
          state={state}
          nowMs={nowMs}
          canManage={canManage}
          disabledReason={intakeDisabledReason}
          checking={checkingService}
          onCheck={onCheckService}
        />
      )) : null}

      <KpiBand>
        <KpiCard
          presentation="cell"
          title={direct ? '注文' : '本日の注文'}
          icon={<ShoppingBag size={16} />}
          value={kpis?.todayCount ?? null}
          unit="件"
          badge={signedCount(kpis?.todayCountDelta, '件')}
          badgeTone="accent"
          detail={`受け渡し済み ${countText(kpis?.handedOverCount)}`}
        />
        <KpiCard
          presentation="cell"
          title={direct ? '売上' : '本日の売上'}
          icon={<Banknote size={16} />}
          value={kpis?.todaySales ?? null}
          unit=""
          valueText={formatYen(kpis?.todaySales)}
          badge={signedPercent(kpis?.todaySalesDeltaPercent)}
          badgeTone="accent"
          detail={`平均単価 ${formatYen(kpis?.averageAmount)}`}
        />
        <KpiCard
          presentation="cell"
          title={direct ? '急ぎ' : '急ぎ対応'}
          icon={<Zap size={16} />}
          value={kpis?.urgentCount ?? null}
          unit="件"
          badge={(kpis?.urgentCount ?? 0) > 0 ? '要対応' : undefined}
          badgeTone="danger"
          detail={direct ? 'お渡しが近い・手配できない' : '待ち時間と注文内容から自動判定'}
        />
        <KpiCard
          presentation="cell"
          title={direct ? '平均準備' : '平均準備時間'}
          icon={<Timer size={16} />}
          value={kpis?.averagePrepMinutes ?? null}
          unit="分"
          badge={signedCount(kpis?.averagePrepMinutesDelta, '分')}
          badgeTone="accent"
          detail="目標 15分以内"
        />
      </KpiBand>

  </>
}

export default function OrdersBoard({
  data,
  uberConnectionStatus,
  page,
  perPage,
  busyOrderId,
  busyService,
  canManage,
  uberOrderActionsEnabled,
  intakeDisabledReason,
  intakeLockedReason,
  nowMs,
  selected,
  totalSelectable,
  bulkBusy,
  isOrderBusy,
  selectionDisabledReason,
  onToggleSelect,
  onToggleSelectAll,
  onSelectAllOrders,
  onClearSelection,
  onBulkAccept,
  onTab,
  onOpenHistory,
  onOpenOrder,
  onAccept,
  onReject,
  onReady,
  onHandOver,
  onStopService,
  onResumeService,
  syncVisible,
  checkingService,
  onCheckService,
  onReload,
  onPage,
  onPerPage,
}: OrdersBoardProps) {
  const phone = useNarrowViewport(767)
  const direct = data.services.some(({ service }) => service === 'line')
  const [soundOn, setSoundOn] = useSoundOn()
  useOrderSound(data.orders, direct && soundOn)
  const [opened, setOpened] = useState<string[]>([])
  const toggle = (id: string) => setOpened((now) => now.includes(id) ? now.filter((item) => item !== id) : [...now, id])
  const total = data.tabCounts[data.tab]
  const safePerPage = Number.isFinite(perPage) && perPage >= 1 ? Math.trunc(perPage) : 20
  const pageCount = Math.max(1, Math.ceil(data.orders.length / safePerPage))
  const safePage = Number.isFinite(page) ? Math.trunc(page) : 1
  const currentPage = Math.max(1, Math.min(safePage, pageCount))
  const firstIndex = (currentPage - 1) * safePerPage
  const visible = data.orders.slice(firstIndex, firstIndex + safePerPage)
  /** 2品以上の注文だけ、料理を畳める。1品の注文は最初から全部見えている。 */
  const foldable = direct ? visible.filter((order) => foldableOrder(order)).map((order) => order.id) : []
  const allOpened = foldable.length > 0 && foldable.every((id) => opened.includes(id))
  /*
   * 「まとめて受け付ける」は新着だけを相手にする。
   * まとめ送りの口はWorkerに無いので、親が1件ずつ順に送る（絵の操作は変えない）。
   */
  const selectedSet = new Set(selected)
  const allSelectableIdSet = new Set(data.orders.filter(isBulkAcceptOrder).map((order) => order.id))
  const totalSelectedCount = selected.filter((id) => allSelectableIdSet.has(id)).length
  const pageSelectableOrders = visible.filter(isBulkAcceptOrder)
  const selectableIds = pageSelectableOrders.map((order) => order.id)
  const checkedCount = selectableIds.filter((id) => selectedSet.has(id)).length
  const allChecked = selectableIds.length > 0 && checkedCount === selectableIds.length
  const someChecked = (checkedCount > 0 && !allChecked) || (checkedCount === 0 && totalSelectedCount > 0)
  const tabs: TabItem[] = TAB_ORDER.map((tab) => ({
    id: `delivery-tab-${tab}`,
    label: TAB_LABELS[tab],
    count: data.tabCounts[tab],
    countTone: tab === 'new' && data.tabCounts.new > 0 ? ('warning' as const) : undefined,
    current: data.tab === tab,
    onClick: () => onTab(tab),
  }))

  return (
    <>
      <DeliveryOverview data={data} uberConnectionStatus={uberConnectionStatus} intakeDisabledReason={intakeDisabledReason} intakeLockedReason={intakeLockedReason} canManage={canManage} busyService={busyService} onStopService={onStopService} onResumeService={onResumeService} syncVisible={syncVisible} checkingService={checkingService} onCheckService={onCheckService} onReload={onReload} nowMs={nowMs} />

      {direct && !soundOn ? <Notice tone="warn" action={<Button size="compact" onClick={() => setSoundOn(true)}>音を鳴らす</Button>}>この端末では、新しい注文の音が鳴りません。</Notice> : null}

      <Tabs items={tabs} label="注文の状態" />

      <div className={direct ? styles.flushToolbar : undefined}><ListToolbar
        filters={(
          <><Button onClick={onOpenHistory}>
            <History size={16} aria-hidden="true" />
            注文履歴・売上
          </Button>
          {foldable.length > 0 ? <Button aria-pressed={allOpened} onClick={() => setOpened(allOpened ? [] : foldable)}>{allOpened ? '料理をしまう' : '料理を全部開く'}</Button> : null}
          {phone && data.orders.length > 10 ? <PageSizeSelect value={perPage} onChange={onPerPage} /> : null}</>
        )}
        trailing={phone ? undefined : <PageSizeSelect value={perPage} onChange={onPerPage} />}
      /></div>

      {phone && visible.length > 0 ? <MobileTableCards items={visible.map((order) => orderCard(order, nowMs, busyOrderId === order.id, { canManage, uberOrderActionsEnabled, onOpenOrder, onAccept, onReady, onHandOver, opened: opened.includes(order.id), onToggle: toggle }))} /> : <Card overflow="hidden" className={direct ? styles.directTable : undefined}><DataTable density="reviews" columnSizing="content" data-design="kDQHr" label="デリバリーの注文一覧"><thead>
        <TableHeadRow data-table-layout="columns">
          {canManage && !direct ? (
            <Th>
              <Checkbox
                aria-label="新着の注文をすべて選ぶ"
                checked={allChecked}
                indeterminate={someChecked}
                disabled={Boolean(selectionDisabledReason) || selectableIds.length === 0 || bulkBusy}
                title={selectionDisabledReason}
                aria-description={selectionDisabledReason}
                onCheckedChange={(checked) => onToggleSelectAll(checked, pageSelectableOrders)}
              />
            </Th>
          ) : null}
          <Th>{direct ? 'お客さま' : '注文番号'}</Th>
          {direct ? null : <Th>サービス</Th>}
          <Th grow>注文内容</Th>
          <Th align="right">金額</Th>
          {direct ? <Th>お渡し</Th> : <><Th collapseAt="narrow">経過</Th><Th>急ぎ度</Th></>}
          <Th>状態</Th>
          <Th><span className="sr-only">操作</span></Th>
        </TableHeadRow></thead><tbody>
        {visible.length === 0 ? (
          <TableStateRow
            colSpan={(canManage ? COLUMN_COUNT : COLUMN_COUNT_VIEW_ONLY) - (direct ? canManage ? 3 : 2 : 0)}
            kind="empty"
            title={data.tab === 'all' ? '注文はまだありません' : 'この状態の注文はありません'}
            description="新しい注文が届くと、ここに表示されます。"
          />
        ) : (
          visible.map((order) => (
            <OrderRow
              key={order.id}
              order={order}
              nowMs={nowMs}
              busy={busyOrderId === order.id || Boolean(isOrderBusy?.(order.id))}
              bulkBusy={bulkBusy}
              canManage={canManage}
              uberOrderActionsEnabled={uberOrderActionsEnabled}
              checked={selectedSet.has(order.id)}
              selectable={canManage && isBulkAcceptOrder(order)}
              selectionDisabledReason={selectionDisabledReason}
              showOrderStatus={data.tab !== 'new'}
              opened={opened.includes(order.id)}
              onToggle={toggle}
              onToggleSelect={onToggleSelect}
              onOpen={onOpenOrder}
              onAccept={onAccept}
              onReject={onReject}
              onReady={onReady}
              onHandOver={onHandOver}
            />
          ))
        )}
      </tbody></DataTable></Card>}

      {/* 閲覧のみの人は選べないので、まとめての帯は出さない。選んだ数の帯は共通の一括バー。 */}
      {canManage && !direct ? (
        <BulkBar
          runner={moneyDeferredRunner('delivery-accept')}
          count={totalSelectedCount}
          total={totalSelectable ?? allSelectableIdSet.size}
          onSelectAll={bulkBusy ? undefined : onSelectAllOrders}
          unit="件"
          onClear={() => {
            if (bulkBusy) return
            if (onClearSelection) onClearSelection()
            else onToggleSelectAll(false, pageSelectableOrders)
          }}
        >
          <Button variant="primary" busy={bulkBusy} busyLabel="受付中…" disabled={bulkBusy || busyOrderId !== null} onClick={onBulkAccept}>
            まとめて受け付ける
          </Button>
        </BulkBar>
      ) : null}

      {data.orders.length > 0 ? (
        <Pagination
          page={currentPage}
          pageCount={pageCount}
          onPageChange={onPage}
          summary={`${countText(total)}中 ${firstIndex + 1}〜${firstIndex + visible.length}件を表示`}
        />
      ) : null}
    </>
  )
}
