'use client'

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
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

const EMPTY_ORDERS: DeliveryOrderSummary[] = []

/** 1件あたりの受付API待ち上限（30秒の自動更新より長く取り、応答が返らない時だけ打ち切る）。 */
export const BULK_ACCEPT_TIMEOUT_MS = 35_000
const ORDER_DETAIL_CHECK_TIMEOUT_MS = 5_000

export const STORE_MISMATCH_SELECTION_REASON = '店舗の情報を確かめられません。読み直してください'
const UNCONFIRMED_GUIDANCE = 'サービス側の画面で状態を確かめてください。'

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

/** まとめて受け付けの対象になれる注文（新着かつ Uber Eats 以外）。 */
export function isBulkAcceptOrder(order: DeliveryOrderSummary): boolean {
  return order.status === 'new' && order.service !== 'ubereats'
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
  return reason.replace(/画面を開き直してください。?/g, '内容を確かめて選び直してください')
}

function classifyAcceptError(err: unknown): { kind: 'unconfirmed'; reason: string } | { kind: 'failed'; reason: string } {
  if (err instanceof BulkAcceptTimeoutError) {
    return { kind: 'unconfirmed', reason: '応答が時間内に返りませんでした' }
  }
  if (err instanceof ApiError) {
    if (err.code === 'delivery_timeout' || err.status === 504) {
      return { kind: 'unconfirmed', reason: 'サービスへの送信が時間内に終わりませんでした' }
    }
    if (err.code === 'delivery_result_unknown') {
      return { kind: 'unconfirmed', reason: '送信結果を確認できませんでした' }
    }
    if (err.status >= 500) {
      return { kind: 'unconfirmed', reason: 'サーバーまたは連携先から応答を得られませんでした' }
    }
    if (err.status === 409) {
      const detail = bulkFailureReason(err, 'ほかの端末で先に変更されました。内容を確かめて選び直してください')
      return { kind: 'failed', reason: normalizeOperatorReason(detail) }
    }
    return {
      kind: 'failed',
      reason: normalizeOperatorReason(bulkFailureReason(err, '注文を受け付けられませんでした')),
    }
  }
  return { kind: 'unconfirmed', reason: '通信が途切れたため結果を確認できませんでした' }
}

function storeScopeKey(accountId: string | null, storeId: string | null): string | null {
  return accountId && storeId ? `${accountId}:${storeId}` : null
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
  notRun,
  stopReason,
  reloadFailed,
}: {
  succeeded: OrderOutcomeItem[]
  failed: OrderReasonItem[]
  unconfirmed: OrderReasonItem[]
  notRun: OrderOutcomeItem[]
  stopReason: string
  reloadFailed: boolean
}): string[] {
  const lines: string[] = []
  if (succeeded.length > 0) {
    lines.push(`・受け付け済み（${formatNumber(succeeded.length)}件）：${succeeded.map((item) => formatOrderNumber(item.orderNumber)).join('、')}`)
  }
  for (const item of unconfirmed) {
    lines.push(`・受け付けたか確認できない注文 ${formatOrderNumber(item.orderNumber)}：${item.reason}。${UNCONFIRMED_GUIDANCE}`)
  }
  for (const item of failed) {
    lines.push(`・受け付けられなかった注文 ${formatOrderNumber(item.orderNumber)}：${item.reason}`)
  }
  if (notRun.length > 0) {
    lines.push(`・送っていない注文（${formatNumber(notRun.length)}件）：${notRun.map((item) => formatOrderNumber(item.orderNumber)).join('、')}（${stopReason}）`)
  }
  if (reloadFailed) {
    lines.push('・一覧を最新の状態に読み直せませんでした。画面を読み直して状態を確かめてください。')
  }
  return lines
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
  const selectableIdSet = useMemo(
    () => new Set(allSelectableOrders.map((item) => item.id)),
    [allSelectableOrders],
  )

  const [selectedOrders, setSelectedOrders] = useState<SelectedOrderSnapshot[]>([])
  /* 実行中の印は店舗（アカウント×店舗ID）ごとに持ち、通信待ちの間に別の店へ切り替えても新しい店を塞がない。 */
  const busyScopesRef = useRef(new Set<string>())
  const [busyScopes, setBusyScopes] = useState<ReadonlySet<string>>(() => new Set())
  const currentKey = storeScopeKey(selectedAccountId, storeId)
  const bulkBusy = Boolean(currentKey && busyScopes.has(currentKey))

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
    currentData,
    busyOrderId,
  })

  /* レンダー時点で世代を即座に進め、非同期の継続処理が古い世代を誤って通さないようにする。 */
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
    liveRef.current = {
      selectedAccountId,
      storeId,
      storeMismatch,
      canManage,
      currentData,
      busyOrderId,
    }
    return () => {
      mountedRef.current = false
    }
  })

  const isStoreBusy = useCallback((accId: string | null, stId: string | null): boolean => {
    const key = storeScopeKey(accId, stId)
    return Boolean(key && busyScopesRef.current.has(key))
  }, [])

  const isCurrentStoreBusy = useCallback((): boolean => (
    isStoreBusy(liveRef.current.selectedAccountId, liveRef.current.storeId)
  ), [isStoreBusy])

  const setStoreBusy = useCallback((key: string, active: boolean) => {
    if (active) busyScopesRef.current.add(key)
    else busyScopesRef.current.delete(key)
    if (mountedRef.current) {
      setBusyScopes(new Set(busyScopesRef.current))
    }
  }, [])

  /* 条件・ページ・タブ・権限・店舗の世代が変わったら確認窓の札と選択を消す。 */
  const lastClearedScopeGenRef = useRef(currentScopeGen)
  useEffect(() => {
    if (lastClearedScopeGenRef.current === currentScopeGen) return
    lastClearedScopeGenRef.current = currentScopeGen
    confirmTicketRef.current = null
    setConfirmState(null)
    setSelectedOrders([])
  }, [currentScopeGen])

  /* 別のアカウントまたは別の店舗IDへ切り替わったら、前の店の通知帯も消す。 */
  const prevActualStoreRef = useRef<{ accountId: string | null; storeId: string | null }>({
    accountId: selectedAccountId,
    storeId,
  })
  useEffect(() => {
    const prev = prevActualStoreRef.current
    const switchedAccount = prev.accountId !== selectedAccountId
    const switchedStore = prev.storeId !== null && storeId !== null && prev.storeId !== storeId
    prevActualStoreRef.current = {
      accountId: selectedAccountId,
      storeId: storeId ?? prev.storeId,
    }
    if (switchedAccount || switchedStore) {
      setNotice(null)
    }
  }, [selectedAccountId, storeId, setNotice])

  /*
   * 読み直しで一覧から消えた注文や新着でなくなった注文は、窓を開いていない間は選択から外し、帯の数と送る数をそろえる。
   * まだ新着のまま残っている注文は、選んだ時点の番号と版（version）を上書きせずそのまま保つ。
   */
  useEffect(() => {
    if (!currentData || confirmState || isStoreBusy(selectedAccountId, storeId)) return
    const currentSelectableIds = new Set(currentData.orders.filter(isBulkAcceptOrder).map((item) => item.id))
    setSelectedOrders((prev) => {
      if (prev.length === 0) return prev
      const next = prev.filter((item) => currentSelectableIds.has(item.id))
      return next.length === prev.length ? prev : next
    })
  }, [currentData, confirmState, isStoreBusy, selectedAccountId, storeId])

  const effectiveSelected = useMemo(
    () => (canManage && currentData ? selectedOrders.filter((item) => selectableIdSet.has(item.id)) : []),
    [canManage, currentData, selectedOrders, selectableIdSet],
  )
  const selectedIds = useMemo(
    () => effectiveSelected.map((item) => item.id),
    [effectiveSelected],
  )

  const toggleSelectOne = useCallback((id: string, checked: boolean) => {
    if (!canManage || !currentData || isStoreBusy(selectedAccountId, storeId)) return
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
  }, [canManage, currentData, isStoreBusy, selectedAccountId, storeId])

  /* 見出しのチェックは今のページの新着だけを選ぶ（既存の選択済み注文の版は上書きしない）。 */
  const toggleSelectPage = useCallback((checked: boolean, pageOrders?: readonly DeliveryOrderSummary[]) => {
    if (!canManage || !currentData || isStoreBusy(selectedAccountId, storeId)) return
    const safePerPage = Number.isFinite(perPage) && perPage >= 1 ? Math.trunc(perPage) : 20
    const pageCount = Math.max(1, Math.ceil(currentData.orders.length / safePerPage))
    const safePage = Number.isFinite(page) ? Math.trunc(page) : 1
    const currentPage = Math.max(1, Math.min(safePage, pageCount))
    const firstIndex = (currentPage - 1) * safePerPage
    const slice = pageOrders ?? currentData.orders.slice(firstIndex, firstIndex + safePerPage)
    const selectableOnPage = slice.filter(isBulkAcceptOrder)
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
  }, [canManage, currentData, isStoreBusy, selectedAccountId, storeId, page, perPage])

  /* 全ページの新着注文を一括バーから選ぶ（既に選んでいた注文の版はそのまま保つ）。 */
  const selectAllAcrossPages = useCallback(() => {
    if (!canManage || !currentData || isStoreBusy(selectedAccountId, storeId)) return
    const selectableAll = currentData.orders.filter(isBulkAcceptOrder)
    setSelectedOrders((prev) => {
      const existingById = new Map(prev.map((item) => [item.id, item]))
      return selectableAll.map((order) => existingById.get(order.id) ?? captureOrderSnapshot(order))
    })
  }, [canManage, currentData, isStoreBusy, selectedAccountId, storeId])

  const clearSelection = useCallback(() => {
    if (isStoreBusy(selectedAccountId, storeId)) return
    setSelectedOrders([])
  }, [isStoreBusy, selectedAccountId, storeId])

  const openBulkAcceptConfirm = useCallback(() => {
    if (busyOrderId !== null || isStoreBusy(selectedAccountId, storeId)) return
    if (!canManage || !selectedAccountId || !currentData || !storeId) return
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
  }, [busyOrderId, canManage, selectedAccountId, currentData, storeId, storeName, effectiveSelected, isStoreBusy])

  const closeBulkAcceptConfirm = useCallback(() => {
    if (confirmState && isStoreBusy(confirmState.accountId, confirmState.storeId)) return
    confirmTicketRef.current = null
    setConfirmState(null)
  }, [confirmState, isStoreBusy])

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
    const byId = new Map(currentOrders.map((order) => [order.id, order]))
    const activeTargets: SelectedOrderSnapshot[] = []
    const excludedTargets: Array<{ target: SelectedOrderSnapshot; reason: string }> = []
    for (const target of confirmState.initialTargets) {
      const liveOrder = byId.get(target.id)
      if (!liveOrder) {
        excludedTargets.push({ target, reason: 'ほかの端末で操作されたか、取り消されました' })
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
  }, [confirmState, currentOrders])

  const executeBulkAccept = useCallback(async (state: BulkAcceptConfirmState, targetsToRun: SelectedOrderSnapshot[]) => {
    const scopeKey = `${state.accountId}:${state.storeId}`
    if (busyScopesRef.current.has(scopeKey)) return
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

    setStoreBusy(scopeKey, true)
    if (mountedRef.current) {
      setConfirmState((prev) => (prev && prev.ticket === state.ticket ? { ...prev, executingTargets: targetsToRun } : prev))
    }
    setNotice(null)

    const succeeded: OrderOutcomeItem[] = []
    const failed: OrderReasonItem[] = []
    const unconfirmed: OrderReasonItem[] = []
    const notRun: OrderOutcomeItem[] = []
    let stoppedByScopeChange = false

    const findLatestOrder = (orderId: string): DeliveryOrderSummary | undefined => {
      const refSnapshot = latestLoadedRef.current
      const source = refSnapshot && refSnapshot.accountId === state.accountId && refSnapshot.data.store.id === state.storeId
        ? refSnapshot.data
        : liveRef.current.currentData
      if (!source || source.store.id !== state.storeId) return undefined
      return source.orders.find((item) => item.id === orderId)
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

        const liveOrder = findLatestOrder(target.id)
        if (!liveOrder) {
          failed.push({
            id: target.id,
            orderNumber: target.orderNumber,
            reason: 'ほかの端末で操作されたか、取り消された可能性があります',
          })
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

        try {
          await withTimeout(
            restaurantDeliveryApi.accept(state.accountId, target.id, target.version),
            BULK_ACCEPT_TIMEOUT_MS,
          )
          succeeded.push({ id: target.id, orderNumber: target.orderNumber })
        } catch (err) {
          const classified = classifyAcceptError(err)
          if (classified.kind === 'unconfirmed') {
            unconfirmed.push({
              id: target.id,
              orderNumber: target.orderNumber,
              reason: classified.reason,
            })
            /* 確認できない注文が1件でも出たら、二重送信やさらなる滞留を防ぐため残りの送信を直ちに止める。 */
            for (let rest = index + 1; rest < targetsToRun.length; rest += 1) {
              const rem = targetsToRun[rest]!
              notRun.push({ id: rem.id, orderNumber: rem.orderNumber })
            }
            break
          }
          failed.push({
            id: target.id,
            orderNumber: target.orderNumber,
            reason: classified.reason,
          })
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
        const remainingUnconfirmed: OrderReasonItem[] = []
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

      let reloadFailed = false
      if (currentlyViewingTargetStore) {
        const reloaded = await loadOrders(true)
        reloadFailed = reloaded === null
        if (reloaded && reloaded.store.id === state.storeId && unconfirmed.length > 0) {
          const byId = new Map(reloaded.orders.map((order) => [order.id, order]))
          const stillUnconfirmed: OrderReasonItem[] = []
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

      const hasNonSuccess = failed.length > 0 || unconfirmed.length > 0 || notRun.length > 0
      const stopReason = unconfirmed.length > 0 && !stoppedByScopeChange
        ? '確認できない注文が出たため残りの送信を止めました'
        : '途中で画面や権限が変わったため送っていません'
      const counts = {
        succeeded: succeeded.length,
        failed: failed.length,
        unconfirmed: unconfirmed.length,
        notRun: notRun.length,
      }

      /* 途中で一度でも店舗が切り替わっていた場合は、店舗名を添えてトーストで必ず4分類を知らせる。 */
      if (storeWasChanged) {
        if (!hasNonSuccess) {
          notifyToast(`【${state.storeName}】${formatNumber(succeeded.length)}件の注文を受け付けました。`, { tone: 'success' })
        } else {
          const heading = buildFourCategorySummaryHeading(counts, state.storeName)
          const lines = buildFourCategoryLines({
            succeeded,
            failed,
            unconfirmed,
            notRun,
            stopReason,
            reloadFailed,
          })
          const toastTone = unconfirmed.length > 0 || failed.length > 0 ? 'error' : 'info'
          notifyToast([heading, ...lines].join(' '), { tone: toastTone })
        }
        return
      }

      if (!mountedRef.current || liveRef.current.selectedAccountId !== state.accountId) {
        return
      }

      if (!hasNonSuccess) {
        if (reloadFailed) {
          setNotice({
            tone: 'warn',
            heading: `${formatNumber(succeeded.length)}件の注文を受け付けました。`,
            text: '一覧を最新の状態に読み直せませんでした。画面を読み直して状態を確かめてください。',
          })
        } else {
          setNotice({ tone: 'success', text: `${formatNumber(succeeded.length)}件の注文を受け付けました。` })
        }
        return
      }

      const noticeTone: NoticeTone = succeeded.length > 0
        ? 'warn'
        : (failed.length > 0 || unconfirmed.length > 0 ? 'danger' : 'info')
      const heading = buildFourCategorySummaryHeading(counts)
      const lines = buildFourCategoryLines({
        succeeded,
        failed,
        unconfirmed,
        notRun,
        stopReason,
        reloadFailed,
      })
      setNotice({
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
      })
    } finally {
      setStoreBusy(scopeKey, false)
    }
  }, [latestLoadedRef, loadOrders, setNotice, setStoreBusy])

  const confirmBusy = Boolean(confirmState && isStoreBusy(confirmState.accountId, confirmState.storeId))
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
      <DetailContent>
        <DetailSection label="受け付ける注文">
          <DetailField label={`注文番号と金額（${formatNumber(confirmCount)}件）`} multiline>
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
    totalSelectable: allSelectableOrders.length,
    bulkBusy,
    isCurrentStoreBusy,
    selectionDisabledReason,
    toggleSelectOne,
    toggleSelectPage,
    selectAllAcrossPages,
    clearSelection,
    openBulkAcceptConfirm,
    dialog,
  }
}
