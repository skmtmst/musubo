'use client'

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { bulkFailureReason } from '@/components/shared/bulk-run-dialog'
import { BULK_MISSING_REASON, bulkStoppedMessage } from '@/components/shared/bulk-scope'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { DetailContent, DetailField, DetailSection } from '@/components/shared/detail-content'
import type { NoticeTone } from '@/components/shared/notice'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { notifyToast } from '@/components/shared/toast'
import { formatNumber } from '@/lib/format'
import {
  restaurantDeliveryApi,
  type DeliveryOrderSummary,
  type DeliveryOrderTab,
  type DeliveryOrdersData,
} from '@/lib/restaurant-delivery-api'
import { formatOrderNumber } from './format'

export interface DeliveryNoticeState {
  tone: NoticeTone
  heading?: ReactNode
  text: ReactNode
}

export interface SelectedOrderSnapshot {
  id: string
  orderNumber: string
  version: number | null
}

interface BulkAcceptConfirmState {
  ticket: object
  accountId: string
  storeId: string
  storeName: string
  targets: SelectedOrderSnapshot[]
}

const EMPTY_ORDERS: DeliveryOrderSummary[] = []

/** まとめて受け付けの対象になれる注文（新着かつ Uber Eats 以外）。 */
export function isBulkAcceptOrder(order: DeliveryOrderSummary): boolean {
  return order.status === 'new' && order.service !== 'ubereats'
}

function captureOrderSnapshot(order: DeliveryOrderSummary): SelectedOrderSnapshot {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    version: typeof order.version === 'number' && Number.isSafeInteger(order.version) && order.version >= 1
      ? order.version
      : null,
  }
}

export function useDeliveryBulkAccept({
  selectedAccountId,
  data,
  dataAccountId,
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
  const currentData = dataAccountId === selectedAccountId ? data : null
  const storeId = currentData?.store.id ?? null
  const storeName = currentData?.store.name ?? ''
  const currentOrders = currentData?.orders ?? EMPTY_ORDERS

  const allSelectableOrders = useMemo(
    () => currentOrders.filter(isBulkAcceptOrder),
    [currentOrders],
  )
  const selectableIdSet = useMemo(
    () => new Set(allSelectableOrders.map((item) => item.id)),
    [allSelectableOrders],
  )

  const [selectedOrders, setSelectedOrders] = useState<SelectedOrderSnapshot[]>([])
  const [bulkBusy, setBulkBusy] = useState(false)
  const bulkBusyRef = useRef(false)
  const [confirmState, setConfirmState] = useState<BulkAcceptConfirmState | null>(null)
  const confirmTicketRef = useRef<object | null>(null)

  const mountedRef = useRef(false)
  const liveRef = useRef({
    selectedAccountId,
    storeId,
    canManage,
    currentData,
    busyOrderId,
  })
  useLayoutEffect(() => {
    mountedRef.current = true
    liveRef.current = {
      selectedAccountId,
      storeId,
      canManage,
      currentData,
      busyOrderId,
    }
    return () => {
      mountedRef.current = false
    }
  })

  /* ページ・表示件数・タブ・画面・権限が変わったら選択と確認窓を消す。 */
  useEffect(() => {
    confirmTicketRef.current = null
    setConfirmState(null)
    setSelectedOrders([])
  }, [selectedAccountId, view, tab, page, perPage, canManage])

  /* アカウントまたは店舗 ID が切り替わったら選択・確認窓・古い通知を消す。 */
  const prevStoreScopeRef = useRef<{ accountId: string | null; storeId: string | null }>({
    accountId: selectedAccountId,
    storeId,
  })
  useEffect(() => {
    const prev = prevStoreScopeRef.current
    const accountChanged = prev.accountId !== selectedAccountId
    const storeChanged = prev.storeId !== null && storeId !== null && prev.storeId !== storeId
    prevStoreScopeRef.current = { accountId: selectedAccountId, storeId }
    if (!accountChanged && !storeChanged) return
    confirmTicketRef.current = null
    setConfirmState(null)
    setSelectedOrders([])
    setNotice(null)
  }, [selectedAccountId, storeId, setNotice])

  /*
   * 読み直しで一覧から消えた注文や新着でなくなった注文は選択から外し、帯の数と送る数をそろえる。
   * まだ新着のまま残っている注文は、選んだ時点の番号と版（version）を上書きせずそのまま保つ。
   */
  useEffect(() => {
    if (!currentData || confirmState || bulkBusyRef.current) return
    const currentSelectableIds = new Set(currentData.orders.filter(isBulkAcceptOrder).map((item) => item.id))
    setSelectedOrders((prev) => {
      if (prev.length === 0) return prev
      const next = prev.filter((item) => currentSelectableIds.has(item.id))
      return next.length === prev.length ? prev : next
    })
  }, [currentData, confirmState])

  const effectiveSelected = useMemo(
    () => (canManage ? selectedOrders.filter((item) => selectableIdSet.has(item.id)) : []),
    [canManage, selectedOrders, selectableIdSet],
  )
  const selectedIds = useMemo(
    () => effectiveSelected.map((item) => item.id),
    [effectiveSelected],
  )

  const toggleSelectOne = useCallback((id: string, checked: boolean) => {
    if (!canManage || bulkBusyRef.current || !currentData) return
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
  }, [canManage, currentData])

  /* 見出しのチェックは今のページの新着だけを選ぶ（既存の選択済み注文の版は上書きしない）。 */
  const toggleSelectPage = useCallback((checked: boolean, pageOrders?: readonly DeliveryOrderSummary[]) => {
    if (!canManage || bulkBusyRef.current || !currentData) return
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
  }, [canManage, currentData, page, perPage])

  /* 全ページの新着注文を一括バーから選ぶ（既に選んでいた注文の版はそのまま保つ）。 */
  const selectAllAcrossPages = useCallback(() => {
    if (!canManage || bulkBusyRef.current || !currentData) return
    const selectableAll = currentData.orders.filter(isBulkAcceptOrder)
    setSelectedOrders((prev) => {
      const existingById = new Map(prev.map((item) => [item.id, item]))
      return selectableAll.map((order) => existingById.get(order.id) ?? captureOrderSnapshot(order))
    })
  }, [canManage, currentData])

  const clearSelection = useCallback(() => {
    if (bulkBusyRef.current) return
    setSelectedOrders([])
  }, [])

  const openBulkAcceptConfirm = useCallback(() => {
    if (bulkBusyRef.current || busyOrderId !== null) return
    if (!canManage || !selectedAccountId || !currentData || !storeId) return
    if (effectiveSelected.length === 0) return
    const ticket = {}
    confirmTicketRef.current = ticket
    setConfirmState({
      ticket,
      accountId: selectedAccountId,
      storeId,
      storeName,
      targets: effectiveSelected,
    })
  }, [busyOrderId, canManage, selectedAccountId, currentData, storeId, storeName, effectiveSelected])

  const closeBulkAcceptConfirm = useCallback(() => {
    if (bulkBusyRef.current) return
    confirmTicketRef.current = null
    setConfirmState(null)
  }, [])

  const executeBulkAccept = useCallback(async (state: BulkAcceptConfirmState) => {
    if (bulkBusyRef.current) return
    const isSameScope = () => (
      mountedRef.current
      && confirmTicketRef.current === state.ticket
      && liveRef.current.canManage
      && liveRef.current.selectedAccountId === state.accountId
      && liveRef.current.storeId === state.storeId
    )
    if (!isSameScope() || liveRef.current.busyOrderId !== null) {
      if (!isSameScope()) {
        confirmTicketRef.current = null
        if (mountedRef.current) setConfirmState(null)
      }
      return
    }

    bulkBusyRef.current = true
    setBulkBusy(true)
    setNotice(null)

    let done = 0
    const failures: Array<{ id: string; orderNumber: string; reason: string }> = []
    let interrupted = false

    const findLatestOrder = (orderId: string): DeliveryOrderSummary | undefined => {
      const refSnapshot = latestLoadedRef.current
      const source = refSnapshot && refSnapshot.accountId === state.accountId && refSnapshot.data.store.id === state.storeId
        ? refSnapshot.data
        : liveRef.current.currentData
      if (!source || source.store.id !== state.storeId) return undefined
      return source.orders.find((item) => item.id === orderId)
    }

    try {
      for (const target of state.targets) {
        if (!isSameScope()) {
          interrupted = true
          break
        }
        const liveOrder = findLatestOrder(target.id)
        if (!liveOrder) {
          failures.push({ id: target.id, orderNumber: target.orderNumber, reason: BULK_MISSING_REASON })
          continue
        }
        if (!isBulkAcceptOrder(liveOrder)) {
          failures.push({ id: target.id, orderNumber: target.orderNumber, reason: 'すでに状態が変わっています' })
          continue
        }
        if (target.version === null || !Number.isSafeInteger(target.version)) {
          failures.push({
            id: target.id,
            orderNumber: target.orderNumber,
            reason: '注文の版を確認できません。画面を読み直してください',
          })
          continue
        }
        if (liveOrder.version !== target.version) {
          failures.push({
            id: target.id,
            orderNumber: target.orderNumber,
            reason: '選んだ後に注文の内容が変わりました。内容を確認してから受け付けてください',
          })
          continue
        }

        try {
          await restaurantDeliveryApi.accept(state.accountId, target.id, target.version)
          done += 1
        } catch (err) {
          if (!isSameScope()) {
            interrupted = true
            break
          }
          failures.push({
            id: target.id,
            orderNumber: target.orderNumber,
            reason: bulkFailureReason(err, '注文を受け付けられませんでした'),
          })
        }
      }

      if (interrupted || !isSameScope()) {
        confirmTicketRef.current = null
        if (mountedRef.current) setConfirmState(null)
        if (done > 0) {
          const remaining = state.targets.length - done - failures.length
          notifyToast(bulkStoppedMessage(done, Math.max(0, remaining)), { tone: 'info' })
        }
        return
      }

      confirmTicketRef.current = null
      setConfirmState(null)
      const latest = await loadOrders(true)
      if (!mountedRef.current || liveRef.current.selectedAccountId !== state.accountId || liveRef.current.storeId !== state.storeId) {
        return
      }

      const latestOrders = latest && latest.store.id === state.storeId
        ? latest.orders
        : (liveRef.current.currentData?.orders ?? EMPTY_ORDERS)

      if (failures.length === 0) {
        setSelectedOrders([])
        setNotice({ tone: 'success', text: `${formatNumber(done)}件の注文を受け付けました。` })
      } else {
        const failedIdSet = new Set(failures.map((item) => item.id))
        const remainingSelected = latestOrders
          .filter((order) => failedIdSet.has(order.id) && isBulkAcceptOrder(order))
          .map(captureOrderSnapshot)
        setSelectedOrders(remainingSelected)
        setNotice({
          tone: done > 0 ? 'warn' : 'danger',
          heading: done > 0
            ? `${formatNumber(done)}件を受け付けました。${formatNumber(failures.length)}件は受け付けられませんでした。`
            : `${formatNumber(failures.length)}件の注文を受け付けられませんでした。`,
          text: (
            <>
              {failures.map((item, index) => (
                <Fragment key={item.id}>
                  {index > 0 ? <br /> : null}
                  <span>{`・${formatOrderNumber(item.orderNumber)}：${item.reason}`}</span>
                </Fragment>
              ))}
            </>
          ),
        })
      }
    } finally {
      bulkBusyRef.current = false
      if (mountedRef.current) setBulkBusy(false)
    }
  }, [latestLoadedRef, loadOrders, setNotice])

  const confirmOpen = Boolean(
    confirmState
    && confirmTicketRef.current === confirmState.ticket
    && canManage
    && selectedAccountId === confirmState.accountId
    && storeId === confirmState.storeId,
  )

  const confirmCount = confirmState?.targets.length ?? 0
  const dialog = confirmState ? (
    <ConfirmDialog
      open={confirmOpen}
      title={`${formatNumber(confirmCount)}件の注文をまとめて受け付けますか？`}
      description="選んだ新着注文を1件ずつ順に受け付けます。選んだ後に内容や状態が変わった注文は受け付けずに残します。"
      confirmLabel={`${formatNumber(confirmCount)}件を受け付ける`}
      busyLabel="受付中…"
      cancelLabel="キャンセル"
      busy={bulkBusy}
      confirmDisabled={!confirmOpen || busyOrderId !== null}
      onConfirm={() => {
        if (!confirmOpen) return
        void executeBulkAccept(confirmState)
      }}
      onCancel={closeBulkAcceptConfirm}
    >
      <OperationTargetSummary
        accounts={[{ id: confirmState.accountId }]}
        store={{ id: confirmState.storeId, name: confirmState.storeName }}
        externalTarget={{ label: '対象件数', name: `${formatNumber(confirmCount)}件` }}
      />
      <DetailContent>
        <DetailSection label="受け付ける注文">
          <DetailField label={`注文番号（${formatNumber(confirmCount)}件）`} multiline>
            {confirmState.targets.map((target, index) => (
              <Fragment key={target.id}>
                {index > 0 ? '、' : null}
                <span className="whitespace-nowrap">{formatOrderNumber(target.orderNumber)}</span>
              </Fragment>
            ))}
          </DetailField>
        </DetailSection>
      </DetailContent>
    </ConfirmDialog>
  ) : null

  return {
    selectedIds,
    totalSelectable: allSelectableOrders.length,
    bulkBusy,
    bulkBusyRef,
    toggleSelectOne,
    toggleSelectPage,
    selectAllAcrossPages,
    clearSelection,
    openBulkAcceptConfirm,
    dialog,
  }
}
