'use client'

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject, type ReactNode } from 'react'
import { bulkFailureReason } from '@/components/shared/bulk-run-dialog'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { DetailContent, DetailField, DetailSection } from '@/components/shared/detail-content'
import Notice, { type NoticeTone } from '@/components/shared/notice'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { notifyToast } from '@/components/shared/toast'
import { ApiError } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import {
  restaurantDeliveryApi,
  type DeliveryOrderSummary,
  type DeliveryOrderTab,
  type DeliveryOrdersData,
} from '@/lib/restaurant-delivery-api'
import { formatOrderNumber, formatYen } from './format'
import { isAlreadyPendingError, pendingBlockReason, PENDING_EXCLUDED_REASON, PENDING_SENDING_REASON, isPendingSending } from './pending-result'

export interface DeliveryNoticeState {
  tone: NoticeTone
  heading?: ReactNode
  text: ReactNode
}

export interface SelectedOrderSnapshot {
  id: string
  orderNumber: string
  totalAmount: number | null
  version: number | null
}

interface BulkAcceptConfirmState {
  ticket: object
  scopeGen: number
  storeGen: number
  accountId: string
  storeId: string
  storeName: string
  initialTargets: SelectedOrderSnapshot[]
  executingTargets: SelectedOrderSnapshot[] | null
}

interface OrderOutcomeItem {
  id: string
  orderNumber: string
}

interface OrderReasonItem extends OrderOutcomeItem {
  reason: string
}

interface UnconfirmedOrderItem extends OrderReasonItem {
  guidance: string
}

interface BulkAcceptResult {
  succeeded: OrderOutcomeItem[]
  failed: OrderReasonItem[]
  unconfirmed: UnconfirmedOrderItem[]
  /** 確認待ちのため、送らずに除いた注文。 */
  excluded: OrderReasonItem[]
  notRun: OrderOutcomeItem[]
  /** 前の実行から引き継いだ、まだ確認できない注文。 */
  carried: UnconfirmedOrderItem[]
  stopReason: string
  reloadFailed: boolean
}

type ServerDeliveryOutcome = 'failed' | 'unknown' | 'in_progress'

/*
 * 「どの店のどの注文をいま送っている最中か」と「未閉鎖のまとめて受け付け結果」を1か所で持つ共有台帳。
 * 画面を一度離れたり店舗の照合がずれて storeId が null になった間も失われず、
 * 行のボタン・詳細窓・まとめて受け付けのどこからも返事待ちの注文を二重に送らせない。
 */
interface InFlightOrderEntry {
  token: symbol
  accountId: string
  storeId: string | null
  orderId: string
  source: 'bulk' | 'single'
}

interface ActiveBulkRunEntry {
  token: symbol
  accountId: string
  storeId: string
}

let runtimeVersion = 0
const runtimeListeners = new Set<() => void>()
const inFlightOrdersMap = new Map<symbol, InFlightOrderEntry>()
const activeBulkRunsMap = new Map<symbol, ActiveBulkRunEntry>()
const persistedBulkNoticesMap = new Map<string, { result: BulkAcceptResult; notice: DeliveryNoticeState }>()

function emitRuntimeChange(): void {
  runtimeVersion += 1
  for (const listener of runtimeListeners) listener()
}

function subscribeRuntime(listener: () => void): () => void {
  runtimeListeners.add(listener)
  return () => {
    runtimeListeners.delete(listener)
  }
}

function getRuntimeSnapshot(): number {
  return runtimeVersion
}

export function claimDeliveryOrderInFlight(entry: Omit<InFlightOrderEntry, 'token'>): symbol {
  const token = Symbol('delivery-order-inflight')
  inFlightOrdersMap.set(token, { ...entry, token })
  emitRuntimeChange()
  return token
}

export function releaseDeliveryOrderInFlight(token: symbol): void {
  if (inFlightOrdersMap.delete(token)) {
    emitRuntimeChange()
  }
}

function claimBulkRun(accountId: string, storeId: string): symbol {
  const token = Symbol('delivery-bulk-run')
  activeBulkRunsMap.set(token, { token, accountId, storeId })
  emitRuntimeChange()
  return token
}

function releaseBulkRun(token: symbol): void {
  if (activeBulkRunsMap.delete(token)) {
    emitRuntimeChange()
  }
}

export function isDeliveryOrderInFlight(orderId: string, accountId?: string | null): boolean {
  for (const entry of inFlightOrdersMap.values()) {
    if (entry.orderId === orderId && (!accountId || entry.accountId === accountId)) {
      return true
    }
  }
  return false
}

export function isDeliveryBulkRunningForView(accountId: string | null, storeId: string | null): boolean {
  if (!accountId) return false
  for (const run of activeBulkRunsMap.values()) {
    if (run.accountId !== accountId) continue
    /* 店舗IDが未確定・照合ずれ（null）の間は、同じアカウントで1つでも実行中なら実行中とみなして二重送信を塞ぐ。 */
    if (storeId === null || run.storeId === storeId) return true
  }
  return false
}

function hasAnySingleInFlightForStore(accountId: string, storeId: string): boolean {
  for (const entry of inFlightOrdersMap.values()) {
    if (entry.accountId !== accountId) continue
    if (entry.storeId === null || entry.storeId === storeId) return true
  }
  return false
}

/** 前の確認できない注文は、今回の結果が出た物を除いて引き継ぐ（確認待ちで除いただけの物は、まだ決まっていないので残す）。本人が閉じるか結果が決まるまで消さない。 */
function setPersistedDeliveryBulkResult(accountId: string, result: BulkAcceptResult): void {
  const before = persistedBulkNoticesMap.get(accountId)?.result
  const settledIds = new Set([...result.succeeded, ...result.failed, ...result.unconfirmed].map((item) => item.id))
  const carried = before ? [...before.carried, ...before.unconfirmed].filter((item) => !settledIds.has(item.id)) : []
  const merged = { ...result, carried }
  persistedBulkNoticesMap.set(accountId, { result: merged, notice: buildResultNotice(merged).notice })
  emitRuntimeChange()
}

/** 結果が決まった注文を、残してある帯の「確認できない」から外す。伝える事が無くなれば帯も消す。 */
export function resolvePersistedUnconfirmedOrder(accountId: string, orderId: string): void {
  const before = persistedBulkNoticesMap.get(accountId)?.result
  if (!before || ![...before.carried, ...before.unconfirmed, ...before.excluded].some((item) => item.id === orderId)) return
  const next = {
    ...before,
    carried: before.carried.filter((item) => item.id !== orderId),
    unconfirmed: before.unconfirmed.filter((item) => item.id !== orderId),
    excluded: before.excluded.filter((item) => item.id !== orderId),
  }
  const built = buildResultNotice(next)
  if (built.hasNonSuccess || next.reloadFailed) persistedBulkNoticesMap.set(accountId, { result: next, notice: built.notice })
  else persistedBulkNoticesMap.delete(accountId)
  emitRuntimeChange()
}

export function hasPersistedUnconfirmedDeliveryBulkNotice(accountId: string | null): boolean {
  if (!accountId) return false
  const result = persistedBulkNoticesMap.get(accountId)?.result
  return Boolean(result && result.unconfirmed.length + result.excluded.length + result.carried.length > 0)
}

export function clearPersistedDeliveryBulkNotice(accountId: string | null): void {
  if (!accountId) return
  if (persistedBulkNoticesMap.delete(accountId)) {
    emitRuntimeChange()
  }
}

export function resetDeliveryBulkRuntimeForTest(): void {
  inFlightOrdersMap.clear()
  activeBulkRunsMap.clear()
  persistedBulkNoticesMap.clear()
  emitRuntimeChange()
}

export function usePersistedDeliveryBulkNotice(accountId: string | null): DeliveryNoticeState | null {
  useSyncExternalStore(subscribeRuntime, getRuntimeSnapshot, getRuntimeSnapshot)
  if (!accountId) return null
  return persistedBulkNoticesMap.get(accountId)?.notice ?? null
}

const EMPTY_ORDERS: DeliveryOrderSummary[] = []

/** 1件あたりの受付API待ち上限（30秒の自動更新より長く取り、応答が返らない時だけ打ち切る）。 */
export const BULK_ACCEPT_TIMEOUT_MS = 35_000
const ORDER_DETAIL_CHECK_TIMEOUT_MS = 5_000

export const STORE_MISMATCH_SELECTION_REASON = '店舗の情報を確かめられません。読み直してください'
const UNCONFIRMED_SERVICE_GUIDANCE = 'サービス側の画面で状態を確かめてください。'
const IN_PROGRESS_GUIDANCE = '少し待ってから状態を確かめてください。'

const KNOWN_FAILED_CODE_MESSAGES: Record<string, string> = {
  delivery_rejected: 'サービス側で受け付けられませんでした。注文の状態を確かめてください',
  delivery_not_configured: 'このサービスとの連携設定が未完了です。連携を設定してから操作してください',
  delivery_send_disabled: 'この環境では各サービスへの送信が止まっています。設定を確認してください',
  delivery_authentication_failed: 'サービス側の認証に失敗しました。連携の設定を確認してください',
  delivery_rate_limited: 'サービス側の回数制限に達しました。少し待ってから操作してください',
  delivery_action_unsupported: 'この操作は現在の連携では利用できません。サービス側の画面で操作してください',
  delivery_operation_failed: 'この操作は完了していません。サービス側の注文状態と連携設定を確認してください',
  delivery_order_conflict: '注文の状態が変わりました。内容を確かめて選び直してください',
}

class BulkAcceptTimeoutError extends Error {
  constructor() {
    super('BULK_ACCEPT_TIMEOUT')
    this.name = 'BulkAcceptTimeoutError'
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new BulkAcceptTimeoutError())
    }, ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

/** まとめて受け付けの対象になれる注文（新着かつ Uber Eats 以外で、確認待ちではない）。 */
export function isBulkAcceptOrder(order: DeliveryOrderSummary): boolean {
  return order.status === 'new' && order.service !== 'ubereats' && !order.pendingResult
}

function isAcceptedOrderStatus(status: string | undefined): boolean {
  return status === 'cooking' || status === 'ready' || status === 'handed_over'
}

function captureOrderSnapshot(order: DeliveryOrderSummary): SelectedOrderSnapshot {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    totalAmount: typeof order.totalAmount === 'number' && Number.isFinite(order.totalAmount)
      ? order.totalAmount
      : null,
    version: typeof order.version === 'number' && Number.isSafeInteger(order.version) && order.version >= 1
      ? order.version
      : null,
  }
}

function formatOrderWithAmount(target: Pick<SelectedOrderSnapshot, 'orderNumber' | 'totalAmount'>): string {
  const num = formatOrderNumber(target.orderNumber)
  return target.totalAmount !== null ? `${num}（${formatYen(target.totalAmount)}）` : num
}

function normalizeOperatorReason(reason: string): string {
  return reason
    .replace(/画面を開き直してください。?/g, '内容を確かめて選び直してください')
    .replace(/少し待ってからやり直してください。?/g, '少し待ってから操作してください')
}

function extractExplicitOutcome(err: unknown): ServerDeliveryOutcome | null {
  if (!err || typeof err !== 'object') return null
  const direct = (err as { outcome?: unknown }).outcome
  if (direct === 'failed' || direct === 'unknown' || direct === 'in_progress') return direct
  const data = (err as { data?: unknown }).data
  if (data && typeof data === 'object') {
    const nested = (data as { outcome?: unknown }).outcome
    if (nested === 'failed' || nested === 'unknown' || nested === 'in_progress') return nested
  }
  return null
}

function classifyAcceptError(
  err: unknown,
):
  | { kind: 'failed'; reason: string }
  | { kind: 'excluded'; reason: string }
  | { kind: 'unconfirmed'; stopBatch: boolean; reason: string; guidance: string } {
  if (err instanceof BulkAcceptTimeoutError) {
    return {
      kind: 'unconfirmed',
      stopBatch: true,
      reason: '応答が時間内に返りませんでした',
      guidance: UNCONFIRMED_SERVICE_GUIDANCE,
    }
  }

  /* 前からの確認待ちで、サーバーは今回送っていない。この1件だけ除き、残りは続ける。 */
  if (isAlreadyPendingError(err)) return { kind: 'excluded', reason: PENDING_EXCLUDED_REASON }

  const explicitOutcome = extractExplicitOutcome(err)
  if (explicitOutcome === 'in_progress' || (err instanceof ApiError && err.code === 'delivery_order_in_progress')) {
    return {
      kind: 'unconfirmed',
      stopBatch: false,
      reason: 'ほかの端末がこの注文を送信中です',
      guidance: IN_PROGRESS_GUIDANCE,
    }
  }

  if (explicitOutcome === 'unknown') {
    const reason = err instanceof ApiError && (err.code === 'delivery_timeout' || err.status === 504)
      ? 'サービスへの送信が時間内に終わりませんでした'
      : '送信結果を確認できませんでした'
    return {
      kind: 'unconfirmed',
      stopBatch: true,
      reason,
      guidance: UNCONFIRMED_SERVICE_GUIDANCE,
    }
  }

  if (err instanceof ApiError) {
    if (explicitOutcome !== 'failed') {
      if (err.code === 'delivery_timeout' || err.status === 504) {
        return {
          kind: 'unconfirmed',
          stopBatch: true,
          reason: 'サービスへの送信が時間内に終わりませんでした',
          guidance: UNCONFIRMED_SERVICE_GUIDANCE,
        }
      }
      if (err.code === 'delivery_result_unknown') {
        return {
          kind: 'unconfirmed',
          stopBatch: true,
          reason: '送信結果を確認できませんでした',
          guidance: UNCONFIRMED_SERVICE_GUIDANCE,
        }
      }
      const isKnownFailedCode = Boolean(
        err.code && Object.prototype.hasOwnProperty.call(KNOWN_FAILED_CODE_MESSAGES, err.code),
      )
      if (!isKnownFailedCode && (err.code === 'delivery_temporary_failure' || err.status >= 500)) {
        return {
          kind: 'unconfirmed',
          stopBatch: true,
          reason: 'サーバーまたは連携先から応答を得られませんでした',
          guidance: UNCONFIRMED_SERVICE_GUIDANCE,
        }
      }
    }

    const codeFallback = (err.code && KNOWN_FAILED_CODE_MESSAGES[err.code]) || undefined
    if (err.status === 409) {
      const detail = bulkFailureReason(err, codeFallback ?? 'ほかの端末で先に変更されました。内容を確かめて選び直してください')
      return { kind: 'failed', reason: normalizeOperatorReason(detail) }
    }
    const extracted = bulkFailureReason(err, '')
    const chosen = extracted || codeFallback || '注文を受け付けられませんでした'
    return { kind: 'failed', reason: normalizeOperatorReason(chosen) }
  }

  return {
    kind: 'unconfirmed',
    stopBatch: true,
    reason: '通信が途切れたため結果を確認できませんでした',
    guidance: UNCONFIRMED_SERVICE_GUIDANCE,
  }
}

function buildFourCategorySummaryHeading(
  counts: { succeeded: number; failed: number; unconfirmed: number; notRun: number },
  storeLabel?: string,
): string {
  const prefix = storeLabel ? `【${storeLabel}】` : ''
  return `${prefix}まとめて受け付けの結果：受け付け済み ${formatNumber(counts.succeeded)}件 ／ 受け付けられなかった注文 ${formatNumber(counts.failed)}件 ／ 受け付けたか確認できない注文 ${formatNumber(counts.unconfirmed)}件 ／ 送っていない注文 ${formatNumber(counts.notRun)}件`
}

function buildFourCategoryLines({
  succeeded,
  failed,
  unconfirmed,
  excluded,
  notRun,
  carried,
  stopReason,
  reloadFailed,
}: BulkAcceptResult): string[] {
  const lines: string[] = []
  if (succeeded.length > 0) {
    lines.push(`・受け付け済み（${formatNumber(succeeded.length)}件）：${succeeded.map((item) => formatOrderNumber(item.orderNumber)).join('、')}`)
  }
  for (const item of unconfirmed) {
    lines.push(`・受け付けたか確認できない注文 ${formatOrderNumber(item.orderNumber)}：${item.reason}。${item.guidance}`)
  }
  for (const reason of new Set(excluded.map((item) => item.reason))) {
    const items = excluded.filter((item) => item.reason === reason)
    lines.push(`・確認待ちのため除いた注文（${formatNumber(items.length)}件）：${items.map((item) => formatOrderNumber(item.orderNumber)).join('、')}。${reason}`)
  }
  for (const item of failed) {
    lines.push(`・受け付けられなかった注文 ${formatOrderNumber(item.orderNumber)}：${item.reason}`)
  }
  if (notRun.length > 0) {
    lines.push(`・送っていない注文（${formatNumber(notRun.length)}件）：${notRun.map((item) => formatOrderNumber(item.orderNumber)).join('、')}（${stopReason}）`)
  }
  for (const item of carried.filter(({ id }) => !excluded.some((other) => other.id === id))) {
    lines.push(`・前の受け付けで確認できない注文 ${formatOrderNumber(item.orderNumber)}：${item.reason}。${item.guidance}`)
  }
  if (reloadFailed) {
    lines.push('・一覧を最新の状態に読み直せませんでした。画面を読み直して状態を確かめてください。')
  }
  return lines
}

function buildResultNotice({
  succeeded,
  failed,
  unconfirmed,
  excluded,
  notRun,
  carried,
  stopReason,
  reloadFailed,
}: BulkAcceptResult): { notice: DeliveryNoticeState; hasNonSuccess: boolean; summaryText: (storeLabel?: string) => string } {
  const hasNonSuccess = failed.length > 0 || unconfirmed.length > 0 || excluded.length > 0 || notRun.length > 0 || carried.length > 0
  if (!hasNonSuccess) {
    if (reloadFailed) {
      const heading = `${formatNumber(succeeded.length)}件の注文を受け付けました。`
      const detail = '一覧を最新の状態に読み直せませんでした。画面を読み直して状態を確かめてください。'
      return {
        hasNonSuccess: false,
        notice: { tone: 'warn', heading, text: detail },
        summaryText: (storeLabel) => `${storeLabel ? `【${storeLabel}】` : ''}${heading} ${detail}`,
      }
    }
    const text = `${formatNumber(succeeded.length)}件の注文を受け付けました。`
    return {
      hasNonSuccess: false,
      notice: { tone: 'success', text },
      summaryText: (storeLabel) => `${storeLabel ? `【${storeLabel}】` : ''}${text}`,
    }
  }

  const counts = {
    succeeded: succeeded.length,
    failed: failed.length,
    unconfirmed: unconfirmed.length,
    notRun: notRun.length + excluded.length,
  }
  /* 今回の分が全部受け付けられていて、残るのは前の実行の注文だけの時は、今回の結果を短く出す。 */
  const onlyCarried = counts.succeeded > 0 && counts.failed + counts.unconfirmed + counts.notRun === 0
  const headingFor = (storeLabel?: string) => onlyCarried
    ? `${storeLabel ? `【${storeLabel}】` : ''}${formatNumber(succeeded.length)}件の注文を受け付けました。`
    : buildFourCategorySummaryHeading(counts, storeLabel)
  const heading = headingFor()
  const lines = buildFourCategoryLines({
    succeeded,
    failed,
    unconfirmed,
    excluded,
    notRun,
    carried,
    stopReason,
    reloadFailed,
  })
  const noticeTone: NoticeTone = succeeded.length > 0
    ? 'warn'
    : (failed.length > 0 || unconfirmed.length > 0 ? 'danger' : (excluded.length > 0 || carried.length > 0 ? 'warn' : 'info'))
  return {
    hasNonSuccess: true,
    notice: {
      tone: noticeTone,
      heading,
      text: (
        <>
          {lines.map((line, idx) => (
            <Fragment key={`${idx}-${line}`}>
              {idx > 0 ? <br /> : null}
              <span>{line}</span>
            </Fragment>
          ))}
        </>
      ),
    },
    summaryText: (storeLabel) => [headingFor(storeLabel), ...lines].join(' '),
  }
}

export function useDeliveryBulkAccept({
  selectedAccountId,
  data,
  dataAccountId,
  resolvedStore,
  latestLoadedRef,
  canManage,
  view,
  tab,
  page,
  perPage,
  busyOrderId,
  loadOrders,
  setNotice,
}: {
  selectedAccountId: string | null
  data: DeliveryOrdersData | null
  dataAccountId: string | null
  /** 画面上の店舗選択と注文一覧の店舗IDが一致した店舗。不一致・未読込のときは null。 */
  resolvedStore: { id: string; name: string } | null
  latestLoadedRef: MutableRefObject<{ accountId: string; data: DeliveryOrdersData } | null>
  canManage: boolean
  view: string
  tab: DeliveryOrderTab
  page: number
  perPage: number
  busyOrderId: string | null
  loadOrders: (silent?: boolean) => Promise<DeliveryOrdersData | null>
  setNotice: (notice: DeliveryNoticeState | null) => void
}) {
  useSyncExternalStore(subscribeRuntime, getRuntimeSnapshot, getRuntimeSnapshot)

  const currentData = dataAccountId === selectedAccountId && resolvedStore && data?.store.id === resolvedStore.id
    ? data
    : null
  const storeId = resolvedStore?.id ?? null
  const storeName = resolvedStore?.name ?? ''
  const currentOrders = currentData?.orders ?? EMPTY_ORDERS
  const storeMismatch = dataAccountId === selectedAccountId && data !== null && !currentData
  const selectionDisabledReason = canManage && storeMismatch
    ? STORE_MISMATCH_SELECTION_REASON
    : undefined

  const allSelectableOrders = useMemo(
    () => currentOrders.filter(isBulkAcceptOrder),
    [currentOrders],
  )
  const [extraPageOrders, setExtraPageOrders] = useState<DeliveryOrderSummary[]>([])
  const knownSelectableOrders = useMemo(() => {
    if (extraPageOrders.length === 0) return allSelectableOrders
    const byId = new Map(allSelectableOrders.map((item) => [item.id, item]))
    for (const item of extraPageOrders) {
      if (!byId.has(item.id) && isBulkAcceptOrder(item)) byId.set(item.id, item)
    }
    return [...byId.values()]
  }, [allSelectableOrders, extraPageOrders])
  const selectableIdSet = useMemo(
    () => new Set(knownSelectableOrders.map((item) => item.id)),
    [knownSelectableOrders],
  )
  const totalSelectableCount = typeof currentData?.selectableCount === 'number'
    ? Math.max(currentData.selectableCount, allSelectableOrders.length)
    : knownSelectableOrders.length

  const [selectedOrders, setSelectedOrders] = useState<SelectedOrderSnapshot[]>([])
  const bulkBusy = isDeliveryBulkRunningForView(selectedAccountId, storeId)

  const [confirmState, setConfirmState] = useState<BulkAcceptConfirmState | null>(null)
  const confirmTicketRef = useRef<object | null>(null)

  /*
   * 店舗・画面条件の通し番号。
   * 店舗や照合状態が切り替わるたびに番号を進めることで、同一IDへ戻った場合でも中断扱いを維持し、
   * 残りの送信や確認窓の自動再表示を防ぐ。
   */
  const storeGenRef = useRef(0)
  const scopeGenRef = useRef(0)
  const prevScopeSnapshotRef = useRef({
    selectedAccountId,
    lastKnownStoreId: storeId,
    storeMismatch,
    canManage,
    view,
    tab,
    page,
    perPage,
  })

  const mountedRef = useRef(false)
  const liveRef = useRef({
    selectedAccountId,
    storeId,
    storeMismatch,
    canManage,
    view,
    tab,
    currentData,
    busyOrderId,
    loadOrders,
    setNotice,
  })
  liveRef.current = {
    selectedAccountId,
    storeId,
    storeMismatch,
    canManage,
    view,
    tab,
    currentData,
    busyOrderId,
    loadOrders,
    setNotice,
  }

  /* レンダー時点で通し番号を即座に進め、非同期の継続処理が古い条件を誤って通さないようにする。 */
  const prevSnap = prevScopeSnapshotRef.current
  const accountChangedNow = !Object.is(prevSnap.selectedAccountId, selectedAccountId)
  const distinctStoreIdNow = prevSnap.lastKnownStoreId !== null && storeId !== null && prevSnap.lastKnownStoreId !== storeId
  const mismatchEnteredNow = !prevSnap.storeMismatch && storeMismatch
  const storeChangedNow = accountChangedNow || distinctStoreIdNow || mismatchEnteredNow
  const scopeChangedNow = storeChangedNow
    || (!Object.is(prevSnap.storeMismatch, storeMismatch))
    || !Object.is(prevSnap.canManage, canManage)
    || !Object.is(prevSnap.view, view)
    || !Object.is(prevSnap.tab, tab)
    || !Object.is(prevSnap.page, page)
    || !Object.is(prevSnap.perPage, perPage)
  if (storeChangedNow) {
    storeGenRef.current += 1
  }
  if (scopeChangedNow) {
    scopeGenRef.current += 1
  }
  prevScopeSnapshotRef.current = {
    selectedAccountId,
    lastKnownStoreId: accountChangedNow ? storeId : (storeId ?? (storeMismatch ? null : prevSnap.lastKnownStoreId)),
    storeMismatch,
    canManage,
    view,
    tab,
    page,
    perPage,
  }
  const currentScopeGen = scopeGenRef.current

  useLayoutEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const isCurrentStoreBusy = useCallback((): boolean => (
    isDeliveryBulkRunningForView(liveRef.current.selectedAccountId, liveRef.current.storeId)
  ), [])

  const isOrderBusy = useCallback((orderId: string): boolean => (
    isDeliveryOrderInFlight(orderId, liveRef.current.selectedAccountId)
  ), [])

  /* 条件・ページ・タブ・権限・店舗の通し番号が変わったら確認窓の札と選択を消す。 */
  const lastClearedScopeGenRef = useRef(currentScopeGen)
  useEffect(() => {
    if (lastClearedScopeGenRef.current === currentScopeGen) return
    lastClearedScopeGenRef.current = currentScopeGen
    confirmTicketRef.current = null
    setConfirmState(null)
    setSelectedOrders([])
    setExtraPageOrders([])
  }, [currentScopeGen])

  /*
   * 読み直しで一覧から消えた注文や新着でなくなった注文は、窓を開いていない間は選択から外し、帯の数と送る数をそろえる。
   * まだ新着のまま残っている注文は、選んだ時点の番号と版（version）を上書きせずそのまま保つ。
   */
  useEffect(() => {
    if (!currentData || confirmState || isDeliveryBulkRunningForView(selectedAccountId, storeId)) return
    const currentPageIds = new Set(currentData.orders.map((item) => item.id))
    const currentSelectableIds = new Set(currentData.orders.filter(isBulkAcceptOrder).map((item) => item.id))
    setSelectedOrders((prev) => {
      if (prev.length === 0) return prev
      const next = prev.filter((item) =>
        currentPageIds.has(item.id)
          ? currentSelectableIds.has(item.id)
          : extraPageOrders.some((extra) => extra.id === item.id && isBulkAcceptOrder(extra)),
      )
      return next.length === prev.length ? prev : next
    })
  }, [currentData, confirmState, selectedAccountId, storeId, extraPageOrders])

  const effectiveSelected = useMemo(
    () => (canManage && currentData ? selectedOrders.filter((item) => selectableIdSet.has(item.id)) : []),
    [canManage, currentData, selectedOrders, selectableIdSet],
  )
  const selectedIds = useMemo(
    () => effectiveSelected.map((item) => item.id),
    [effectiveSelected],
  )

  const toggleSelectOne = useCallback((id: string, checked: boolean) => {
    if (!canManage || !currentData || isDeliveryBulkRunningForView(selectedAccountId, storeId) || isDeliveryOrderInFlight(id, selectedAccountId)) return
    setSelectedOrders((prev) => {
      if (!checked) {
        const next = prev.filter((item) => item.id !== id)
        return next.length === prev.length ? prev : next
      }
      if (prev.some((item) => item.id === id)) return prev
      const found = currentData.orders.find((item) => item.id === id && isBulkAcceptOrder(item))
      if (!found) return prev
      return [...prev, captureOrderSnapshot(found)]
    })
  }, [canManage, currentData, selectedAccountId, storeId])

  /* 見出しのチェックは今のページの新着だけを選ぶ（既存の選択済み注文の版は上書きしない）。 */
  const toggleSelectPage = useCallback((checked: boolean, pageOrders?: readonly DeliveryOrderSummary[]) => {
    if (!canManage || !currentData || isDeliveryBulkRunningForView(selectedAccountId, storeId)) return
    const safePerPage = Number.isFinite(perPage) && perPage >= 1 ? Math.trunc(perPage) : 20
    const pageCount = Math.max(1, Math.ceil(currentData.orders.length / safePerPage))
    const safePage = Number.isFinite(page) ? Math.trunc(page) : 1
    const currentPage = Math.max(1, Math.min(safePage, pageCount))
    const firstIndex = (currentPage - 1) * safePerPage
    const slice = pageOrders ?? currentData.orders.slice(firstIndex, firstIndex + safePerPage)
    const selectableOnPage = slice.filter((item) => isBulkAcceptOrder(item) && !isDeliveryOrderInFlight(item.id, selectedAccountId))
    const pageIdSet = new Set(selectableOnPage.map((item) => item.id))
    setSelectedOrders((prev) => {
      if (!checked) {
        const next = prev.filter((item) => !pageIdSet.has(item.id))
        return next.length === prev.length ? prev : next
      }
      const existingIds = new Set(prev.map((item) => item.id))
      const additions = selectableOnPage
        .filter((item) => !existingIds.has(item.id))
        .map(captureOrderSnapshot)
      return additions.length === 0 ? prev : [...prev, ...additions]
    })
  }, [canManage, currentData, selectedAccountId, storeId, page, perPage])

  /* 全ページの新着注文を一括バーから選ぶ（既に選んでいた注文の版はそのまま保つ）。 */
  const selectAllAcrossPages = useCallback(async () => {
    if (!canManage || !currentData || !selectedAccountId || isDeliveryBulkRunningForView(selectedAccountId, storeId)) return
    const scopeAtStart = scopeGenRef.current
    const gathered = [...currentData.orders]
    const totalOrders = typeof currentData.total === 'number' ? currentData.total : gathered.length
    if (totalOrders > gathered.length) {
      const seen = new Set(gathered.map((item) => item.id))
      let nextOffset = 0
      const batchLimit = 200
      while (nextOffset < totalOrders && gathered.length < 5000) {
        const res = await restaurantDeliveryApi.orders(selectedAccountId, {
          tab,
          limit: batchLimit,
          ...(nextOffset > 0 ? { offset: nextOffset } : {}),
        }).catch(() => null)
        if (!res || scopeGenRef.current !== scopeAtStart || !mountedRef.current) return
        if (res.orders.length === 0) break
        for (const item of res.orders) {
          if (!seen.has(item.id)) {
            seen.add(item.id)
            gathered.push(item)
          }
        }
        nextOffset += res.orders.length
        if (res.hasMore === false) break
      }
      setExtraPageOrders(gathered)
    }
    const selectableAll = gathered.filter((item) => isBulkAcceptOrder(item) && !isDeliveryOrderInFlight(item.id, selectedAccountId))
    setSelectedOrders((prev) => {
      const existingById = new Map(prev.map((item) => [item.id, item]))
      return selectableAll.map((order) => existingById.get(order.id) ?? captureOrderSnapshot(order))
    })
  }, [canManage, currentData, selectedAccountId, storeId, tab])

  const clearSelection = useCallback(() => {
    if (isDeliveryBulkRunningForView(selectedAccountId, storeId)) return
    setSelectedOrders([])
    setExtraPageOrders([])
  }, [selectedAccountId, storeId])

  const openBulkAcceptConfirm = useCallback(() => {
    if (busyOrderId !== null || !selectedAccountId || !storeId) return
    if (isDeliveryBulkRunningForView(selectedAccountId, storeId) || hasAnySingleInFlightForStore(selectedAccountId, storeId)) return
    if (!canManage || !currentData) return
    if (effectiveSelected.length === 0) return
    const ticket = {}
    confirmTicketRef.current = ticket
    setConfirmState({
      ticket,
      scopeGen: scopeGenRef.current,
      storeGen: storeGenRef.current,
      accountId: selectedAccountId,
      storeId,
      storeName,
      initialTargets: effectiveSelected,
      executingTargets: null,
    })
  }, [busyOrderId, canManage, selectedAccountId, currentData, storeId, storeName, effectiveSelected])

  const closeBulkAcceptConfirm = useCallback(() => {
    if (confirmState && isDeliveryBulkRunningForView(confirmState.accountId, confirmState.storeId)) return
    confirmTicketRef.current = null
    setConfirmState(null)
  }, [confirmState])

  /*
   * 確認の窓を開いている間に内容や状態が変わった注文を検知し、
   * 窓の中で理由を出して「受け付ける注文」の件数から外す。
   */
  const confirmPartition = useMemo(() => {
    if (!confirmState) {
      return {
        activeTargets: [] as SelectedOrderSnapshot[],
        excludedTargets: [] as Array<{ target: SelectedOrderSnapshot; reason: string }>,
      }
    }
    if (confirmState.executingTargets) {
      return {
        activeTargets: confirmState.executingTargets,
        excludedTargets: [] as Array<{ target: SelectedOrderSnapshot; reason: string }>,
      }
    }
    const byId = new Map<string, DeliveryOrderSummary>()
    for (const order of extraPageOrders) byId.set(order.id, order)
    for (const order of currentOrders) byId.set(order.id, order)
    const activeTargets: SelectedOrderSnapshot[] = []
    const excludedTargets: Array<{ target: SelectedOrderSnapshot; reason: string }> = []
    for (const target of confirmState.initialTargets) {
      const liveOrder = byId.get(target.id)
      if (!liveOrder) {
        excludedTargets.push({ target, reason: 'ほかの端末で操作されたか、取り消されました' })
      } else if (liveOrder.pendingResult) {
        excludedTargets.push({ target, reason: pendingBlockReason(liveOrder.pendingResult) })
      } else if (!isBulkAcceptOrder(liveOrder)) {
        excludedTargets.push({
          target,
          reason: liveOrder.statusLabel ? `状態が「${liveOrder.statusLabel}」に変わりました` : '状態が変わりました',
        })
      } else if (target.version === null || !Number.isSafeInteger(target.version)) {
        excludedTargets.push({ target, reason: '最新の内容を確認できません' })
      } else if (liveOrder.version !== target.version) {
        excludedTargets.push({ target, reason: '選んだ後に内容が変わりました' })
      } else {
        activeTargets.push(target)
      }
    }
    return { activeTargets, excludedTargets }
  }, [confirmState, currentOrders, extraPageOrders])

  const executeBulkAccept = useCallback(async (state: BulkAcceptConfirmState, targetsToRun: SelectedOrderSnapshot[]) => {
    if (isDeliveryBulkRunningForView(state.accountId, state.storeId) || hasAnySingleInFlightForStore(state.accountId, state.storeId)) return
    const isSameScope = () => (
      mountedRef.current
      && scopeGenRef.current === state.scopeGen
      && storeGenRef.current === state.storeGen
      && confirmTicketRef.current === state.ticket
      && liveRef.current.canManage
      && liveRef.current.selectedAccountId === state.accountId
      && liveRef.current.storeId === state.storeId
    )
    if (!isSameScope() || liveRef.current.busyOrderId !== null || targetsToRun.length === 0) {
      if (!isSameScope() && confirmTicketRef.current === state.ticket) {
        confirmTicketRef.current = null
        if (mountedRef.current) setConfirmState(null)
      }
      return
    }

    const bulkRunToken = claimBulkRun(state.accountId, state.storeId)
    if (!hasPersistedUnconfirmedDeliveryBulkNotice(state.accountId)) {
      clearPersistedDeliveryBulkNotice(state.accountId)
    }
    if (mountedRef.current) {
      setConfirmState((prev) => (prev && prev.ticket === state.ticket ? { ...prev, executingTargets: targetsToRun } : prev))
      liveRef.current.setNotice(null)
    }

    const succeeded: OrderOutcomeItem[] = []
    const failed: OrderReasonItem[] = []
    const unconfirmed: UnconfirmedOrderItem[] = []
    const excluded: OrderReasonItem[] = []
    const notRun: OrderOutcomeItem[] = []
    let stoppedByScopeChange = false
    let stoppedByUnknownOutcome = false

    const findLatestOrder = (orderId: string): DeliveryOrderSummary | undefined => {
      const refSnapshot = latestLoadedRef.current
      const source = refSnapshot && refSnapshot.accountId === state.accountId && refSnapshot.data.store.id === state.storeId
        ? refSnapshot.data
        : liveRef.current.currentData
      if (!source || source.store.id !== state.storeId) return undefined
      const found = source.orders.find((item) => item.id === orderId)
      if (found) return found
      return extraPageOrders.find((item) => item.id === orderId)
    }

    try {
      for (let index = 0; index < targetsToRun.length; index += 1) {
        const target = targetsToRun[index]!
        if (!isSameScope()) {
          stoppedByScopeChange = true
          for (let rest = index; rest < targetsToRun.length; rest += 1) {
            const rem = targetsToRun[rest]!
            notRun.push({ id: rem.id, orderNumber: rem.orderNumber })
          }
          break
        }

        if (isDeliveryOrderInFlight(target.id, state.accountId)) {
          unconfirmed.push({
            id: target.id,
            orderNumber: target.orderNumber,
            reason: '同じ注文の送信が進行中です',
            guidance: IN_PROGRESS_GUIDANCE,
          })
          continue
        }

        const liveOrder = findLatestOrder(target.id)
        if (!liveOrder) {
          failed.push({
            id: target.id,
            orderNumber: target.orderNumber,
            reason: 'ほかの端末で操作されたか、取り消された可能性があります',
          })
          continue
        }
        if (liveOrder.pendingResult) {
          excluded.push({ id: target.id, orderNumber: target.orderNumber, reason: pendingBlockReason(liveOrder.pendingResult) })
          continue
        }
        if (!isBulkAcceptOrder(liveOrder)) {
          failed.push({
            id: target.id,
            orderNumber: target.orderNumber,
            reason: liveOrder.statusLabel ? `すでに「${liveOrder.statusLabel}」に変わっています` : 'すでに状態が変わっています',
          })
          continue
        }
        if (target.version === null || !Number.isSafeInteger(target.version)) {
          failed.push({
            id: target.id,
            orderNumber: target.orderNumber,
            reason: '注文の最新の内容を確認できません。画面を読み直してください',
          })
          continue
        }
        if (liveOrder.version !== target.version) {
          failed.push({
            id: target.id,
            orderNumber: target.orderNumber,
            reason: '選んだ後に注文の内容が変わりました。内容を確かめて選び直してください',
          })
          continue
        }

        const orderToken = claimDeliveryOrderInFlight({
          accountId: state.accountId,
          storeId: state.storeId,
          orderId: target.id,
          source: 'bulk',
        })
        try {
          await withTimeout(
            restaurantDeliveryApi.accept(state.accountId, target.id, target.version),
            BULK_ACCEPT_TIMEOUT_MS,
          )
          succeeded.push({ id: target.id, orderNumber: target.orderNumber })
        } catch (err) {
          const classified = classifyAcceptError(err)
          if (classified.kind === 'excluded') {
            excluded.push({ id: target.id, orderNumber: target.orderNumber, reason: classified.reason })
          } else if (classified.kind === 'unconfirmed') {
            unconfirmed.push({
              id: target.id,
              orderNumber: target.orderNumber,
              reason: classified.reason,
              guidance: classified.guidance,
            })
            if (classified.stopBatch) {
              /* 結果不明（unknown）が1件でも出たら、二重送信や滞留を防ぐため残りの送信を直ちに止める。 */
              stoppedByUnknownOutcome = true
              for (let rest = index + 1; rest < targetsToRun.length; rest += 1) {
                const rem = targetsToRun[rest]!
                notRun.push({ id: rem.id, orderNumber: rem.orderNumber })
              }
              break
            }
          } else {
            failed.push({
              id: target.id,
              orderNumber: target.orderNumber,
              reason: classified.reason,
            })
          }
        } finally {
          releaseDeliveryOrderInFlight(orderToken)
        }

        if (!isSameScope() && index + 1 < targetsToRun.length) {
          stoppedByScopeChange = true
          for (let rest = index + 1; rest < targetsToRun.length; rest += 1) {
            const rem = targetsToRun[rest]!
            notRun.push({ id: rem.id, orderNumber: rem.orderNumber })
          }
          break
        }
      }

      /*
       * 通信失敗・5xx・時間切れでも、サーバー側で受付が完了して調理中以降に進んでいる場合がある。
       * tab=new の一覧から消えただけではキャンセルとの区別がつかないため、1件詳細を読んで調理中以降と確認できた時だけ受け付け済みに直す。
       */
      if (unconfirmed.length > 0) {
        const remainingUnconfirmed: UnconfirmedOrderItem[] = []
        for (const item of unconfirmed) {
          const detail = await withTimeout(
            restaurantDeliveryApi.order(state.accountId, item.id),
            ORDER_DETAIL_CHECK_TIMEOUT_MS,
          ).catch(() => null)
          if (detail && isAcceptedOrderStatus(detail.order?.status)) {
            succeeded.push({ id: item.id, orderNumber: item.orderNumber })
          } else {
            remainingUnconfirmed.push(item)
          }
        }
        unconfirmed.length = 0
        unconfirmed.push(...remainingUnconfirmed)
      }

      if (confirmTicketRef.current === state.ticket) {
        confirmTicketRef.current = null
      }
      if (mountedRef.current) {
        setConfirmState((prev) => (prev && prev.ticket === state.ticket ? null : prev))
      }

      const storeWasChanged = storeGenRef.current !== state.storeGen
      const currentlyViewingTargetStore = (
        mountedRef.current
        && liveRef.current.selectedAccountId === state.accountId
        && !liveRef.current.storeMismatch
        && (liveRef.current.storeId === state.storeId || liveRef.current.storeId === null)
      )

      if (currentlyViewingTargetStore && !storeWasChanged) {
        setSelectedOrders([])
      }

      /*
       * 最新の loadOrders（現在のタブを反映した関数）を ref 経由で呼ぶことで、
       * 実行途中に調理中タブなどへ移っていた場合に古いタブ（新着）の一覧で上書きしない。
       */
      let reloadFailed = false
      if (currentlyViewingTargetStore) {
        const reloaded = await liveRef.current.loadOrders(true)
        reloadFailed = reloaded === null
        if (reloaded && reloaded.store.id === state.storeId && unconfirmed.length > 0) {
          const byId = new Map(reloaded.orders.map((order) => [order.id, order]))
          const stillUnconfirmed: UnconfirmedOrderItem[] = []
          for (const item of unconfirmed) {
            if (isAcceptedOrderStatus(byId.get(item.id)?.status)) {
              succeeded.push({ id: item.id, orderNumber: item.orderNumber })
            } else {
              stillUnconfirmed.push(item)
            }
          }
          unconfirmed.length = 0
          unconfirmed.push(...stillUnconfirmed)
        }
      }

      const stopReason = stoppedByUnknownOutcome && !stoppedByScopeChange
        ? '確認できない注文が出たため残りの送信を止めました'
        : '途中で画面や権限が変わったため送っていません'

      const result: BulkAcceptResult = { succeeded, failed, unconfirmed, excluded, notRun, carried: [], stopReason, reloadFailed }
      const built = buildResultNotice(result)
      for (const item of succeeded) resolvePersistedUnconfirmedOrder(state.accountId, item.id)

      const directlyShowingOrdersBoard = (
        currentlyViewingTargetStore
        && !storeWasChanged
        && liveRef.current.view === 'orders'
      )

      /*
       * 4分類の結果（または読み直し失敗・画面離脱中の完了）は、本人が閉じるまで店舗ごとの共有台帳に残す。
       * 別の店舗や別の画面へ移ってから戻ってきた時も、画面上の帯で必ず結果を確認できる。
       */
      if (built.hasNonSuccess || reloadFailed || !directlyShowingOrdersBoard) {
        setPersistedDeliveryBulkResult(state.accountId, result)
      }

      if (!directlyShowingOrdersBoard) {
        const toastTone = unconfirmed.length > 0 || failed.length > 0
          ? 'error'
          : (built.hasNonSuccess || reloadFailed ? 'info' : 'success')
        notifyToast(built.summaryText(state.storeName), {
          tone: toastTone,
          ...(built.hasNonSuccess || reloadFailed ? { duration: 0 } : {}),
        })
        return
      }

      if (!built.hasNonSuccess && !reloadFailed) {
        liveRef.current.setNotice(built.notice)
      }
    } finally {
      releaseBulkRun(bulkRunToken)
    }
  }, [latestLoadedRef, extraPageOrders])

  const confirmBusy = Boolean(confirmState && isDeliveryBulkRunningForView(confirmState.accountId, confirmState.storeId))
  const confirmOpen = Boolean(
    confirmState
    && confirmTicketRef.current === confirmState.ticket
    && scopeGenRef.current === confirmState.scopeGen
    && storeGenRef.current === confirmState.storeGen
    && canManage
    && selectedAccountId === confirmState.accountId
    && storeId === confirmState.storeId,
  )

  const activeConfirmTargets = confirmPartition.activeTargets
  const excludedConfirmTargets = confirmPartition.excludedTargets
  const confirmCount = activeConfirmTargets.length
  const pendingNewOrders = currentOrders.filter((order) => order.status === 'new' && order.service !== 'ubereats' && order.pendingResult)
    .filter((order) => !excludedConfirmTargets.some(({ target }) => target.id === order.id))

  const pendingNewLines = [
    { word: '送信中', orders: pendingNewOrders.filter((order) => isPendingSending(order.pendingResult)), reason: PENDING_SENDING_REASON },
    { word: '確認待ち', orders: pendingNewOrders.filter((order) => !isPendingSending(order.pendingResult)), reason: PENDING_EXCLUDED_REASON },
  ].filter(({ orders }) => orders.length > 0)
    .map(({ word, orders, reason }) => `${word}の注文${formatNumber(orders.length)}件（${orders.map((order) => formatOrderNumber(order.orderNumber)).join('、')}）は含めません。${reason}。`)

  const dialog = confirmState && confirmOpen ? (
    <ConfirmDialog
      open={confirmOpen}
      title={confirmCount > 0
        ? `${formatNumber(confirmCount)}件の注文をまとめて受け付けますか？`
        : '受け付けられる注文がありません'}
      description="選んだ新着注文を1件ずつ順に受け付けます。選んだ後に内容や状態が変わった注文は受け付けずに外します。"
      confirmLabel={`${formatNumber(confirmCount)}件を受け付ける`}
      busyLabel="受付中…"
      cancelLabel="キャンセル"
      busy={confirmBusy}
      confirmDisabled={!confirmOpen || busyOrderId !== null || confirmCount === 0}
      onConfirm={() => {
        if (!confirmOpen || confirmCount === 0) return
        void executeBulkAccept(confirmState, activeConfirmTargets)
      }}
      onCancel={closeBulkAcceptConfirm}
    >
      <OperationTargetSummary
        accounts={[{ id: confirmState.accountId }]}
        store={{ id: confirmState.storeId, name: confirmState.storeName }}
        externalTarget={{ label: '対象件数', name: `${formatNumber(confirmCount)}件` }}
      />
      {excludedConfirmTargets.length > 0 ? (
        <Notice tone="warn" density="compact">
          {`選んだ後に内容や状態が変わった注文が${formatNumber(excludedConfirmTargets.length)}件あるため、受け付ける対象から外しました。`}
        </Notice>
      ) : null}
      {confirmState.executingTargets ? null : pendingNewLines.map((line) => (
        <Notice key={line} tone="warn" density="compact">{line}</Notice>
      ))}
      <DetailContent>
        <DetailSection label="受け付ける注文">
          <DetailField label="注文番号と金額" multiline>
            {confirmCount === 0 ? (
              <span>対象になる新着注文がありません</span>
            ) : (
              activeConfirmTargets.map((target, index) => (
                <Fragment key={target.id}>
                  {index > 0 ? '、' : null}
                  <span className="whitespace-nowrap">{formatOrderWithAmount(target)}</span>
                </Fragment>
              ))
            )}
          </DetailField>
        </DetailSection>
        {excludedConfirmTargets.length > 0 ? (
          <DetailSection label="変わったため受け付けない注文">
            <DetailField label={`除外（${formatNumber(excludedConfirmTargets.length)}件）`} multiline>
              {excludedConfirmTargets.map(({ target, reason }, index) => (
                <Fragment key={target.id}>
                  {index > 0 ? <br /> : null}
                  <span>{`・${formatOrderWithAmount(target)}：${reason}`}</span>
                </Fragment>
              ))}
            </DetailField>
          </DetailSection>
        ) : null}
      </DetailContent>
    </ConfirmDialog>
  ) : null

  return {
    selectedIds,
    totalSelectable: totalSelectableCount,
    bulkBusy,
    isCurrentStoreBusy,
    isOrderBusy,
    selectionDisabledReason,
    toggleSelectOne,
    toggleSelectPage,
    selectAllAcrossPages,
    clearSelection,
    openBulkAcceptConfirm,
    dialog,
  }
}
