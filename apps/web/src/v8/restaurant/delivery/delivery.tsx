'use client'

/*
 * ★V8 デリバリー受注の親（Pencil：注文一覧 `kDQHr`・注文の詳細 `hjdqV`・
 * キャンセルの確認 `dgeTy`・注文履歴・売上 `OzHLO`・品切れ一括設定 `h7OeT`・
 * 受付の一括停止 `XCVGd`）。
 *
 * 取得と送信はこの画面だけが持つ。子の板（orders・history・bulk）と窓（order-detail）は
 * 受け取った数と状態を出すだけにする。
 * 急ぎ度の判定はWorker側だけで行い、画面には結果と理由の文しか来ない（内部の仕組みの名称は出さない）。
 * 受け付ける URL は `?tab=`（新着・調理中・受け渡し済み・すべて）・`?view=`（history・sold-out）・
 * `?id=`（注文の詳細）。
 * 画面の移動は useSamePageUrl を通す（絞り込みだけの書き換えで読み直しが起きないようにする）。
 * 動きは BEHAVIOR.md。
 */

import { PackageX, Pause, RefreshCw } from 'lucide-react'
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useSearchParams } from 'next/navigation'
import { useAccount } from '@/contexts/account-context'
import { ApiError } from '@/lib/api'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import Button from '@/components/shared/button'
import { DEFAULT_PAGE_SIZE } from '@/components/shared/page-size-select'
import ListState from '@/components/shared/list-state'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import Notice from '@/components/shared/notice'
import { usePreparingDialog } from '@/components/shared/preparing-dialog'
import EntitySelect from '@/components/shared/entity-select'
import { useBulkRunner } from '@/components/shared/bulk-runner'
import { PERMISSION_LOCK_REASON, permissionLockReason } from '@/components/shared/permission-lock'
import { readPermissionSessionSnapshot, SESSION_SNAPSHOT_CHANGED } from '@/lib/session-snapshot'
import { canManageRole, useStaffIdentityLoad, useStaffRole } from '@/lib/staff-role'
import { useSamePageUrl } from '@/lib/use-same-page-url'
import { restaurantTestApi, type RestaurantStore } from '@/lib/restaurant-test-api'
import {
  DELIVERY_SERVICE_LABELS,
  restaurantDeliveryApi,
  type DeliveryCancelReasonCode,
  type DeliveryHistoryData,
  type DeliveryIntakeStopPreset,
  type DeliveryIntakeSync,
  type DeliveryMenuItem,
  type DeliveryOrderDetailData,
  type DeliveryOrderMutationData,
  type DeliveryOrderSummary,
  type DeliveryOrderTab,
  type DeliveryOrdersData,
  type DeliveryPendingResult,
  type DeliveryService,
  type DeliveryServiceState,
} from '@/lib/restaurant-delivery-api'
import { BoundaryBanner, RestaurantPage } from '@/v8/restaurant/common-a/public/frame/index'
import OrdersBoard, { DeliveryOverview, OrderStateTabs } from './orders'
import { CancelOrderDialog, OrderDetailDialog } from './order-detail'
import HistoryBoard from './history'
import { useConfirmDeliveryResult } from './confirm-result'
import { leavesPendingResult, pendingBlockReason } from './pending-result'
import SoldOutBoard, { IntakeStopDialog } from './bulk'
import { intakeStopSelection } from './intake-stop-selection'
import { DASH, errorMessage, formatClock, formatHourMinute, storeToday } from './format'
import { useUberConnection } from './use-uber-connection'
import { useLineDelivery } from '@/lib/use-line-delivery-on'
import LineDeliveryScreen from './line'
import DeliveryTabs from './line/tabs'
import styles from './delivery.module.css'
import { intakeAutoSendingNotice, intakeConflictNotice, intakeResultNotice, latestSync } from './intake-sync'
import { intakeAutoSendingOf, isIntakeConflict, useIntakeCheck, useIntakeSync } from './use-intake-sync'
import { intakeActionReason, intakeContextReason, intakeOperationReason, type IntakeAccess } from './intake-access'
import {
  claimDeliveryOrderInFlight,
  clearPersistedDeliveryBulkNotice,
  hasPersistedUnconfirmedDeliveryBulkNotice,
  isDeliveryOrderInFlight,
  releaseDeliveryOrderInFlight,
  resolvePersistedUnconfirmedOrder,
  useDeliveryBulkAccept,
  usePersistedDeliveryBulkNotice,
  type DeliveryNoticeState,
} from './bulk-accept'
import { formatNumber } from '@/lib/format'

/** 板の印（撮影と見張りの試験が読む）。 */
const VIEW_BOARDS = {
  orders: 'kDQHr',
  history: 'OzHLO',
  'sold-out': 'h7OeT',
} as const

/** 同じ店で同時に走らせる受付の操作は1つだけ。 */
type IntakeJob = { kind: 'stop' | 'resume' | 'check'; service?: DeliveryService }

type DeliveryView = keyof typeof VIEW_BOARDS

const TABS: DeliveryOrderTab[] = ['all', 'new', 'cooking', 'handed_over']

const TITLE_PROPS = {
  orders: {},
  history: { titleSize: 'sub' },
  'sold-out': { titleSize: 'sub' },
} as const

/** 自動で読み直す間（絵の「30秒ごとに自動更新」）。予約一覧と同じ間にする。 */
const REFRESH_MS = 30_000

/** 板の頭。題と説明は絵の文のまま。 */
const PAGE_META: Record<DeliveryView, { title: string; description: string }> = {
  orders: {
    title: 'デリバリー受注',
    description: '新着注文を受け付け、調理と受け渡しの状態を進められます。注文履歴と売上も確認できます。利用できる操作はサービスの接続状態によって異なります。',
  },
  history: {
    title: '注文履歴・売上',
    description: '日付とサービスを指定して、過去の注文と売上を確認できます',
  },
  'sold-out': {
    title: '品切れ一括設定',
    description: '保存済みの商品を確認できます。Uber Eats を含む商品の品切れ・販売再開・メニュー同期はまだ利用できません',
  },
}

const subscribeSessionSnapshot = (listener: () => void) => {
  window.addEventListener(SESSION_SNAPSHOT_CHANGED, listener)
  return () => window.removeEventListener(SESSION_SNAPSHOT_CHANGED, listener)
}
const getServerSessionSnapshot = () => null

function DeliveryInner() {
  const searchParams = useSearchParams()
  const samePageUrl = useSamePageUrl()
  const { selectedAccountId, setSelectedAccountId, loading: accountLoading } = useAccount()
  const role = useStaffRole()
  const { failed: roleFailed } = useStaffIdentityLoad()
  const preparing = usePreparingDialog({ note: 'Uber Eats の個別注文操作は、一覧で利用可能と確認できた店舗で使えます。営業状態の変更・メニュー同期・一括受付はまだ利用できません。' })
  /* 閲覧のみの人には送るボタンを置かず、閲覧のみの帯を出す（Worker側の 403 が最後の守り）。役割を読み込む前も置かない。 */
  const sessionSnapshot = useSyncExternalStore(subscribeSessionSnapshot, readPermissionSessionSnapshot, getServerSessionSnapshot)
  const intakeLockedReason = role === null
    ? undefined
    : sessionSnapshot?.impersonation?.mode === 'read'
      ? PERMISSION_LOCK_REASON.impersonation
      : permissionLockReason(role, canManageRole(role), 'manager')
  const canManage = role !== null && canManageRole(role) && !intakeLockedReason
  // 接続情報の読み口も管理者専用。閲覧のみでは照会せず、接続未確認として扱う。
  const uberConnectionStatus = useUberConnection(canManage ? selectedAccountId : null)

  /* ── URL から今の見た目を決める ───────────────────────────── */
  const requestedView = searchParams.get('view')
  const view: DeliveryView = requestedView && Object.prototype.hasOwnProperty.call(VIEW_BOARDS, requestedView)
    ? (requestedView as DeliveryView)
    : 'orders'
  const requestedTab = searchParams.get('tab') as DeliveryOrderTab | null
  const tab: DeliveryOrderTab = requestedTab && TABS.includes(requestedTab) ? requestedTab : 'new'
  const orderId = searchParams.get('id')
  const cancelKey = JSON.stringify([selectedAccountId, orderId])
  const cancelScope = useRef({ key: cancelKey })
  if (cancelScope.current.key !== cancelKey) cancelScope.current = { key: cancelKey }
  const openedCancelScope = useRef<typeof cancelScope.current | null>(null)
  const cancelTicket = useRef<object | null>(null)
  const renderedCancelTicket = cancelTicket.current

  const meta = PAGE_META[view]
  usePageTitle(meta.title)
  usePageCrumbs(view === 'orders'
    ? [{ label: 'ダッシュボード', href: '/' }]
    : [{ label: 'デリバリー受注', href: '/restaurant-test/delivery' }])

  /* ── 注文一覧（kDQHr） ───────────────────────────────────── */
  const [data, setData] = useState<DeliveryOrdersData | null>(null)
  const [dataAccountId, setDataAccountId] = useState<string | null>(null)
  const latestLoadedRef = useRef<{ accountId: string; data: DeliveryOrdersData } | null>(null)
  const ordersRequestId = useRef(0)
  const [page, setPage] = useState(1)
  const [perPage, setPerPage] = useState(DEFAULT_PAGE_SIZE)
  const prevTabRef = useRef(tab)
  const effectivePage = prevTabRef.current !== tab ? 1 : page
  if (prevTabRef.current !== tab) {
    prevTabRef.current = tab
    if (page !== 1) setPage(1)
  }
  const latestLoadTaskRef = useRef<{
    id: number
    accountId: string
    tab: DeliveryOrderTab
    page: number
    perPage: number
    promise: Promise<DeliveryOrdersData | null>
  } | null>(null)
  const clampedOrdersPageRef = useRef<{
    accountId: string
    tab: DeliveryOrderTab
    page: number
    perPage: number
  } | null>(null)
  const liveQueryRef = useRef({ selectedAccountId, tab, page: effectivePage, perPage })
  liveQueryRef.current = { selectedAccountId, tab, page: effectivePage, perPage }
  const [stores, setStores] = useState<RestaurantStore[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [loadedAt, setLoadedAt] = useState<number | null>(null)
  const [autoRefreshFailed, setAutoRefreshFailed] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [localNotice, setLocalNotice] = useState<DeliveryNoticeState | null>(null)
  const persistedBulkNotice = usePersistedDeliveryBulkNotice(selectedAccountId)
  const notice = localNotice ?? persistedBulkNotice
  const setNotice = useCallback((next: DeliveryNoticeState | null) => {
    setLocalNotice(next)
    if (next !== null && !hasPersistedUnconfirmedDeliveryBulkNotice(liveQueryRef.current.selectedAccountId)) {
      clearPersistedDeliveryBulkNotice(liveQueryRef.current.selectedAccountId)
    }
  }, [])
  useEffect(() => {
    setLocalNotice(null)
    setAutoRefreshFailed(false)
    setPage(1)
  }, [selectedAccountId])
  const noticeRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!notice || (notice.tone !== 'warn' && notice.tone !== 'danger')) return
    noticeRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [notice])
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null)
  const intakeBusy = useRef(new Map<string, IntakeJob>())
  const [intakeJobs, setIntakeJobs] = useState(() => new Map<string, IntakeJob>())
  const intakeStoreId = dataAccountId === selectedAccountId ? data?.store.id ?? null : null
  const currentIntakeJob = intakeStoreId ? intakeJobs.get(intakeStoreId) : undefined
  const busyService = currentIntakeJob?.kind === 'resume' ? currentIntakeJob.service ?? null : null
  const claimIntake = useCallback((storeId: string, job: IntakeJob) => {
    if (intakeBusy.current.has(storeId)) return false
    intakeBusy.current.set(storeId, job)
    setIntakeJobs(new Map(intakeBusy.current))
    return true
  }, [])
  const releaseIntake = useCallback((storeId: string, job: IntakeJob) => {
    if (intakeBusy.current.get(storeId) !== job) return
    intakeBusy.current.delete(storeId)
    setIntakeJobs(new Map(intakeBusy.current))
  }, [])

  /* ── 注文の詳細（hjdqV）とキャンセル（dgeTy） ─────────────── */
  const [detail, setDetail] = useState<DeliveryOrderDetailData | null>(null)
  const [detailAccountId, setDetailAccountId] = useState<string | null>(null)
  const detailRequestId = useRef(0)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailBusy, setDetailBusy] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [cancelTarget, setCancelTarget] = useState<DeliveryOrderDetailData['order'] | null>(null)
  const [cancelReason, setCancelReason] = useState<DeliveryCancelReasonCode>('out_of_stock')
  const [cancelBusy, setCancelBusy] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null)
  useEffect(() => { setCancelOpen(false); setCancelBusy(false); setCancelError(null) }, [cancelKey])

  /* ── 注文履歴・売上（OzHLO） ─────────────────────────────── */
  const [history, setHistory] = useState<DeliveryHistoryData | null>(null)
  const historyRequestId = useRef(0)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [historyDate, setHistoryDate] = useState(() => storeToday())
  const [historyService, setHistoryService] = useState<DeliveryService | ''>('')
  const [historyPage, setHistoryPage] = useState(1)
  const [historyPerPage, setHistoryPerPage] = useState(DEFAULT_PAGE_SIZE)
  const clampedHistoryPageRef = useRef<{
    accountId: string
    date: string
    service: DeliveryService | ''
    page: number
    perPage: number
  } | null>(null)
  const [csvBusy, setCsvBusy] = useState(false)
  const csvBusyRef = useRef(false)
  const [csvNote, setCsvNote] = useState<string | null>(null)

  /* ── 品切れ一括設定（h7OeT） ─────────────────────────────── */
  const [items, setItems] = useState<DeliveryMenuItem[] | null>(null)
  const [itemsStore, setItemsStore] = useState<{ accountId: string; storeId: string } | null>(null)
  const [itemsLoading, setItemsLoading] = useState(false)
  const [itemsError, setItemsError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [soldOutOnly, setSoldOutOnly] = useState(false)
  const [selectedItems, setSelectedItems] = useState<string[]>([])
  const [itemsPage, setItemsPage] = useState(1)
  const [itemsPerPage, setItemsPerPage] = useState(DEFAULT_PAGE_SIZE)
  const [busyItemId, setBusyItemId] = useState<string | null>(null)

  /* ── 受付の一括停止（XCVGd） ─────────────────────────────── */
  const [stopOpen, setStopOpen] = useState(false)
  const [stopSnapshot, setStopSnapshot] = useState<{ storeId: string; services: DeliveryServiceState[] } | null>(null)
  const [stopSelected, setStopSelected] = useState<DeliveryService[]>([])
  const [stopPreset, setStopPreset] = useState<DeliveryIntakeStopPreset | ''>('')
  const stopBusy = currentIntakeJob?.kind === 'stop'
  const [stopError, setStopError] = useState<string | null>(null)

  const intakeScope = useMemo(() => ({ selectedAccountId, canManage }), [selectedAccountId, canManage])
  const intakeReady = !accountLoading && !loading && !error && dataAccountId === selectedAccountId
  const intakeAccess: IntakeAccess & { storeId: string | null } = { scope: intakeScope, accountId: selectedAccountId, storeId: intakeStoreId, canManage, roleKnown: role !== null, roleFailed, ready: intakeReady && Boolean(intakeStoreId), services: data?.services ?? [] }
  const currentIntake = useRef(intakeAccess)
  const intakeMounted = useRef(false)
  useLayoutEffect(() => {
    intakeMounted.current = true
    currentIntake.current = intakeAccess
    return () => { intakeMounted.current = false; currentIntake.current = { ...currentIntake.current, ready: false } }
  })
  const [stopScope, setStopScope] = useState<object | null>(null)
  const openedStopScope = useRef<typeof intakeScope | null>(null)
  const stopTicket = useRef<object | null>(null)
  const renderedStopTicket = stopTicket.current
  useEffect(() => {
    if (!openedStopScope.current || (openedStopScope.current.selectedAccountId === selectedAccountId && (role === null || canManage))) return
    openedStopScope.current = null
    stopTicket.current = null
    setStopScope(null)
    setStopOpen(false)
    setStopSelected([])
    setStopPreset('')
    setStopError(null)
  }, [selectedAccountId, role, canManage])
  const intakeDisabledReason = intakeReady ? undefined : '注文の状態を読み直してから操作してください。'
  const stoppable = (data?.services ?? []).filter(state => !intakeActionReason(state, 'stop'))
  const bulkStopReason = intakeDisabledReason ?? (stoppable.length ? undefined : '接続済みで受付中のサービスがありません。')
  const stopReason = stopOpen ? intakeContextReason(intakeAccess, stopScope ?? intakeScope) : undefined

  /* 404 は「店舗が無い」ことなので、他の失敗と文を分ける（Googleビジネスと同じ）。 */
  const ordersErrorText = useCallback((err: unknown) => (
    err instanceof ApiError && err.status === 404
      ? 'このLINEアカウントには店舗が紐付いていません。先に店舗管理でLINEアカウントを割り当ててください。'
      : errorMessage(err, '注文を読み込めませんでした。')
  ), [])

  /**
   * 注文一覧の読み込み（見ている1ページ分＋集計だけをサーバーから取る）。
   * `silent` のときは回る印を出さず、30秒ごとの自動読み直しが失敗したときは
   * 最後に読めた時刻の内容であることを既存の Notice で知らせる。
   */
  const loadOrders = useCallback(async (silent = false, autoRefresh = false): Promise<DeliveryOrdersData | null> => {
    const requestId = ++ordersRequestId.current
    const requestedAccountId = selectedAccountId
    const requestedTab = tab
    const requestedPerPage = Number.isFinite(perPage) && perPage >= 1 ? Math.trunc(perPage) : DEFAULT_PAGE_SIZE
    const requestedPage = Number.isFinite(effectivePage) && effectivePage >= 1 ? Math.trunc(effectivePage) : 1
    const requestedOffset = (requestedPage - 1) * requestedPerPage
    if (!silent) {
      setDataAccountId(null)
      latestLoadedRef.current = null
      setAutoRefreshFailed(false)
    }
    if (!requestedAccountId) {
      latestLoadedRef.current = null
      latestLoadTaskRef.current = null
      setData(null)
      setStores([])
      setLoading(false)
      return null
    }
    if (!silent) {
      setLoading(true)
      setError('')
    }
    const followActiveReload = (): Promise<DeliveryOrdersData | null> | null => {
      const newer = latestLoadTaskRef.current
      if (
        newer
        && newer.id !== requestId
        && newer.accountId === liveQueryRef.current.selectedAccountId
        && newer.tab === liveQueryRef.current.tab
        && newer.page === liveQueryRef.current.page
        && newer.perPage === liveQueryRef.current.perPage
      ) {
        return newer.promise
      }
      return null
    }
    const orderParams: { tab: DeliveryOrderTab; limit?: number; offset?: number } = {
      tab: requestedTab,
      ...(requestedPerPage !== DEFAULT_PAGE_SIZE ? { limit: requestedPerPage } : {}),
      ...(requestedOffset > 0 ? { offset: requestedOffset } : {}),
    }
    const run = async (): Promise<DeliveryOrdersData | null> => {
      try {
        const [orders, snapshot] = await Promise.all([
          restaurantDeliveryApi.orders(requestedAccountId, orderParams),
          restaurantTestApi.snapshot(requestedAccountId).catch(() => null),
        ])
        if (requestId !== ordersRequestId.current) {
          return await (followActiveReload() ?? Promise.resolve(null))
        }
        /* 到着時に画面のアカウント・タブ・ページが変わっていたら、古い応答を今の画面へ並べない。 */
        if (
          liveQueryRef.current.selectedAccountId !== requestedAccountId
          || liveQueryRef.current.tab !== requestedTab
          || liveQueryRef.current.page !== requestedPage
          || liveQueryRef.current.perPage !== requestedPerPage
        ) {
          return await (followActiveReload() ?? Promise.resolve(null))
        }
        if (typeof orders.offset === 'number') {
          const serverPage = Math.floor(orders.offset / requestedPerPage) + 1
          if (serverPage !== requestedPage) {
            clampedOrdersPageRef.current = {
              accountId: requestedAccountId,
              tab: requestedTab,
              page: serverPage,
              perPage: requestedPerPage,
            }
            liveQueryRef.current = { ...liveQueryRef.current, page: serverPage }
            setPage(serverPage)
          }
        }
        latestLoadedRef.current = { accountId: requestedAccountId, data: orders }
        setData(orders)
        setDataAccountId(requestedAccountId)
        setStores(snapshot?.data.stores ?? [])
        setLoadedAt(Date.now())
        setAutoRefreshFailed(false)
        /* 一覧を読んだ時の時刻で期限を見る（30秒ごとの更新を待つと、過ぎた期限を見落とす）。 */
        setNowMs(Date.now())
        setError('')
        return orders
      } catch (err) {
        if (
          requestId !== ordersRequestId.current
          || liveQueryRef.current.selectedAccountId !== requestedAccountId
          || liveQueryRef.current.tab !== requestedTab
          || liveQueryRef.current.page !== requestedPage
          || liveQueryRef.current.perPage !== requestedPerPage
        ) {
          return await (followActiveReload() ?? Promise.resolve(null))
        }
        if (silent && latestLoadedRef.current !== null) {
          if (autoRefresh) {
            setAutoRefreshFailed(true)
          }
          return null
        }
        latestLoadedRef.current = null
        setData(null)
        setDataAccountId(null)
        setError(ordersErrorText(err))
        return null
      } finally {
        if (requestId === ordersRequestId.current) setLoading(false)
      }
    }
    const promise = run()
    latestLoadTaskRef.current = {
      id: requestId,
      accountId: requestedAccountId,
      tab: requestedTab,
      page: requestedPage,
      perPage: requestedPerPage,
      promise,
    }
    return promise
  }, [selectedAccountId, tab, effectivePage, perPage, ordersErrorText])

  const uberOrderActionsEnabled = dataAccountId === selectedAccountId
    && data?.services.find((state) => state.service === 'ubereats')?.orderActionsEnabled === true

  useEffect(() => {
    const clamped = clampedOrdersPageRef.current
    if (
      clamped
      && clamped.accountId === selectedAccountId
      && clamped.tab === tab
      && clamped.page === effectivePage
      && clamped.perPage === perPage
    ) {
      clampedOrdersPageRef.current = null
      return
    }
    clampedOrdersPageRef.current = null
    void loadOrders(latestLoadedRef.current?.accountId === selectedAccountId && latestLoadedRef.current?.data.tab === tab)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadOrders])

  /* 30秒ごとに読み直し、経過の列も進める。 */
  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now())
      void loadOrders(true, true)
    }, REFRESH_MS)
    return () => clearInterval(timer)
  }, [loadOrders])

  /*
   * 画面上の店舗選択（snapshot の stores）と、実際に注文を受け付ける店舗（orders の data.store）を突き合わせる。
   * 店舗選択に出てくる店舗 ID と注文一覧の店舗 ID が一致したときだけ操作対象とし、
   * 確認の窓に出す店舗名も選択中の店舗の名前と必ず同じにする。
   */
  const currentStoreId = useMemo(() => (
    stores.find((item) => item.line_account_id === selectedAccountId)?.id
      ?? stores.find((item) => item.id === data?.store.id)?.id
      ?? ''
  ), [stores, selectedAccountId, data])

  const resolvedStore = useMemo(() => {
    if (dataAccountId !== selectedAccountId || !data?.store.id) return null
    if (!currentStoreId) return data.store
    const matched = stores.find((item) => item.id === currentStoreId) ?? null
    if (!matched || matched.id !== data.store.id) return null
    return { id: data.store.id, name: matched.name.trim() || data.store.name }
  }, [dataAccountId, selectedAccountId, data, stores, currentStoreId])

  const bulkAcceptState = useDeliveryBulkAccept({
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
  })

  const loadDetail = useCallback(async (id: string, silent = false) => {
    const requestId = ++detailRequestId.current
    setDetailAccountId(null)
    if (!selectedAccountId) {
      setDetail(null)
      return
    }
    if (!silent) {
      setDetailLoading(true)
      setDetailError(null)
    }
    try {
      const next = await restaurantDeliveryApi.order(selectedAccountId, id)
      if (requestId !== detailRequestId.current) return
      setDetail(next)
      setDetailAccountId(selectedAccountId)
      setDetailError(null)
    } catch (err) {
      if (requestId !== detailRequestId.current) return
      if (silent) return
      setDetail(null)
      setDetailAccountId(null)
      setDetailError(errorMessage(err, '注文を読み込めませんでした。'))
    } finally {
      if (!silent && requestId === detailRequestId.current) setDetailLoading(false)
    }
  }, [selectedAccountId])

  useEffect(() => {
    if (!orderId) {
      setDetail(null)
      setDetailAccountId(null)
      setDetailError(null)
      setCancelOpen(false)
      cancelTicket.current = null
      return
    }
    void loadDetail(orderId)
  }, [orderId, loadDetail])

  const currentDetail = detailAccountId === selectedAccountId ? detail : null

  /* 送信中の注文を開いている間は、一覧の読み直しに合わせて詳細も読み直す（終わったら操作できるようにする）。 */
  const openPendingSending = currentDetail?.order.pendingResult?.state === 'in_progress' ? currentDetail.order.id : null
  useEffect(() => {
    if (openPendingSending && openPendingSending === orderId) void loadDetail(openPendingSending, true)
    // 読み直しのきっかけは、一覧を読み終えた時だけにする。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedAt])

  const confirmResult = useConfirmDeliveryResult({ selectedAccountId, openOrderId: orderId, canManage, store: resolvedStore, loadOrders, loadDetail, setNotice })

  const loadHistory = useCallback(async () => {
    const requestId = ++historyRequestId.current
    setCsvNote(null)
    if (!selectedAccountId) {
      setHistory(null)
      setHistoryError(null)
      setHistoryLoading(false)
      return
    }
    setHistoryLoading(true)
    setHistoryError(null)
    try {
      const requestedAccountId = selectedAccountId
      const safePerPage = Number.isFinite(historyPerPage) && historyPerPage >= 1 ? Math.trunc(historyPerPage) : DEFAULT_PAGE_SIZE
      const safePage = Number.isFinite(historyPage) && historyPage >= 1 ? Math.trunc(historyPage) : 1
      const requestedOffset = (safePage - 1) * safePerPage
      const next = await restaurantDeliveryApi.history(requestedAccountId, {
        from: historyDate,
        to: historyDate,
        ...(historyService ? { service: historyService } : {}),
        ...(safePerPage !== DEFAULT_PAGE_SIZE ? { limit: safePerPage } : {}),
        ...(requestedOffset > 0 ? { offset: requestedOffset } : {}),
      })
      if (requestId !== historyRequestId.current) return
      if (typeof next.offset === 'number') {
        const serverPage = Math.floor(next.offset / safePerPage) + 1
        if (serverPage !== safePage) {
          clampedHistoryPageRef.current = {
            accountId: requestedAccountId,
            date: historyDate,
            service: historyService,
            page: serverPage,
            perPage: safePerPage,
          }
          setHistoryPage(serverPage)
        }
      }
      setHistory(next)
    } catch (err) {
      if (requestId !== historyRequestId.current) return
      setHistory(null)
      setHistoryError(errorMessage(err, '注文履歴を読み込めませんでした。'))
    } finally {
      if (requestId === historyRequestId.current) setHistoryLoading(false)
    }
  }, [selectedAccountId, historyDate, historyService, historyPage, historyPerPage])

  useEffect(() => {
    if (view !== 'history') return
    const clamped = clampedHistoryPageRef.current
    const safePerPage = Number.isFinite(historyPerPage) && historyPerPage >= 1 ? Math.trunc(historyPerPage) : DEFAULT_PAGE_SIZE
    const safePage = Number.isFinite(historyPage) && historyPage >= 1 ? Math.trunc(historyPage) : 1
    if (
      clamped
      && clamped.accountId === selectedAccountId
      && clamped.date === historyDate
      && clamped.service === historyService
      && clamped.page === safePage
      && clamped.perPage === safePerPage
    ) {
      clampedHistoryPageRef.current = null
      return
    }
    clampedHistoryPageRef.current = null
    void loadHistory()
    return () => { historyRequestId.current += 1 }
  }, [view, loadHistory, selectedAccountId, historyDate, historyService, historyPage, historyPerPage])

  const loadItems = useCallback(async () => {
    if (!selectedAccountId) return
    setItemsLoading(true)
    setItemsError(null)
    try {
      const next = await restaurantDeliveryApi.menuItems(selectedAccountId)
      if (currentIntake.current.scope !== intakeScope) return
      setItems(next.items)
      setItemsStore({ accountId: selectedAccountId, storeId: next.store.id })
    } catch (err) {
      if (currentIntake.current.scope !== intakeScope) return
      setItems(null)
      setItemsError(errorMessage(err, '商品を読み込めませんでした。'))
    } finally {
      if (currentIntake.current.scope === intakeScope) setItemsLoading(false)
    }
  }, [selectedAccountId, intakeScope])

  useEffect(() => {
    if (view !== 'sold-out') return
    void loadItems()
  }, [view, loadItems])

  /* ── 画面の移動（読み直しが起きない書き換え） ───────────────── */
  const go = useCallback((
    params: Record<string, string | undefined>,
    mode: 'push' | 'replace' = 'push',
  ) => {
    const next = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) if (value) next.set(key, value)
    const search = next.toString()
    const href = `/restaurant-test/delivery${search ? `?${search}` : ''}`
    if (mode === 'replace') samePageUrl.replace(href)
    else samePageUrl.push(href)
  }, [samePageUrl])

  /* タブ選択操作ではページを1へ戻して読み込みを1回にまとめる。 */
  const switchTab = useCallback((nextTab: DeliveryOrderTab) => {
    setPage(1)
    go({ tab: nextTab === 'new' ? undefined : nextTab })
  }, [go])

  const viewParam = view === 'orders' ? undefined : view
  const tabParam = tab === 'new' ? undefined : tab

  const openOrder = useCallback((id: string) => {
    go({ view: viewParam, tab: tabParam, id })
  }, [go, viewParam, tabParam])

  const closeDetail = useCallback(() => {
    setCancelOpen(false)
    go({ view: viewParam, tab: tabParam }, 'replace')
  }, [go, viewParam, tabParam])

  /* ── 送信（一覧と詳細のどちらからでも同じ道を通る） ─────────── */
  const runOrderAction = useCallback(async (
    order: DeliveryOrderSummary | DeliveryOrderDetailData['order'],
    action: (accountId: string, orderId: string, expectedVersion?: number) => Promise<DeliveryOrderMutationData>,
    successText: string,
    fallback: string,
  ) => {
    const id = order.id
    if (bulkAcceptState.isCurrentStoreBusy()) {
      setNotice({ tone: 'warn', text: 'まとめて受け付けを実行中です。終わってから操作してください。' })
      return
    }
    if (isDeliveryOrderInFlight(id, selectedAccountId)) {
      setNotice({ tone: 'warn', text: 'この注文を送信中です。終わってから操作してください。' })
      return
    }
    if (bulkAcceptState.selectionDisabledReason) {
      setNotice({ tone: 'warn', text: `${bulkAcceptState.selectionDisabledReason}。` })
      return
    }
    if (order.pendingResult) {
      setNotice({ tone: 'warn', text: `${pendingBlockReason(order.pendingResult)}。` })
      return
    }
    if (currentIntake.current.scope !== intakeScope || !currentIntake.current.canManage) return
    if (!Number.isSafeInteger(order.version)) { setNotice({ tone: 'danger', text: '注文を読み直してから操作してください。' }); return }
    if (
      !canManage
      || !selectedAccountId
      || !order
      || (order.service === 'ubereats' && !uberOrderActionsEnabled)
    ) return
    const flightToken = claimDeliveryOrderInFlight({
      accountId: selectedAccountId,
      storeId: resolvedStore?.id ?? null,
      orderId: id,
      source: 'single',
    })
    setBusyOrderId(id)
    setDetailBusy(true)
    if (!hasPersistedUnconfirmedDeliveryBulkNotice(selectedAccountId)) {
      clearPersistedDeliveryBulkNotice(selectedAccountId)
    }
    setNotice(null)
    try {
      await action(selectedAccountId, id, order.version)
      resolvePersistedUnconfirmedOrder(selectedAccountId, id)
      setNotice({ tone: 'success', text: successText })
      await loadOrders(true)
      if (orderId === id) await loadDetail(id, true)
    } catch (err) {
      setNotice({ tone: 'danger', text: errorMessage(err, fallback) })
      if (leavesPendingResult(err)) {
        await loadOrders(true)
        if (orderId === id) await loadDetail(id, true)
      }
    } finally {
      releaseDeliveryOrderInFlight(flightToken)
      setBusyOrderId(null)
      setDetailBusy(false)
    }
  }, [canManage, intakeScope, selectedAccountId, resolvedStore, uberOrderActionsEnabled, loadOrders, loadDetail, orderId, bulkAcceptState.isCurrentStoreBusy, bulkAcceptState.selectionDisabledReason, setNotice])

  const acceptOrder = useCallback((order: DeliveryOrderSummary | DeliveryOrderDetailData['order']) => {
    void runOrderAction(
      order,
      restaurantDeliveryApi.accept,
      '注文を受け付けました。',
      '注文を受け付けられませんでした。',
    )
  }, [runOrderAction])

  const rejectOrder = useCallback((order: DeliveryOrderSummary | DeliveryOrderDetailData['order']) => {
    void runOrderAction(
      order,
      restaurantDeliveryApi.reject,
      '注文を拒否しました。',
      '注文を拒否できませんでした。',
    )
  }, [runOrderAction])

  const readyOrder = useCallback((order: DeliveryOrderSummary | DeliveryOrderDetailData['order']) => {
    void runOrderAction(
      order,
      restaurantDeliveryApi.ready,
      '準備完了にしました。',
      '準備完了にできませんでした。',
    )
  }, [runOrderAction])

  const handOverOrder = useCallback((order: DeliveryOrderSummary | DeliveryOrderDetailData['order']) => {
    void runOrderAction(
      order,
      restaurantDeliveryApi.handOver,
      '受け渡し済みにしました。',
      '受け渡し済みにできませんでした。',
    )
  }, [runOrderAction])

  /* 詳細を開いた後に一覧の読み直しで確認待ちになった時も、送る前に止める。 */
  const pendingOf = useCallback((order: { id: string; pendingResult?: DeliveryPendingResult | null }) => (
    order.pendingResult ?? data?.orders.find((item) => item.id === order.id)?.pendingResult ?? null
  ), [data])

  const submitCancel = useCallback(async () => {
    const order = cancelTarget
    if (
      !canManage
      || !selectedAccountId
      || openedCancelScope.current !== cancelScope.current
      || !order
      || (order.service === 'ubereats' && !uberOrderActionsEnabled)
    ) return
    if (bulkAcceptState.isCurrentStoreBusy()) {
      setCancelError('まとめて受け付けを実行中です。終わってから操作してください。')
      return
    }
    if (isDeliveryOrderInFlight(order.id, selectedAccountId)) {
      setCancelError('この注文を送信中です。終わってから操作してください。')
      return
    }
    if (bulkAcceptState.selectionDisabledReason) {
      setCancelError(`${bulkAcceptState.selectionDisabledReason}。`)
      return
    }
    const pending = pendingOf(order)
    if (pending) {
      setCancelError(`${pendingBlockReason(pending)}。`)
      return
    }
    const requestScope = cancelScope.current
    const flightToken = claimDeliveryOrderInFlight({
      accountId: selectedAccountId,
      storeId: resolvedStore?.id ?? null,
      orderId: order.id,
      source: 'single',
    })
    setCancelBusy(true)
    setCancelError(null)
    try {
      await restaurantDeliveryApi.cancel(selectedAccountId, order.id, cancelReason, order.version)
      resolvePersistedUnconfirmedOrder(selectedAccountId, order.id)
      if (requestScope !== cancelScope.current) return
      cancelTicket.current = null
      setCancelOpen(false)
      setNotice({ tone: 'success', text: '注文をキャンセルしました。' })
      await loadOrders(true)
      closeDetail()
    } catch (err) {
      if (requestScope !== cancelScope.current) return
      if (leavesPendingResult(err)) {
        /* もう一度キャンセルを送らせず、確認待ちの詳細へ戻す。 */
        cancelTicket.current = null
        setCancelOpen(false)
        setNotice({ tone: 'danger', text: errorMessage(err, 'キャンセルできたか確認できませんでした。') })
        await Promise.all([loadOrders(true), loadDetail(order.id, true)])
        return
      }
      setCancelError(errorMessage(err, 'キャンセルできませんでした。'))
    } finally {
      releaseDeliveryOrderInFlight(flightToken)
      if (requestScope === cancelScope.current) setCancelBusy(false)
    }
  }, [canManage, selectedAccountId, resolvedStore, cancelTarget, cancelReason, pendingOf, uberOrderActionsEnabled, loadOrders, loadDetail, closeDetail, bulkAcceptState.isCurrentStoreBusy, bulkAcceptState.selectionDisabledReason, setNotice])

  /* ── 受付の停止・再開 ───────────────────────────────────── */
  const syncData = dataAccountId === selectedAccountId ? data : null
  const waitForSync = useIntakeSync({ data: syncData, enabled: view === 'orders', reload: loadOrders, notice: localNotice, setNotice })
  const recordIntakeCheck = useIntakeCheck({ reload: loadOrders, setNotice })
  const showIntakeResult = useCallback((direction: 'stop' | 'resume', applied: DeliveryService[], failed: DeliveryService[], sync: Partial<Record<DeliveryService, DeliveryIntakeSync>> | undefined, latest: DeliveryOrdersData | null, unsure: DeliveryService[] = []) => {
    const result = intakeResultNotice({ direction, applied, failed, unsure, sync: latestSync(sync, latest?.services ?? null) })
    waitForSync(result.notice, result.awaiting, direction, latest ? null : latestLoadedRef.current?.data ?? null)
  }, [waitForSync])
  const openStop = useCallback((service?: DeliveryService) => {
    const current = currentIntake.current
    const reason = service
      ? intakeOperationReason(current, intakeScope, [service], 'stop')
      : intakeContextReason(current, intakeScope)
    if (reason || (current.storeId && intakeBusy.current.has(current.storeId))) { setNotice({ tone: 'warn', text: reason ?? '受付の変更が終わるまでお待ちください。' }); return }
    if (!data?.store.id || dataAccountId !== selectedAccountId) { setNotice({ tone: 'warn', text: '店舗の状態を読み直してください。' }); return }
    setStopSnapshot({ storeId: data.store.id, services: current.services.map((state) => ({ ...state })) })
    openedStopScope.current = intakeScope
    stopTicket.current = {}
    setStopScope(intakeScope)
    setStopSelected(service ? [service] : [])
    setStopPreset('')
    setStopError(null)
    setStopOpen(true)
  }, [intakeScope, data, dataAccountId, selectedAccountId])

  const stopServices = intakeReady ? data?.services ?? [] : []
  const stopInput = useRef({ open: stopOpen, openedScope: openedStopScope.current, selection: intakeStopSelection(stopServices, stopSelected, stopPreset), snapshot: stopSnapshot, reload: loadOrders })
  stopInput.current = { open: stopOpen, openedScope: openedStopScope.current, selection: intakeStopSelection(stopServices, stopSelected, stopPreset), snapshot: stopSnapshot, reload: loadOrders }
  const submitStop = useCallback(async () => {
    const current = currentIntake.current
    const { open, openedScope, selection, snapshot, reload } = stopInput.current
    if (current.scope !== intakeScope) return
    if (!openedScope || openedScope.selectedAccountId !== current.accountId) {
      setStopOpen(false)
      stopTicket.current = null
      setStopSelected([])
      setStopPreset('')
      return
    }
    if (!open || snapshot !== stopSnapshot || selection.problem || !selection.preset || (current.storeId && intakeBusy.current.has(current.storeId))) return
    const reason = intakeOperationReason(current, openedScope, selection.services, 'stop')
    if (reason) { setStopError(reason); return }
    const accountId = current.accountId!
    const storeId = current.storeId!
    const expectedStates = selection.services.map((service) => stopSnapshot?.services.find((state) => state.service === service))
    if (!stopSnapshot || stopSnapshot.storeId !== storeId || expectedStates.some((state) => !state || !Number.isSafeInteger(state.version) || typeof state.target !== 'string')) { setStopError('送り先を確認できません。接続設定とサービスの状態を確認してください。'); return }
    const confirmation = { expectedStoreId: stopSnapshot.storeId, expectedStates: expectedStates.map((state) => ({ service: state!.service, version: state!.version!, target: state!.target! })) }
    const job = { kind: 'stop' as const }
    if (!claimIntake(storeId, job)) return
    setStopError(null)
    try {
      const result = await restaurantDeliveryApi.stopIntake(accountId, selection.services, selection.preset, confirmation)
      if (!intakeMounted.current || currentIntake.current.scope !== intakeScope) return
      stopTicket.current = null
      setStopOpen(false)
      const latest = await reload(true)
      if (!intakeMounted.current || currentIntake.current.scope !== intakeScope) return
      showIntakeResult('stop', result.stopped, result.failed.map((entry) => entry.service), result.sync, latest, result.unsure)
    } catch (err) {
      if (!intakeMounted.current || currentIntake.current.scope !== intakeScope) return
      const autoSending = intakeAutoSendingOf(err)
      if (autoSending) {
        /* 一部のサービスは止めていることがあるので、窓を閉じて読み直し、止めた分とまだ止めていない分を分けて伝える。 */
        stopTicket.current = null
        setStopOpen(false)
        const latest = await reload(true)
        if (!intakeMounted.current || currentIntake.current.scope !== intakeScope) return
        setNotice(intakeAutoSendingNotice({ direction: 'stop', applied: autoSending.stopped, autoSending: autoSending.autoSending, failed: autoSending.failed.map((entry) => entry.service), unsure: autoSending.unsure, sync: autoSending.sync ?? {}, latest: latest?.services ?? null }))
        return
      }
      if (!isIntakeConflict(err)) { setStopError(errorMessage(err, '受付を停止できませんでした。')); return }
      /* 窓が持っているのは古い版なので閉じ、今の状態を読み直して伝える。 */
      stopTicket.current = null
      setStopOpen(false)
      const latest = await reload(true)
      if (!intakeMounted.current || currentIntake.current.scope !== intakeScope) return
      setNotice(intakeConflictNotice(selection.services, latest?.services ?? null))
    } finally {
      releaseIntake(storeId, job)
    }
  }, [intakeScope, stopSnapshot, claimIntake, releaseIntake, showIntakeResult, setNotice])

  const resumeService = useCallback(async (service: DeliveryService) => {
    const current = currentIntake.current
    const reason = intakeOperationReason(current, intakeScope, [service], 'resume')
    if (reason || (current.storeId && intakeBusy.current.has(current.storeId))) { setNotice({ tone: 'warn', text: reason ?? '受付の変更が終わるまでお待ちください。' }); return }
    const accountId = current.accountId!
    const storeId = current.storeId!
    const job = { kind: 'resume' as const, service }
    if (!claimIntake(storeId, job)) return
    setNotice(null)
    try {
      const result = await restaurantDeliveryApi.resumeIntake(accountId, [service])
      if (!intakeMounted.current || currentIntake.current.scope !== intakeScope) return
      const latest = await loadOrders(true)
      if (!intakeMounted.current || currentIntake.current.scope !== intakeScope) return
      showIntakeResult('resume', result.resumed, result.failed.map((entry) => entry.service), result.sync, latest, result.unsure)
    } catch (err) {
      if (!intakeMounted.current || currentIntake.current.scope !== intakeScope) return
      const autoSending = intakeAutoSendingOf(err)
      if (autoSending) {
        const latest = await loadOrders(true)
        if (!intakeMounted.current || currentIntake.current.scope !== intakeScope) return
        setNotice(intakeAutoSendingNotice({ direction: 'resume', applied: autoSending.resumed, autoSending: autoSending.autoSending, failed: autoSending.failed.map((entry) => entry.service), unsure: autoSending.unsure, sync: autoSending.sync ?? {}, latest: latest?.services ?? null }))
        return
      }
      if (!isIntakeConflict(err)) { setNotice({ tone: 'danger', text: errorMessage(err, '受付を再開できませんでした。') }); return }
      const latest = await loadOrders(true)
      if (!intakeMounted.current || currentIntake.current.scope !== intakeScope) return
      setNotice(intakeConflictNotice([service], latest?.services ?? null))
    } finally {
      releaseIntake(storeId, job)
    }
  }, [intakeScope, loadOrders, claimIntake, releaseIntake, showIntakeResult, setNotice])

  /* 押した時に見ていた版と印を付けて送る。ほかの人の操作や自動の再開で変わっていたら、サーバーが断る。 */
  const checkService = useCallback(async (service: DeliveryService) => {
    const current = currentIntake.current
    const state = current.services.find((entry) => entry.service === service)
    const reason = intakeContextReason(current, intakeScope)
      ?? (current.storeId && intakeBusy.current.has(current.storeId) ? '受付の変更が終わるまでお待ちください。' : undefined)
      ?? (state?.sync === 'needs_check' && Number.isSafeInteger(state.version) && Number.isSafeInteger(state.checkMark) ? undefined : 'サービスの状態を読み直してから操作してください。')
    if (reason) { setNotice({ tone: 'warn', text: reason }); return }
    const storeId = current.storeId!
    const job: IntakeJob = { kind: 'check', service }
    if (!claimIntake(storeId, job)) return
    try {
      await recordIntakeCheck(current.accountId!, service, { expectedVersion: state!.version!, checkMark: state!.checkMark! }, () => intakeMounted.current && currentIntake.current.scope === intakeScope)
    } finally {
      releaseIntake(storeId, job)
    }
  }, [intakeScope, claimIntake, releaseIntake, recordIntakeCheck, setNotice])

  /* ── 品切れの送信 ───────────────────────────────────────── */
  const submitSoldOut = async (soldOut: boolean) => {
    if (currentIntake.current.scope !== intakeScope || !currentIntake.current.canManage) return
    if (!canManage || !selectedAccountId || soldOutRunner.blocked) return
    const accountId = selectedAccountId
    const ids = soldOutRunner.targets().map((item) => item.id)
    if (ids.length === 0) return
    let result: { updated: string[]; failed: unknown[] } | null = null
    setNotice(null)
    const out = await soldOutRunner.batch(ids, async (rows) => {
      if (!itemsStore || itemsStore.accountId !== accountId || rows.some((item) => !Number.isSafeInteger(item.version) || typeof item.target !== 'string')) throw new SoldOutTargetUnknown()
      const confirmation = { expectedStoreId: itemsStore.storeId, expectedItems: rows.map((item) => ({ id: item.id, version: item.version!, target: item.target! })) }
      result = await restaurantDeliveryApi.bulkSoldOut(accountId, rows.map((item) => item.id), soldOut, confirmation)
    })
    if (!out || out.interrupted) return
    const cause = out.failed[0]?.cause
    if (cause instanceof SoldOutTargetUnknown) { setNotice({ tone: 'danger', text: '送り先を確認できません。接続設定と商品を確認してください。' }); return }
    if (cause !== undefined) { setNotice({ tone: 'danger', text: errorMessage(cause, '品切れの設定を変更できませんでした。') }); return }
    const sent = result as { updated: string[]; failed: unknown[] } | null
    if (!sent) { setNotice({ tone: 'warn', text: '選んだ商品が一覧にありません。一覧を確かめてから、もう一度押してください。' }); return }
    setSelectedItems([])
    await loadItems()
    const done = sent.updated.length
    const word = soldOut ? '品切れにしました' : '販売を再開しました'
    setNotice(sent.failed.length === 0
      ? { tone: 'success', text: `${done}品を${word}。` }
      : { tone: 'warn', text: `${done}品を${word}。${sent.failed.length}品は変更できませんでした。もう一度お試しください。` })
  }

  const toggleOneSoldOut = useCallback(async (id: string, soldOut: boolean) => {
    if (currentIntake.current.scope !== intakeScope || !currentIntake.current.canManage) return
    if (!canManage || !selectedAccountId || !items?.some((item) => item.id === id && !item.services.some(({ service }) => service === 'ubereats'))) return
    const item = items?.find((entry) => entry.id === id)
    if (itemsStore?.accountId !== selectedAccountId || !item || !Number.isSafeInteger(item.version) || typeof item.target !== 'string') { setNotice({ tone: 'danger', text: '送り先を確認できません。接続設定と商品を確認してください。' }); return }
    const confirmation = { expectedStoreId: itemsStore.storeId, expectedItems: [{ id, version: item.version!, target: item.target }] }
    setBusyItemId(id)
    setNotice(null)
    try {
      const result = await restaurantDeliveryApi.bulkSoldOut(selectedAccountId, [id], soldOut, confirmation)
      if (currentIntake.current.scope !== intakeScope) return
      await loadItems()
      if (result.failed.length > 0) {
        setNotice({ tone: 'warn', text: '商品の状態を変更できませんでした。もう一度お試しください。' })
      }
    } catch (err) {
      if (currentIntake.current.scope === intakeScope) setNotice({ tone: 'danger', text: errorMessage(err, '商品の状態を変更できませんでした。') })
    } finally {
      setBusyItemId(null)
    }
  }, [canManage, items, itemsStore, selectedAccountId, loadItems, intakeScope])

  /* ── CSVで保存 ─────────────────────────────────────────── */
  const saveCsv = useCallback(async () => {
    if (!selectedAccountId || csvBusyRef.current) return
    const requestScope = currentIntake.current.scope
    csvBusyRef.current = true
    setCsvBusy(true)
    setCsvNote(null)
    setNotice(null)
    try {
      const result = await restaurantDeliveryApi.historyCsv(selectedAccountId, {
        from: historyDate,
        to: historyDate,
        ...(historyService ? { service: historyService } : {}),
      })
      if (!intakeMounted.current || currentIntake.current.scope !== requestScope) return
      if (result.truncated) {
        setCsvNote(`上限のため${result.returnedCount ?? 0}件まで保存しました（全${result.totalCount ?? 0}件）。期間やサービスを絞ってもう一度保存してください。`)
      } else {
        setNotice({ tone: 'success', text: 'CSVを保存しました。' })
      }
    } catch (err) {
      if (!intakeMounted.current || currentIntake.current.scope !== requestScope) return
      setNotice({ tone: 'danger', text: errorMessage(err, 'CSVを保存できませんでした。') })
    } finally {
      csvBusyRef.current = false
      if (intakeMounted.current) setCsvBusy(false)
    }
  }, [selectedAccountId, historyDate, historyService])

  /* ── 絞り込み（品切れ一括設定） ───────────────────────────── */
  const filteredItems = useMemo(() => {
    const list = items ?? []
    const needle = query.trim().toLowerCase()
    return list.filter((item) => {
      if (soldOutOnly && !item.soldOut) return false
      if (!needle) return true
      return `${item.name} ${item.category ?? ''}`.toLowerCase().includes(needle)
    })
  }, [items, query, soldOutOnly])

  const soldOutCount = items ? items.filter((item) => item.soldOut).length : undefined

  /*
   * 品切れのまとめて操作は、今のページに見えていて選んだ商品（Uberを含む商品を除く）だけを送る。
   * 帯の件数と同じ相手。絞り込みやページで隠れた選択は送らない。
   */
  const itemsPageCount = Math.max(1, Math.ceil(filteredItems.length / itemsPerPage))
  const itemsCurrentPage = Math.min(itemsPageCount, Math.max(1, itemsPage))
  const soldOutTargets = useMemo(() => {
    const picked = new Set(selectedItems)
    return filteredItems
      .slice((itemsCurrentPage - 1) * itemsPerPage, itemsCurrentPage * itemsPerPage)
      .filter((item) => picked.has(item.id) && !item.services.some(({ service }) => service === 'ubereats'))
  }, [filteredItems, selectedItems, itemsCurrentPage, itemsPerPage])
  const soldOutRunner = useBulkRunner<DeliveryMenuItem>({
    getId: (item) => item.id,
    live: canManage && itemsStore?.accountId === selectedAccountId ? soldOutTargets : [],
    scope: `${selectedAccountId ?? ''}|${canManage}|${itemsStore?.storeId ?? ''}|${query}|${soldOutOnly}|${itemsCurrentPage}|${itemsPerPage}`,
    allowed: canManage,
    loading: itemsLoading,
  })

  /* ── 板の頭の右 ───────────────────────────────────────── */
  // 作ってある店舗から選ぶ欄なので、共通の EntitySelect（EntityPickerField）を使う。
  // 置き場（フォルダ）は無いので kind は渡さない。
  // 86: 店が1つしか無い時は選ぶ欄を出さない。
  const storePicker = stores.length > 1 ? (
    <EntitySelect
      aria-label="店舗"
      noun="店舗"
      value={currentStoreId}
      onChange={(value) => {
        const next = stores.find((item) => item.id === value)
        if (next?.line_account_id && next.line_account_id !== selectedAccountId) {
          setSelectedAccountId(next.line_account_id)
        }
      }}
      options={stores.map((item) => ({
        value: item.id,
        label: item.name,
        disabled: !item.line_account_id,
      }))}
    />
  ) : (<span className={styles.pendingStore} aria-hidden="true"><EntitySelect aria-label="店舗" noun="店舗" value="" onChange={() => {}} options={[]} disabled /></span>)

  const picker = view === 'sold-out' || view === 'history' ? undefined : (
    <div className={styles.headActions}>
      {/* 絵の板の頭は「題 → 間 → 更新（印＋名 nDOMR）→ 品切れ設定 → 一括停止」の並び。 */}
      <div className={styles.refreshRow}>
        <RefreshCw
          className={`${styles.refreshIcon}${loading ? ` ${styles.spin}` : ''}`}
          aria-hidden="true"
        />
        <p className={styles.muted}>
          30秒ごとに自動更新・最終 {loadedAt === null ? DASH : formatClock(new Date(loadedAt).toISOString())}
        </p>
      </div>
      {storePicker}
      {canManage ? (
        <>
          <Button onClick={() => go({ view: 'sold-out' })}>
            <PackageX size={16} aria-hidden="true" />
            品切れ一括設定
          </Button>
          <span className={styles.intakeAction}>
            <Button variant="danger-outline" disabled={(loading && !data) || stopBusy || busyService !== null} lockedReason={loading && !data ? undefined : bulkStopReason} aria-description={loading && !data ? '読み込み中です' : undefined} title={loading && !data ? '読み込み中です' : undefined} onClick={() => openStop()}>
              <Pause size={16} aria-hidden="true" />
              受付をまとめて止める
            </Button>
          </span>
        </>
      ) : null}
    </div>
  )

  /* ── 中身 ─────────────────────────────────────────────── */
  const ordersBody = (() => {
    if (!selectedAccountId) {
      return (
        <ListState
          kind="empty"
          title="LINE公式アカウントを選んでください"
          description="画面の上でLINE公式アカウントを選ぶと、そのアカウントの店舗の注文を表示します。"
        />
      )
    }
    if ((loading || accountLoading) && !data) {
      return <><DeliveryOverview data={null} uberConnectionStatus={null} canManage={canManage} intakeLockedReason={intakeLockedReason} busyService={null} onStopService={() => {}} onResumeService={() => {}} /><OrderStateTabs tab={tab} onTab={switchTab} /><ListState kind="loading" title="注文を読み込んでいます" /></>
    }
    if (error && !data) {
      return <><OrderStateTabs tab={tab} onTab={switchTab} /><ListState
          kind="error"
          title="注文を表示できませんでした"
          description={error}
          onRetry={() => loadOrders()}
        /></>
    }
    if (!data) return null
    return (
      <OrdersBoard
        data={data}
        uberConnectionStatus={uberConnectionStatus}
        intakeDisabledReason={intakeDisabledReason}
        intakeLockedReason={intakeLockedReason}
        page={page}
        perPage={perPage}
        busyOrderId={busyOrderId}
        busyService={busyService}
        canManage={canManage}
        uberOrderActionsEnabled={uberOrderActionsEnabled}
        nowMs={nowMs}
        selected={bulkAcceptState.selectedIds}
        totalSelectable={bulkAcceptState.totalSelectable}
        bulkBusy={bulkAcceptState.bulkBusy}
        isOrderBusy={bulkAcceptState.isOrderBusy}
        selectionDisabledReason={bulkAcceptState.selectionDisabledReason}
        onToggleSelect={bulkAcceptState.toggleSelectOne}
        onToggleSelectAll={bulkAcceptState.toggleSelectPage}
        onSelectAllOrders={bulkAcceptState.selectAllAcrossPages}
        onClearSelection={bulkAcceptState.clearSelection}
        onBulkAccept={bulkAcceptState.openBulkAcceptConfirm}
        onTab={switchTab}
        onOpenHistory={() => go({ view: 'history' })}
        onOpenOrder={openOrder}
        onAccept={acceptOrder}
        onReject={rejectOrder}
        onReady={readyOrder}
        onHandOver={handOverOrder}
        onStopService={(service) => openStop(service)}
        onResumeService={(service) => resumeService(service)}
        syncVisible={syncData !== null}
        checkingService={currentIntakeJob?.kind === 'check' ? currentIntakeJob.service ?? null : null}
        onCheckService={(service) => { void checkService(service) }}
        onPage={setPage}
        onPerPage={(next) => { setPerPage(next); setPage(1) }}
      />
    )
  })()

  const body = view === 'history' ? (
    <HistoryBoard
      data={history}
      loading={historyLoading}
      error={historyError}
      isToday={historyDate === storeToday(nowMs)}
      page={historyPage}
      perPage={historyPerPage}
      csvNote={csvNote}
      onOpenOrder={openOrder}
      onRetry={() => loadHistory()}
      date={historyDate}
      service={historyService}
      csvBusy={csvBusy}
      csvDisabled={(history ? (history.total ?? history.orders.length) : 0) === 0}
      onDateChange={(next) => { setHistoryDate(next); setHistoryPage(1) }}
      onServiceChange={(next) => { setHistoryService(next); setHistoryPage(1) }}
      onCsv={() => saveCsv()}
      onPage={setHistoryPage}
      onPerPage={(next) => { setHistoryPerPage(next); setHistoryPage(1) }}
    />
  ) : view === 'sold-out' ? (
    <SoldOutBoard
      loading={itemsLoading}
      error={itemsError}
      items={filteredItems}
      total={items?.length ?? 0}
      selected={selectedItems}
      page={itemsPage}
      perPage={itemsPerPage}
      query={query}
      soldOutOnly={soldOutOnly}
      soldOutCount={soldOutCount}
      onQueryChange={(value) => { setQuery(value); setItemsPage(1) }}
      onSoldOutOnlyChange={(value) => { setSoldOutOnly(value); setItemsPage(1) }}
      busy={soldOutRunner.busy}
      runner={soldOutRunner}
      busyItemId={busyItemId}
      canManage={canManage}
      onToggle={(id, checked) => setSelectedItems((prev) => (
        checked ? [...new Set([...prev, id])] : prev.filter((item) => item !== id)
      ))}
      onToggleAll={(checked) => setSelectedItems(checked
        ? filteredItems.slice((itemsPage - 1) * itemsPerPage, itemsPage * itemsPerPage).filter((item) => !item.services.some(({ service }) => service === 'ubereats')).map((item) => item.id)
        : [])}
      onToggleOne={(id, soldOut) => toggleOneSoldOut(id, soldOut)}
      onSubmit={(soldOut) => submitSoldOut(soldOut)}
      onRetry={() => loadItems()}
      onPage={setItemsPage}
      onPerPage={(next) => { setItemsPerPage(next); setItemsPage(1) }}
    />
  ) : ordersBody

  const detailOrder = currentDetail?.order ?? null

  return (
    <RestaurantPage
      {...TITLE_PROPS[view]}
      boardId={VIEW_BOARDS[view]}
      title={meta.title}
      description={meta.description}
      picker={picker}
    >
      {role !== null && !canManage ? <ReadOnlyNotice /> : null}
      <BoundaryBanner note="デリバリー3社とは検証用の接続・本番の注文は流れません" />

      <Button onClick={() => preparing.open('Uber Eats の営業状態変更・メニュー同期')}>Uber Eats の対応範囲を見る</Button>

      {autoRefreshFailed && view === 'orders' && data !== null ? (
        <Notice
          tone="warn"
          density="compact"
          action={
            <Button variant="text" size="inline" onClick={() => void loadOrders()}>
              もう一度読み込む
            </Button>
          }
        >
          {`最新にできませんでした。${loadedAt === null ? DASH : formatHourMinute(new Date(loadedAt).toISOString())}の内容です`}
        </Notice>
      ) : null}

      {persistedBulkNotice ? (
        <Notice
          ref={noticeRef}
          tone={persistedBulkNotice.tone}
          density="compact"
          heading={persistedBulkNotice.heading}
          onClose={() => {
            clearPersistedDeliveryBulkNotice(selectedAccountId)
          }}
        >
          {persistedBulkNotice.text}
        </Notice>
      ) : null}

      {localNotice ? (
        <Notice
          ref={persistedBulkNotice ? undefined : noticeRef}
          tone={localNotice.tone}
          density="compact"
          heading={localNotice.heading}
          onClose={() => {
            setLocalNotice(null)
          }}
        >
          {localNotice.text}
        </Notice>
      ) : !persistedBulkNotice && bulkAcceptState.selectionDisabledReason && !loading && !accountLoading ? (
        <Notice tone="warn" density="compact">
          {`${bulkAcceptState.selectionDisabledReason}。`}
        </Notice>
      ) : null}

      {body}

      {bulkAcceptState.dialog}

      {/*
       * キャンセルの確認（絵 dgeTy）は、注文の詳細の上に重ねない。
       * 絵は確認の窓だけを板の上に描いている。詳細を開いたままにすると
       * 後ろの窓の文字が確認の窓に隠れて切れる（重なり）。
       * orderId は残すので、確認の「戻る」で詳細へそのまま戻れる。
       */}
      {preparing.dialog}
      <OrderDetailDialog
        open={Boolean(orderId) && !cancelOpen && !confirmResult.isOpen}
        loading={detailLoading}
        error={detailError}
        detail={currentDetail}
        busy={detailBusy || Boolean(detailOrder && bulkAcceptState.isOrderBusy(detailOrder.id))}
        actionDisabledReason={bulkAcceptState.selectionDisabledReason}
        canManage={canManage}
        roleKnown={role !== null}
        uberOrderActionsEnabled={uberOrderActionsEnabled}
        onClose={closeDetail}
        onRetry={() => (orderId ? loadDetail(orderId) : undefined)}
        onAccept={() => { if (detailOrder) acceptOrder(detailOrder) }}
        onReject={() => { if (detailOrder) rejectOrder(detailOrder) }}
        onReady={() => { if (detailOrder) readyOrder(detailOrder) }}
        onHandOver={() => { if (detailOrder) handOverOrder(detailOrder) }}
        onCancelOrder={() => {
          if (!detailOrder || !Number.isSafeInteger(detailOrder.version)) { setNotice({ tone: 'danger', text: '注文を読み直してから操作してください。' }); return }
          const pending = pendingOf(detailOrder)
          if (pending) { setNotice({ tone: 'warn', text: `${pendingBlockReason(pending)}。` }); void loadDetail(detailOrder.id, true); return }
          openedCancelScope.current = cancelScope.current
          setCancelTarget({ ...detailOrder })
          cancelTicket.current = {}
          setCancelReason('out_of_stock')
          setCancelError(null)
          setCancelOpen(true)
        }}
        onConfirmResult={() => { if (detailOrder) confirmResult.open(detailOrder) }}
      />

      {confirmResult.dialog}

      <CancelOrderDialog
        open={cancelOpen && openedCancelScope.current === cancelScope.current}
        accountId={detailAccountId}
        store={
          resolvedStore
          && (
            data?.orders.some((order) => order.id === cancelTarget?.id)
            || (detailAccountId === selectedAccountId && detailOrder?.id === cancelTarget?.id)
          )
            ? resolvedStore
            : undefined
        }
        orderNumber={cancelTarget?.orderNumber ?? ''}
        serviceLabel={cancelTarget
          ? cancelTarget.serviceLabel || DELIVERY_SERVICE_LABELS[cancelTarget.service]
          : DASH}
        totalAmount={cancelTarget?.totalAmount ?? null}
        reasonCode={cancelReason}
        busy={cancelBusy}
        error={cancelError}
        onReasonChange={setCancelReason}
        onClose={() => { cancelTicket.current = null; openedCancelScope.current = null; setCancelOpen(false) }}
        onSubmit={() => (renderedCancelTicket && renderedCancelTicket === cancelTicket.current ? submitCancel() : undefined)}
      />

      <IntakeStopDialog
        accountId={selectedAccountId}
        store={resolvedStore ?? undefined}
        open={stopOpen}
        disabledReason={stopReason}
        services={stopServices}
        selected={stopSelected}
        preset={stopPreset}
        busy={stopBusy}
        error={stopError}
        onToggleService={(service, checked) => {
          if (checked && intakeOperationReason(currentIntake.current, intakeScope, [service], 'stop')) return
          setStopSelected(prev => checked ? [...new Set([...prev, service])] : prev.filter(item => item !== service))
          setStopError(null)
        }}
        onPresetChange={setStopPreset}
        onClose={() => { stopTicket.current = null; setStopOpen(false) }}
        onSubmit={() => (renderedStopTicket && renderedStopTicket === stopTicket.current ? submitStop() : undefined)}
      />
    </RestaurantPage>
  )
}

/** 送る直前に、店や商品の版・送り先が確かめられなかった。 */
class SoldOutTargetUnknown extends Error {}

/** Uber Direct だけの店は「デリバリー」の画面。ほかの配達サービスも使う店の受注は、今ある画面のまま。 */
function DeliveryRoute() {
  const view = useSearchParams().get('view')
  const { selectedAccountId } = useAccount()
  const { status, connection, reload } = useLineDelivery(selectedAccountId)
  const lineView = view === 'menu' || view === 'settings'
  if (lineView && selectedAccountId && status === 'loading') return <ListState kind="loading" title="デリバリーを読み込んでいます" />
  if (lineView && status === 'failed') return <ListState kind="error" title="デリバリーを表示できませんでした" onRetry={reload} />
  if (connection && lineView) return <LineDeliveryScreen view={view} connection={connection} />
  if (connection && !view && !connection.otherServices) return <LineDeliveryScreen view="orders" connection={connection} />
  return <>{connection && !view ? <DeliveryTabs current="orders" /> : null}<DeliveryInner /></>
}

export default function DeliveryPage() {
  return (
    <Suspense fallback={<ListState kind="loading" />}>
      <DeliveryRoute />
    </Suspense>
  )
}
