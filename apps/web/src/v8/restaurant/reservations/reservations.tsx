'use client'

import { useOvernightRows } from '@/v8/restaurant-reservations/public/overnight-entries/index'
import { useRegularClosedDay } from './use-regular-closed-day'
import { withHonorific } from '@line-crm/shared'
import { knownValue } from '@/lib/known-value'
import { useAccountStyle } from '@/hooks/use-account-style'
import { usePermissionAccess } from '@/lib/use-feature-access'

/*
 * ★V8 予約台帳（板 `l9NlC0` 今日・`xzCK6` 今日 1152・`Z3FoM` 一覧・ 電話の予約を入れる）。
 *
 * 板の頭に店舗・見方（今日／今週／今月／一覧）・枠を押さえる・電話の予約を入れる。
 * 今日は時間×卓、今週・今月・一覧は予約タイムラインの表。電話の予約は作る型の画面に切り替わる。
 * 口・絞り込み・送る形は今の画面（app/restaurant-test/v8/reservations.tsx）と同じ。動きは BEHAVIOR.md。
 */
import { CheckoutDialog } from '@/v8/restaurant-reservations/public/checkout'
import { ApiError } from '@/lib/api'
import Button from '@/components/shared/button'
import { copyText } from '@/components/shared/copy-text-button'
import ListState from '@/components/shared/list-state'
import { useListUrlValue } from '@/components/shared/list-url-state'
import Notice from '@/components/shared/notice'
import { notifySaved, notifyToast } from '@/components/shared/toast'
import { describeApiFailure, isSaveConflict } from '@/components/shared/api-error-message'
import { RowActions } from '@/components/shared/row-actions'
import { useNewBookingLockReason } from '@/components/shared/style-gate'
import TextLink from '@/components/shared/text-link'
import { useAccount } from '@/contexts/account-context'
import { restaurantTestApi,type ReservationQuery,type RestaurantClosure,type RestaurantReservation } from '@/lib/restaurant-test-api'
import { canManageRole, useStaffIdentity, useStaffRole } from '@/lib/staff-role'
import { useIsStoreDevice } from '@/lib/store-device-identity'
import { useRegisterStoreDeviceChrome } from '@/components/shell/store-device-chrome'
import {
  clearStoreDeviceOperator,
  ensureStoreDeviceOperator,
  isStoreDeviceOperatorError,
  requestStoreDeviceOperatorSelection,
} from '@/lib/store-device-operator-state'
import { canEditFeature } from '@/lib/staff-capability'
import { canEditRestaurantReservations } from '@/lib/restaurant-reservation-access'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { CalendarX2, Lock, Plus } from 'lucide-react'
import { useCallback,useEffect,useMemo,useRef,useState,type ReactNode } from 'react'
import { ReservationDetailDialog } from '@/v8/restaurant-reservations/index'
import { useFutureVisitConfirm } from '@/v8/restaurant-reservations/public/future-visit-confirm/index'
import { QuietError, RestaurantShell, type RestaurantV8Context } from '@/v8/restaurant/booking-kit/public/shell/index'
import { ClosureQuickAdd } from '@/v8/restaurant/closures/public/closure-quick-add/index'
import { KIND_LABEL, dayTitle, scopeText, todayIn } from '@/v8/restaurant/closures/public/format/index'
import { ReservationCreateDialog, type ReservationCreatePreset } from '@/v8/restaurant/front-desk/public/reservation-create-dialog/index'
import { CancelReservationDialog,EditReservationDialog,InboundTrialDialog,StopTableDialog,type ReservationPatch } from './dialogs'
import { dayRange,hm,monthRange,sameDay,toYmd,weekRange,type LedgerView } from './format'
import ListView,{ PAGE_SIZE } from './list'
import ReservationListDetailDrawer from './list-detail-drawer'
import PhoneReservation from './phone'
import styles from './reservations.module.css'
import StoreDeviceDetailDrawer from './store-device-detail-drawer'
import StoreDeviceIntakeDrawer from './store-device-intake-drawer'
import TodayView,{ type PhonePreset } from './today'
import { seatWaitlistHref } from '@/v8/restaurant/seat-waitlist/public/links/index'
import { isReservationInputError } from './edit-save-result'
import { isStoreDeviceNetworkError } from '@/lib/store-device-network'
import { useStoreDeviceResilience } from './use-store-device-resilience'

/** 一覧の見出しに出す期間の名前。 */
const PERIOD_LABEL: Record<string, string> = { today: '今日の予約', past: '過去の予約', upcoming: '今後の予約' }

/** 台帳の「…」から休業日・貸切を足す時の、押した時点の店と日。 */
type ClosureEntry = { accountId: string; storeId: string; day: string }

/* 頭の右：見方の切り替え（数はその月を取り直して今日・今週・今月で数える。遅い応答は捨てる）と主ボタン。 */
export function HeadControls({ storePicker, day, storeId, busy, canWrite, onCreate, onHold, onClosure }: {
  storePicker: ReactNode
  day: Date
  storeId: string
  busy: boolean
  /** 予約を変える権限が無い人は false。変える操作は理由つきの押せない形で残す。 */
  canWrite: boolean
  onCreate: (preset: ReservationCreatePreset) => void
  onHold: (preset: PhonePreset) => void
  onClosure: (entry: ClosureEntry) => void
}) {
  const {selectedAccountId}=useAccount()
  const role = useStaffRole()
  const [copyBusy, setCopyBusy] = useState(false)
  const copyScope = useRef('')
  copyScope.current = JSON.stringify([selectedAccountId, storeId, role, canWrite])
  useEffect(() => {
    copyScope.current = JSON.stringify([selectedAccountId, storeId, role, canWrite])
    setCopyBusy(false)
    return () => { copyScope.current = '' }
  }, [selectedAccountId, storeId, role, canWrite])
  const copyBookingLink = async () => {
    if (!selectedAccountId || !storeId || copyBusy) return
    const scope = copyScope.current
    setCopyBusy(true)
    try {
      const response = await restaurantTestApi.reservationLink(selectedAccountId, storeId)
      if (scope !== copyScope.current) return
      await copyText(response.data.url)
      if (scope === copyScope.current) notifySaved('LINE予約のリンクをコピーしました。')
    } catch {
      if (scope === copyScope.current) notifyToast('リンクをコピーできませんでした。店舗のLINE設定を確認して、もう一度お試しください。', { tone: 'error' })
    } finally {
      if (scope === copyScope.current) setCopyBusy(false)
    }
  }
  /* 前に飲食店だった店として開いた時は、新しい予約の入口を灰色＋理由にする（スタイルの門が渡す）。 */
  const newLock = useNewBookingLockReason()
  const permissionLock = usePermissionLockReason(canWrite)
  const createLock = permissionLock ?? newLock ?? undefined
  /* 休業日・貸切の口は「予約枠・在庫」の権限で開く。予約を変えられる人でも、そちらが無ければ押せない。 */
  const canClose = canEditFeature('/restaurant-test/inventory', role)
  const closureLock = usePermissionLockReason(canClose) ?? newLock ?? undefined
  return (
    <div className={styles.headControls}>
      {storePicker}

      {/* 頭の右は「…」と主ボタン「＋ 予約を入れる」に統一する。枠を押さえる操作は「…」へまとめる。 */}
      <span className={styles.headButtons}>
          <RowActions
            subjectName="予約台帳"
            menuItems={[
              ...(canManageRole(role) ? [{
                id: 'booking-link',
                label: 'LINE予約のリンクをコピー',
                disabled: busy || copyBusy || !storeId,
                lockedReason: newLock ?? undefined,
                onSelect: () => { if (!newLock) void copyBookingLink() },
              }] : []),
              {
                id: 'hold',
                label: '枠を押さえる',
                icon: <Lock size={16} aria-hidden="true" />,
                disabled: busy || !storeId || !canWrite,
                lockedReason: createLock,
                onSelect: () => { if (canWrite && !createLock) onHold({ date: day, hold: true }) },
              },
              {
                id: 'closure',
                label: '休業日・貸切を登録する',
                icon: <CalendarX2 size={16} aria-hidden="true" />,
                disabled: busy || !storeId || !canClose,
                lockedReason: closureLock,
                onSelect: () => { if (selectedAccountId && storeId && canClose && !closureLock) onClosure({ accountId: selectedAccountId, storeId, day: toYmd(day) }) },
              },
              {
                id: 'waitlist',
                label: 'キャンセル待ちを見る',
                disabled: busy || !storeId,
                href: seatWaitlistHref(storeId),
              },
            ]}
          />
          <Button presentation="restaurant" variant="primary" disabled={busy || !canWrite} lockedReason={createLock} onClick={() => { if (canWrite && !createLock) onCreate({ date: toYmd(day) }) }}><Plus size={16} aria-hidden="true" />予約を入れる</Button>
        </span>
    </div>
  )
}

/** 店舗を移った後の応答は捨て、現在の入力エラーは呼び出し元の欄へ返す。 */
async function runCurrentPhoneAction<T>(current: () => boolean, action: () => Promise<T>): Promise<T> {
  try {
    const result = await action()
    if (!current()) throw new QuietError()
    return result
  } catch (error) {
    if (!current()) throw new QuietError()
    throw error
  }
}

async function runReservationUpdateWithDeviceNetworkGuard<T>(options: {
  exec: () => Promise<T>
  current: () => boolean
  storeDevice: boolean
  onNetworkDrop: () => void
}): Promise<T> {
  try {
    const result = await options.exec()
    if (!options.current()) throw new QuietError()
    return result
  } catch (error) {
    if (options.storeDevice && isStoreDeviceNetworkError(error)) {
      options.onNetworkDrop()
      throw new QuietError()
    }
    throw error
  }
}

function LedgerBody({ embedded = false, ctx, closureEntry = null, onClosure, view, day, period, status, search, page, source, phone, createPreset, onDay, onPeriod, onStatus, onSearch, onPage, onSource, onPhone, onCreate, onView, pageSize, onPageSize, todayAxis='resource' }: {
  embedded?: boolean
  todayAxis?: 'resource' | 'floor'
  pageSize: number
  onPageSize: (size: number) => void
  onView:(view:LedgerView, initialAxis?:'floor')=>void
  ctx: RestaurantV8Context
  closureEntry?: ClosureEntry | null
  onClosure?: (entry: ClosureEntry | null) => void
  view: LedgerView
  day: Date
  period: string
  status: string
  search: string
  page: number
  source: string
  phone: PhonePreset | null
  createPreset: ReservationCreatePreset | null
  onDay: (day: Date) => void
  onPeriod: (value: string) => void
  onStatus: (value: string) => void
  onSearch: (value: string) => void
  onPage: (page: number) => void
  onSource: (value: string) => void
  onPhone: (preset: PhonePreset | null) => void
  onCreate: (preset: ReservationCreatePreset | null) => void
}) {
  const { data, store, busy, mutate, reload, patchReservation } = ctx
  const { selectedAccountId, accounts = [] } = useAccount()
  const role = useStaffRole()
  const staffIdentity = useStaffIdentity()
  const storeDevice = useIsStoreDevice() && !embedded
  /* 予約の口は owner・admin・staff に開いている（閲覧のみは 403）。受信データの試し（媒体の受信口）は owner・admin だけ。 */
  const canWrite = canEditRestaurantReservations(role)
  const canImport = canManageRole(role)
  /* 前に飲食店だった店として開いた時は、新しい予約を作る・取り込む送信を処理の側でも止める（入口は灰色＋理由）。 */
  const newLock = useNewBookingLockReason()
  const accountId = selectedAccountId || ''
  const accountStyle = useAccountStyle(storeDevice ? null : selectedAccountId)
  const canUseAlternateBooking = usePermissionAccess('/booking/bookings')
  const storeId = store?.id || ''
  const tables = useMemo(() => data.tables.filter((t) => !store || t.store_id === store.id), [data.tables, store])
  const menuItems = useMemo(() => data.menuItems.filter((m) => !store || m.store_id === store.id), [data.menuItems, store])
  const [dayError, setDayError] = useState<unknown>(null)
  const [dayRetry, setDayRetry] = useState(0)
  const [monthRevision, setMonthRevision] = useState(0)
  const [todayRows, setTodayRows] = useState<RestaurantReservation[] | null>(null)
  /* その日（今日の見方は選んだ日・ほかの見方は今日）の臨時休業・貸切。日の読み出しの口に入っている。 */
  const [dayClosures, setDayClosures] = useState<{ day: string; closures: RestaurantClosure[] } | null>(null)
  const [editTarget, setEditTarget] = useState<{ id: string; accountId: string; storeId: string; sequence: number } | null>(null)
  const editSequence = useRef(0)
  const editContext = useRef({ target: editTarget, accountId, storeId })
  editContext.current = { target: editTarget, accountId, storeId }
  const setOpenId = useCallback((id: string) => {
    const target = id ? { id, accountId, storeId, sequence: ++editSequence.current } : null
    editContext.current = { target, accountId, storeId }
    setEditTarget(target)
  }, [accountId, storeId])
  const openId = editTarget?.accountId === accountId && editTarget.storeId === storeId ? editTarget.id : ''
  useEffect(() => {
    if (editTarget && (editTarget.accountId !== accountId || editTarget.storeId !== storeId)) setOpenId('')
  }, [accountId, storeId, editTarget, setOpenId])
  const [detailId, setDetailId] = useState('')
  useEffect(()=>{const id=new URLSearchParams(window.location.search).get('id');if(id)setDetailId(id)},[])
  const cancelScope = useRef({ accountId, storeId, generation: 0 })
  if (cancelScope.current.accountId !== accountId || cancelScope.current.storeId !== storeId) {
    cancelScope.current = { accountId, storeId, generation: cancelScope.current.generation + 1 }
  }
  const [cancelTarget, setCancelTarget] = useState<{ id: string; accountId: string; storeId: string; generation: number } | null>(null)
  const cancelGeneration = cancelScope.current.generation
  const setCancelId = (id: string) => {
    if (cancelGeneration !== cancelScope.current.generation) return
    setCancelTarget(id ? { id, ...cancelScope.current } : null)
  }
  const cancelId = cancelTarget?.generation === cancelScope.current.generation ? cancelTarget.id : ''
  const [showImport, setShowImport] = useState(false)
  const [stopTarget, setStopTarget] = useState<{ id: string; accountId: string; storeId: string; generation: number } | null>(null)
  const setStopTableId = (id: string) => {
    if (cancelGeneration !== cancelScope.current.generation) return
    setStopTarget(id ? { id, ...cancelScope.current } : null)
  }
  const stopTableId = stopTarget?.generation === cancelScope.current.generation ? stopTarget.id : ''
  const [lineWarning, setLineWarning] = useState('')
  const snapshotReady = Boolean(!ctx.tableDefinition || (ctx.tableDefinition.accountId === accountId && ctx.tableDefinition.snapshot === data))

  const applyAttendance = useCallback((id: string, result: Awaited<ReturnType<typeof restaurantTestApi.attendance>>, checkout?: { checkoutAmount?: number }) => {
    const saved = result.data
    if (!saved || typeof saved.customer_version !== 'number') return false
    const patch: Partial<RestaurantReservation> = {
      status: saved.status,
      customer_version: saved.customer_version,
      departed_at: saved.departed_at ?? null,
      arrived_at: saved.arrived_at ?? null,
      ...(checkout ? { checkout_amount: checkout.checkoutAmount ?? null } : {}),
    }
    setTodayRows((prev) => prev?.map((row) => (row.id === id ? { ...row, ...patch } : row)) ?? prev)
    patchReservation?.(id, patch)
    return true
  }, [patchReservation])

  const localRowsRef = useRef<RestaurantReservation[]>([])
  const resilience = useStoreDeviceResilience({
    enabled: storeDevice,
    accountId,
    storeId,
    dayYmd: toYmd(day),
    isTodayView: view === 'today',
    tables,
    getLocalRow: (id) => localRowsRef.current.find((r) => r.id === id),
    onDayLoaded: ({ reservations, closures }) => {
      setDayError(null)
      setTodayRows(reservations)
      setDayClosures({ day: toYmd(day), closures })
    },
    applyAttendance: (id, res) => applyAttendance(id, res),
    reloadSnapshot: reload,
  })
  const handleDayPollLoadedRef = useRef(resilience.handleDayPollLoaded)
  handleDayPollLoadedRef.current = resilience.handleDayPollLoaded
  const markDisconnectedRef = useRef(resilience.markNetworkDisconnected)
  markDisconnectedRef.current = resilience.markNetworkDisconnected

  /* 同じ日・同じ店の読み直し（保存のあとなど）では表を空にしない。空にすると、来店・退店のたびに表が一度消えて遅く見えた。 */
  const dayKey = JSON.stringify([view, storeId, accountId, toYmd(day)])
  const shownDayKey = useRef(dayKey)
  useEffect(() => {
    let current = true
    if (shownDayKey.current !== dayKey) {
      shownDayKey.current = dayKey
      setTodayRows(null)
      setDayError(null)
      setDayClosures(null)
    }
    if (view !== 'today' || !storeId || !accountId) return
    const load = () => restaurantTestApi.reservationsDay(accountId, storeId, toYmd(day))
      .then((res) => {
        if (!current) return
        if (!Array.isArray(res.data?.reservations)) throw new Error('読み込めませんでした')
        const loadedClosures = Array.isArray(res.data?.closures) ? res.data.closures : []
        setDayError(null)
        setTodayRows(res.data.reservations)
        setDayClosures({ day: toYmd(day), closures: loadedClosures })
        handleDayPollLoadedRef.current({ reservations: res.data.reservations, closures: loadedClosures })
      })
      .catch((error) => {
        if (!current) return
        if (storeDevice && isStoreDeviceNetworkError(error)) {
          markDisconnectedRef.current()
        }
        setDayError(error)
      })
    void load()
    const timer = setInterval(() => { void load() }, 30_000)
    return () => { current = false; clearInterval(timer) }
  }, [view, storeId, accountId, day, data.reservations, dayRetry, storeDevice])

  const regularClosed = useRegularClosedDay(accountId, storeId, day, view === 'today')
  const openCreateFromHeader = useCallback(() => {
    onCreate({ date: toYmd(day) })
  }, [day, onCreate])
  useRegisterStoreDeviceChrome(storeDevice, {
    storeName: store?.name ?? '',
    stores: data.stores,
    selectedStoreId: storeId,
    lineAccountId: store?.line_account_id ?? (accountId || null),
    onSelectStore: ctx.selectStore ?? null,
    updatedAtLabel:
      resilience.offlineBanner !== null
      || (view === 'today' && (dayError !== null || todayRows === null))
        ? null
        : resilience.lastUpdatedHm,
    canWrite,
    readOnly: !canWrite || Boolean(staffIdentity?.readOnly),
    createDisabled:
      busy
      || Boolean(newLock)
      || (view === 'today' && (regularClosed !== null || (todayRows === null && dayError !== null) || todayRows === null)),
    createLabel: resilience.writeLockedReason ? '受付停止中' : null,
    createLockedReason: resilience.writeLockedReason,
    onOpenCreate: canWrite && !newLock ? openCreateFromHeader : null,
    offlineBanner: resilience.offlineBanner,
  })

  /* 今週・今月・一覧では、今日が休業・貸切かを見る（帯だけ。表はそのまま）。 */
  useEffect(() => {
    let current = true
    if (view === 'today' || !storeId || !accountId) return
    const today = toYmd(new Date())
    void restaurantTestApi.reservationsDay(accountId, storeId, today)
      .then((res) => { if (current) setDayClosures({ day: today, closures: Array.isArray(res.data?.closures) ? res.data.closures : [] }) })
      .catch(() => { if (current) setDayClosures(null) })
    return () => { current = false }
  }, [view, storeId, accountId, dayRetry])

  const rows = useMemo(() => {
    const scoped = store ? data.reservations.filter((r) => r.store_id === store.id) : data.reservations
    if (view === 'today') return todayRows ?? []
    if (view === 'week') {
      const w = weekRange(day)
      return scoped.filter((r) => r.starts_at >= w.from && r.starts_at < w.to)
    }
    return scoped
  }, [data.reservations, store, view, day, todayRows])
  /* 営業が0時をまたぐ日の、翌日の予約。月末でも翌月1日の明け方まで続けて出し、押した時も当日と同じに扱う。 */
  const night = useOvernightRows({ accountId, storeId: view === 'today' ? storeId : '', date: toYmd(day), rows, refreshKey: todayRows })
  localRowsRef.current = [...rows, ...night.rows]
  /* 翌日の予約は当日と同じ間隔で新しくなる。画面全体の控えより新しい版があれば、そちらで詳細と操作を行う。 */
  const otherRow = (id: string) => {
    const kept = data.reservations.find((r) => r.id === id), fresh = night.rows.find((r) => r.id === id)
    return kept && fresh ? ((fresh.customer_version ?? 0) > (kept.customer_version ?? 0) ? fresh : kept) : kept ?? fresh
  }

  /* background：保存できたら窓をすぐ閉じ、読み直しは裏で行う（来店ボタンと同じ形）。 */
  const save = useCallback(async (
    action: () => Promise<unknown>,
    success: string,
    onCommitted?: () => boolean,
    rethrow?: (error: unknown) => boolean,
    background = false,
    uncertainSpec?: {
      label: string
      verify: (freshRows: readonly RestaurantReservation[]) => 'applied' | 'not_applied'
      onResolvedApplied?: () => void
    },
  ) => {
    if (storeDevice && resilience.writeLockedReason) return false
    let droppedMidWrite = false
    const wrappedAction = async () => {
      try {
        return await action()
      } catch (error) {
        if (storeDevice && isStoreDeviceOperatorError(error)) {
          clearStoreDeviceOperator()
          requestStoreDeviceOperatorSelection({
            reason: describeApiFailure(error, '担当者の確認'),
          })
        } else if (storeDevice && uncertainSpec && isStoreDeviceNetworkError(error)) {
          droppedMidWrite = true
          resilience.beginUncertainWrite({
            label: uncertainSpec.label,
            verify: (freshRows) => uncertainSpec.verify(freshRows),
            onResolvedApplied: uncertainSpec.onResolvedApplied,
          })
          throw new QuietError()
        }
        throw error
      }
    }
    const ok = await mutate(wrappedAction, success, { onCommitted, rethrow, refreshInBackground: background })
    if (ok) setMonthRevision(revision => revision + 1)
    /* 失敗時は取り直す（競合 409 の古い表示で残さない。通信断の確かめ中は送り直さず接続回復を待つ）。 */
    if (!ok && !droppedMidWrite) void reload()
    return ok
  }, [mutate, reload, storeDevice, resilience])

  const restoreReservation=(id:string)=>{
    const target=rows.find((r) => r.id === id) ?? otherRow(id);
    return restaurantTestApi.updateReservation(accountId,id,{status:'confirmed',expectedVersion:target?.customer_version??1});
  }
  const dayOpened = rows.find((r) => r.id === openId)
  const snapshotOpened = otherRow(openId)
  const currentOpened = dayOpened && snapshotOpened
    ? (dayOpened.customer_version ?? 1) >= (snapshotOpened.customer_version ?? 1) ? dayOpened : snapshotOpened
    : dayOpened ?? snapshotOpened ?? null
  const lastOpened = useRef<{ sequence: number; reservation: RestaurantReservation; seenInDay: boolean } | null>(null)
  if (currentOpened && editTarget && openId) {
    const seenInDay = (lastOpened.current?.sequence === editTarget.sequence && lastOpened.current.seenInDay) || (view === 'today' && !!todayRows?.some((r) => r.id === openId))
    lastOpened.current = { sequence: editTarget.sequence, reservation: currentOpened, seenInDay }
  }
  const previousOpened = openId && editTarget && lastOpened.current?.sequence === editTarget.sequence ? lastOpened.current : null
  const opened = currentOpened ?? previousOpened?.reservation ?? null
  const missing = !!previousOpened && (view === 'today'
    ? todayRows !== null && previousOpened.seenInDay && !todayRows.some((r) => r.id === openId)
    : !currentOpened)
  const detailed = rows.find((r) => r.id === detailId) ?? otherRow(detailId) ?? null
  const cancelling = rows.find((r) => r.id === cancelId) ?? otherRow(cancelId) ?? null
  const detailReservation = detailed
  const attendanceKey = JSON.stringify([accountId, storeId, view, detailId, detailReservation?.id, page, period, status, search, source, canWrite, !!phone])
  const attendanceScope = useRef({ key: attendanceKey })
  if (attendanceScope.current.key !== attendanceKey) attendanceScope.current = { key: attendanceKey }
  const locationKey = JSON.stringify([accountId, storeId, view, page, period, status, search, source, canWrite, !!phone])
  const closedDetailId = ''
  const attendanceLocation = useRef({ key: locationKey, detailId, token: {} })
  if (attendanceLocation.current.key !== locationKey || attendanceLocation.current.detailId !== detailId) {
    const previous = attendanceLocation.current
    const onlyClosed = previous.key === locationKey && detailId === closedDetailId && previous.detailId !== closedDetailId
    attendanceLocation.current = { key: locationKey, detailId, token: onlyClosed ? previous.token : {} }
  }
  const scope = attendanceScope.current
  const [rowCheckout, setRowCheckout] = useState<{ row: RestaurantReservation; scope: object } | null>(null)
  const rowCheckoutRow = rowCheckout ? rows.find(row => row.id === rowCheckout.row.id) : null
  const rowCheckoutCurrent = rowCheckout?.scope === scope && canWrite && rowCheckoutRow && (rowCheckoutRow.customer_version ?? 1) === (rowCheckout.row.customer_version ?? 1) ? rowCheckout.row : null
  const attendanceActive = useRef(true)
  const attendanceWorking = useRef(false)
  useEffect(() => { attendanceActive.current = true; return () => { attendanceActive.current = false } }, [])
  /* 先の日付の予約を来店にする前の確かめ（ダッシュボードと同じ窓）。 */
  const futureVisit = useFutureVisitConfirm(scope)
  const confirmFutureVisit = (row: RestaurantReservation) => futureVisit.confirm({ customerName: row.customer_name, startsAt: row.starts_at, warning: row.attendanceWarning })
  const attendance = async (id: string, action: 'visited' | 'depart' | 'undo_departure' | 'undo_visit' | 'no_show', checkout?:{checkoutAmount?:number;requestId:string}) => {
    const current = () => attendanceActive.current && attendanceScope.current === scope
    const location = attendanceLocation.current
    const closed = () => attendanceActive.current && attendanceLocation.current.token === location.token && attendanceLocation.current.key === locationKey && attendanceLocation.current.detailId === closedDetailId
    const row = rows.find((r) => r.id === id) ?? otherRow(id)
    if (!canWrite || busy || (storeDevice && resilience.writeLockedReason) || attendanceWorking.current || !current() || detailReservation?.id !== id || !row) return
    if (action === 'visited' && row.attendanceWarning) {
      attendanceWorking.current = true
      let confirmed = false
      try { confirmed = await confirmFutureVisit(row) } finally { attendanceWorking.current = false }
      if (!confirmed || !current()) return
    }
    attendanceWorking.current = true
    let failure: { error: unknown } | undefined
    let savedButUnread = false
    let stampNotice: string | null = null
    let applied = false
    let droppedMidWrite = false
    let nextCustomerVersion: number | undefined
    const previousVersion = row.customer_version ?? 1
    const success = action === 'visited' ? '来店にしました。' : action === 'depart' ? '退店にしました。卓が空きました。' : action === 'no_show' ? '無断にしました。' : '来店・退店の記録を訂正しました。'
    try {
      const ok = await mutate(async () => {
        try {
          if (!current()) throw new QuietError()
          const result = await restaurantTestApi.attendance(accountId, id, { action, expectedVersion: previousVersion, requestId: checkout?.requestId??crypto.randomUUID(), ...(checkout?.checkoutAmount !== undefined ? { checkoutAmount: checkout.checkoutAmount } : {}) })
          if (!current() && !closed()) throw new QuietError()
          if (action === 'visited') stampNotice = result.data.stamp.status === 'recorded' ? `来店スタンプ ${result.data.stamp.count} 個を確認しました。` : 'スタンプは会計待ち・停止中・未連携の場合には増えません。'
          nextCustomerVersion = typeof result.data?.customer_version === 'number' ? result.data.customer_version : previousVersion + 1
          applied = applyAttendance(id, result, checkout)
          return result
        } catch (error) {
          if (storeDevice && isStoreDeviceNetworkError(error)) {
            droppedMidWrite = true
            const actionLabel =
              action === 'depart'
                ? `${withHonorific(row.customer_name, 'さま')}を空席にする操作`
                : action === 'visited'
                  ? `${withHonorific(row.customer_name, 'さま')}を席に案内する操作`
                  : action === 'no_show'
                    ? `${withHonorific(row.customer_name, 'さま')}を無断キャンセルにする操作`
                    : `${withHonorific(row.customer_name, 'さま')}の来店・退店記録の訂正`
            resilience.beginUncertainWrite({
              label: actionLabel,
              onResolvedApplied:
                action === 'visited' || action === 'depart' ? () => setDetailId('') : undefined,
              verify: (freshRows) => {
                const fresh = freshRows.find((r) => r.id === id)
                if (!fresh) return 'not_applied'
                if (action === 'depart') {
                  return Boolean(fresh.departed_at) || fresh.status === 'completed'
                    ? 'applied'
                    : 'not_applied'
                }
                if (action === 'visited') {
                  return Boolean(fresh.arrived_at) || ['visited', 'seated'].includes(fresh.status)
                    ? 'applied'
                    : 'not_applied'
                }
                if (action === 'no_show') {
                  return fresh.status === 'no_show' ? 'applied' : 'not_applied'
                }
                if (action === 'undo_departure') {
                  return !fresh.departed_at && fresh.status !== 'completed'
                    ? 'applied'
                    : 'not_applied'
                }
                return !fresh.arrived_at && !['visited', 'seated'].includes(fresh.status)
                  ? 'applied'
                  : 'not_applied'
              },
            })
            throw new QuietError()
          }
          if ((current() || closed()) && !(error instanceof QuietError)) failure = { error }
          throw new QuietError()
        }
      }, success, { onRefreshFailure: () => { if ((current() || closed()) && !storeDevice) savedButUnread = true }, suppressSuccessToast: true, refreshInBackground: () => applied })
      if (!ok && !droppedMidWrite && current()) void reload()
      if (!ok && closed() && failure) notifyToast(isSaveConflict(failure.error) ? 'ほかの操作で予約が変わりました。読み直してから、もう一度選んでください。' : describeApiFailure(failure.error, '来店・退店の記録'), { tone: 'error' })
      if (ok && storeDevice && (action === 'visited' || action === 'depart')) {
        setDetailId('')
        resilience.showAttendanceUndoToast({
          row,
          action,
          expectedUndoVersion: nextCustomerVersion ?? previousVersion + 1,
        })
        return undefined
      }
      if (ok && closed()) notifyToast([success, stampNotice, savedButUnread ? '最新の予約を読み込めませんでした。読み直してください。' : null].filter(Boolean).join(' '), savedButUnread ? { tone: 'error' } : undefined)
      if (droppedMidWrite) return undefined
      return current() ? (failure ?? (ok ? { savedButUnread, stampNotice: [success, stampNotice].filter(Boolean).join(' ') } : undefined)) : undefined
    } finally { attendanceWorking.current = false }
  }
  const rowAttendance = async (id: string, action: 'visited' | 'depart', checkout?: { checkoutAmount?: number; requestId: string }) => {
    const row = rows.find((r) => r.id === id) ?? otherRow(id)
    if (!canWrite || busy || (storeDevice && resilience.writeLockedReason) || attendanceWorking.current || !row || attendanceScope.current !== scope) return
    if (action === 'depart' && !checkout && !storeDevice) { setRowCheckout({ row, scope }); return }
    if (action === 'visited' && row.attendanceWarning) {
      attendanceWorking.current = true
      let confirmed = false
      try { confirmed = await confirmFutureVisit(row) } finally { attendanceWorking.current = false }
      if (!confirmed || attendanceScope.current !== scope) return
    }
    attendanceWorking.current = true
    let failure: { error: unknown } | undefined
    let savedButUnread = false
    let stampNotice: string | null = null
    let applied = false
    let droppedMidWrite = false
    let nextCustomerVersion: number | undefined
    const previousVersion = row.customer_version ?? 1
    const success = action === 'visited' ? '来店にしました。' : '退店にしました。卓が空きました。'
    try {
      const ok = await mutate(async () => {
        try {
          const result = await restaurantTestApi.attendance(accountId, id, {
            action,
            expectedVersion: previousVersion,
            requestId: checkout?.requestId ?? crypto.randomUUID(),
            ...(checkout?.checkoutAmount !== undefined ? { checkoutAmount: checkout.checkoutAmount } : {}),
          })
          if (action === 'visited') {
            stampNotice = result.data.stamp.status === 'recorded'
              ? `来店スタンプ ${result.data.stamp.count} 個を確認しました。`
              : 'スタンプは会計待ち・停止中・未連携の場合には増えません。'
          }
          nextCustomerVersion = typeof result.data?.customer_version === 'number' ? result.data.customer_version : previousVersion + 1
          applied = applyAttendance(id, result, checkout)
          return result
        } catch (error) {
          if (storeDevice && isStoreDeviceNetworkError(error)) {
            droppedMidWrite = true
            resilience.beginUncertainWrite({
              label:
                action === 'depart'
                  ? `${withHonorific(row.customer_name, 'さま')}を空席にする操作`
                  : `${withHonorific(row.customer_name, 'さま')}を席に案内する操作`,
              verify: (freshRows) => {
                const fresh = freshRows.find((r) => r.id === id)
                if (!fresh) return 'not_applied'
                return action === 'depart'
                  ? Boolean(fresh.departed_at) || fresh.status === 'completed'
                    ? 'applied'
                    : 'not_applied'
                  : Boolean(fresh.arrived_at) || ['visited', 'seated'].includes(fresh.status)
                    ? 'applied'
                    : 'not_applied'
              },
            })
            throw new QuietError()
          }
          if (!(error instanceof QuietError)) failure = { error }
          throw new QuietError()
        }
      }, success, { onRefreshFailure: () => { if (!storeDevice) savedButUnread = true }, suppressSuccessToast: true, refreshInBackground: () => applied })
      if (!ok) {
        if (!droppedMidWrite) void reload()
        if (failure) {
          notifyToast(
            isSaveConflict(failure.error)
              ? 'ほかの操作で予約が変わりました。読み直してから、もう一度選んでください。'
              : describeApiFailure(failure.error, '来店・退店の記録'),
            { tone: 'error' },
          )
        }
      } else if (storeDevice) {
        resilience.showAttendanceUndoToast({
          row,
          action,
          expectedUndoVersion: nextCustomerVersion ?? previousVersion + 1,
        })
      } else {
        notifyToast(
          [success, stampNotice, savedButUnread ? '最新の予約を読み込めませんでした。読み直してください。' : null].filter(Boolean).join(' '),
          savedButUnread ? { tone: 'error' } : undefined,
        )
      }
      if (droppedMidWrite) return undefined
      return failure ?? (ok ? { savedButUnread } : { error: new ApiError(409, '最新の予約を読み直してください。') })
    } finally {
      attendanceWorking.current = false
    }
  }

  const stopDialogReservations = useMemo(() => {
    const byId = new Map<string, RestaurantReservation>()
    for (const item of store ? data.reservations.filter(r => r.store_id === store.id) : data.reservations) byId.set(item.id, item)
    for (const item of todayRows ?? []) {
      const prev = byId.get(item.id)
      if (!prev || (item.confirmation_revision ?? 0) >= (prev.confirmation_revision ?? 0)) byId.set(item.id, item)
    }
    return [...byId.values()]
  }, [data.reservations, store, todayRows])

  const phoneContext = useRef({ accountId, storeId, preset: phone })
  if (phoneContext.current.accountId !== accountId || phoneContext.current.storeId !== storeId || phoneContext.current.preset !== phone) {
    phoneContext.current = { accountId, storeId, preset: phone }
  }
  const phoneTarget = phoneContext.current
  const phoneCurrent = () => attendanceActive.current && phoneContext.current === phoneTarget
  const savePhone = async (body: Record<string, unknown>) => {
    if (newLock || !phoneCurrent()) return false
    const ok = await mutate(async () => {
      const result = await runCurrentPhoneAction(phoneCurrent, async () => body.kind === 'hold'
        ? restaurantTestApi.holdReservation(accountId, { storeId, startsAt: String(body.startsAt), endsAt: String(body.endsAt), guestCount: Number(body.guestCount), tableId: (body.tableId as string | null) ?? null, holdMinutes: Number(body.holdMinutes), allergies: body.allergies as import('@line-crm/shared').RestaurantReservationAllergy[] | undefined, note: String(body.note || '電話のお客さま用') })
        : restaurantTestApi.createReservation(accountId, body))
      if (body.kind !== 'hold' && body.notifyLine && 'lineNotice' in result.data && !result.data.lineNotice.sent) setLineWarning('予約は保存しました。LINE の確認は送れていません。友だちの連携と送信の状態を確かめてください。')
      return result
    }, body.kind === 'hold' ? '枠を押さえました。期限になると解除します。' : '台帳に入れました。', {
      onCommitted: () => { if (!phoneCurrent()) return false; onPhone(null); return true },
      rethrow: error => phoneCurrent() && isReservationInputError(error),
    })
    if (ok) setMonthRevision(revision => revision + 1)
    if (!ok && phoneCurrent()) void reload()
    return ok
  }

  if (phone) {
    return (
      <PhoneReservation allergyAccountId={store?.line_account_id ?? null} accountStyle={accountStyle.stale ? null : accountStyle.data?.style ?? null} staffRole={role} canUseAlternateBooking={canUseAlternateBooking}
        tableDefinition={ctx.tableDefinition}
        storeId={storeId}
        storeName={store?.name || ''}
        tables={tables}
        menuItems={menuItems}
        busy={busy}
        preset={phone}
        onBack={() => onPhone(null)}
        onSave={savePhone}
      />
    )
  }

  const total = view === 'list' ? data.reservationTotal : rows.length

  return (
    <>
      {lineWarning ? <Notice tone="warn" role="alert" message={lineWarning} /> : null}
      {dayClosures && dayClosures.closures.length > 0 ? (
        <Notice tone="warn" role="status" data-closure-day={dayClosures.day} action={storeDevice ? undefined : <>
          <TextLink href="/restaurant-test/inventory?tab=closures">休業日・貸切へ</TextLink>
        </>}>
          <p className={styles.closureText}>
            {`${dayTitle(dayClosures.day)}は${dayClosures.closures.map((c) => `${knownValue(KIND_LABEL, c.kind, '休みの種類を確認できません')}（${scopeText(c, tables)}）`).join('・')}です。閉じた時間帯は LINE からの予約を受け付けません。入っている予約は取り消していません。`}
          </p>
        </Notice>
      ) : null}
      {view === 'today' && regularClosed ? (
        <Notice tone="warn" role="status" data-regular-closed={toYmd(day)} action={storeDevice ? undefined : <TextLink href="/restaurant-test/inventory#rs-hours-title">営業時間へ</TextLink>}>
          <p className={styles.closureText}>{`${dayTitle(toYmd(day))}は${regularClosed}です。新しい予約は入れられません。`}</p>
        </Notice>
      ) : null}
      {view === 'today' ? dayError !== null && !(storeDevice && todayRows !== null && isStoreDeviceNetworkError(dayError)) ? <ListState kind="error" title="予約を読み込めませんでした" error={dayError} onRetry={()=>setDayRetry(n=>n+1)}/> : todayRows === null ? <ListState kind="loading"/> : (
        <TodayView initialAxis={todayAxis}
          onView={onView} onReload={()=>storeDevice ? resilience.reconnect() : reload()} storeId={storeId} storeName={store?.name}
          rows={rows}
          later={store ? data.reservations.filter((r) => r.store_id === store.id) : data.reservations}
          night={night.rows}
          openingHours={night.openingHours}
          closures={dayClosures?.day === toYmd(day) ? dayClosures.closures : undefined}
          onNightRetry={night.failed && !(storeDevice && resilience.offlineBanner !== null) ? night.retry : undefined}
          tables={tables}
          courses={menuItems}
          day={day}
          closed={regularClosed !== null}
          writeLockedReason={storeDevice ? resilience.writeLockedReason : null}
          isToday={sameDay(day, new Date())}
          busy={busy}
          canWrite={canWrite}
          canManage={canImport}
          snapshotReady={snapshotReady}
          source={source}
          onSource={onSource}
          onDay={onDay}
          onAdd={(preset) => {
            if (storeDevice && resilience.writeLockedReason) return
            const open = () => onCreate({ date: toYmd(preset.date ?? day), time: preset.time, tableId: preset.tableId })
            if (storeDevice) {
              ensureStoreDeviceOperator(storeId, open, '予約を入れる前に、操作する担当者を選んでください。')
            } else {
              open()
            }
          }}
          onOpen={setOpenId}
          onDetail={id=>{const r=rows.find(r=>r.id===id)??otherRow(id);if(!storeDevice&&r?.hold_expires_at)setOpenId(id);else setDetailId(id)}}
          onStopTable={setStopTableId}
        />
      ) : (
        <ListView monthRevision={monthRevision} accountStyle={accountStyle.stale ? null : accountStyle.data?.style ?? null} pageSize={pageSize} onPageSize={(next) => { onPageSize(next); onPage(1) }} selectedId={detailed?.id} onEdit={setOpenId} onView={onView} day={day} onDay={onDay} storeId={storeId} storeName={store?.name}
          view={view}
          rows={rows}
          total={total}
          tables={tables}
          courses={menuItems}
          page={page}
          period={period}
          status={status}
          search={search}
          busy={busy}
          canWrite={canWrite}
          writeLockedReason={storeDevice ? resilience.writeLockedReason : null}
          canImport={canImport}
          onPeriod={onPeriod}
          onStatus={onStatus}
          onSearch={onSearch}
          onPage={onPage}
          onImport={() => setShowImport(true)}
          onCreate={() => {
            if (storeDevice && resilience.writeLockedReason) return
            const open = () => onCreate({ date: toYmd(day) })
            if (storeDevice) {
              ensureStoreDeviceOperator(storeId, open, '予約を入れる前に、操作する担当者を選んでください。')
            } else {
              open()
            }
          }}
          onOpen={setDetailId}
          onCancel={(id) => {
            if (storeDevice && resilience.writeLockedReason) return
            if (storeDevice) {
              ensureStoreDeviceOperator(storeId, () => setCancelId(id), '予約を取り消す前に、操作する担当者を選んでください。')
            } else {
              setCancelId(id)
            }
          }}
          onRestore={(id) => {
            if (storeDevice && resilience.writeLockedReason) return
            const targetName = rows.find((r) => r.id === id)?.customer_name ?? '予約'
            const run = () => save(
              () => restoreReservation(id),
              '予約を有効に戻しました。',
              undefined,
              undefined,
              false,
              {
                label: `${withHonorific(targetName, 'さま')}の予約を有効に戻す操作`,
                verify: (freshRows) =>
                  freshRows.find((r) => r.id === id)?.status === 'confirmed'
                    ? 'applied'
                    : 'not_applied',
              },
            )
            if (storeDevice) {
              ensureStoreDeviceOperator(storeId, () => { void run() }, '予約を有効に戻す前に、操作する担当者を選んでください。')
              return
            }
            return run()
          }}
          onAttendance={(id, action) => {
            if (storeDevice && resilience.writeLockedReason) return
            if (storeDevice) {
              ensureStoreDeviceOperator(storeId, () => { void rowAttendance(id, action) }, '来店・退店を記録する前に、操作する担当者を選んでください。')
              return
            }
            return rowAttendance(id, action)
          }}
        />
      )}
      {rowCheckoutCurrent ? <CheckoutDialog
        key={`${accountId}/${rowCheckoutCurrent.id}/${rowCheckoutCurrent.customer_version}`}
        description={`${withHonorific(rowCheckoutCurrent.customer_name)}・${rowCheckoutCurrent.guest_count}名`}
        canWrite={canWrite && !busy}
        onClose={() => { if (attendanceScope.current === scope) setRowCheckout(null) }}
        onReload={() => { setRowCheckout(null); return reload() }}
        onSave={async (checkoutAmount, requestId) => {
          if (attendanceScope.current !== scope) throw new ApiError(409, '最新の予約を読み直してください。')
          return rowAttendance(rowCheckoutCurrent.id, 'depart', { checkoutAmount, requestId })
        }}
      /> : null}
      {futureVisit.dialog}
      {storeDevice ? (
        <StoreDeviceDetailDrawer
          operationScope={scope}
          onReload={() => resilience.reconnect()}
          onAttendance={attendance}
          onAssignTable={async (id, tableId, expectedVersion) => {
            const targetRow = rows.find((r) => r.id === id) ?? otherRow(id)
            const targetTableCode = tableId ? tables.find((t) => t.id === tableId)?.code ?? '指定の卓' : '未配席'
            return save(
              () => restaurantTestApi.updateReservation(accountId, id, { expectedVersion, tableId }),
              '卓を変更しました。',
              undefined,
              undefined,
              true,
              {
                label: `${withHonorific(targetRow?.customer_name ?? 'お客さま', 'さま')}の卓変更（${targetTableCode}）`,
                verify: (freshRows) => {
                  const fresh = freshRows.find((r) => r.id === id)
                  return fresh && (fresh.table_id ?? null) === tableId && (fresh.customer_version ?? 1) > expectedVersion
                    ? 'applied'
                    : 'not_applied'
                },
              },
            )
          }}
          reservation={detailed}
          dayReservations={rows}
          accountId={accountId}
          tables={tables}
          courses={menuItems}
          busy={busy}
          canWrite={canWrite}
          writeLockedReason={resilience.writeLockedReason}
          verifyingLabel={resilience.uncertainWrite?.label ?? null}
          onClose={() => setDetailId('')}
          onCancel={(id) => { setDetailId(''); setCancelId(id) }}
          onRestore={(id) => {
            const targetName = rows.find((r) => r.id === id)?.customer_name ?? '予約'
            return save(
              () => restoreReservation(id),
              '予約を有効に戻しました。',
              undefined,
              undefined,
              false,
              {
                label: `${withHonorific(targetName, 'さま')}の予約を有効に戻す操作`,
                onResolvedApplied: () => setDetailId(''),
                verify: (freshRows) =>
                  freshRows.find((r) => r.id === id)?.status === 'confirmed'
                    ? 'applied'
                    : 'not_applied',
              },
            ).then((ok) => { if (ok) setDetailId('') })
          }}
          onEdit={(id) => { setDetailId(''); setOpenId(id) }}
        />
      ) : (
        <>
          <ReservationListDetailDrawer
            accountStyle={accountStyle.stale ? null : accountStyle.data?.style ?? null}
            operationScope={scope}
            onReload={() => { setDayRetry((n) => n + 1); return reload() }}
            onAttendance={attendance}
            reservation={view !== 'today' ? detailed : null}
            accountId={accountId}
            tables={tables}
            courses={menuItems}
            busy={busy}
            canWrite={canWrite}
            onClose={() => setDetailId('')}
            onCancel={(id) => { setDetailId(''); setCancelId(id) }}
            onRestore={(id) => save(() => restoreReservation(id), '予約を有効に戻しました。').then((ok) => { if (ok) setDetailId('') })}
            onEdit={(id) => { setDetailId(''); setOpenId(id) }}
          />
          <ReservationDetailDialog
            operationScope={scope}
            onReload={() => { setDayRetry(n => n + 1); return reload() }}
            onAttendance={attendance}
            reservation={view==='today'?detailed:null}
            accountId={accountId}
            tables={tables}
            courses={menuItems}
            busy={busy}
            canWrite={canWrite}
            onClose={() => setDetailId('')}
            onCancel={(id) => { setDetailId(''); setCancelId(id) }}
            onRestore={(id) => save(() => restoreReservation(id), '予約を有効に戻しました。').then((ok) => { if (ok) setDetailId('') })}
            onEdit={(id) => { setDetailId(''); setOpenId(id) }}
          />
        </>
      )}
      <EditReservationDialog
        accountId={accountId}
        allergyAccountId={storeDevice ? null : (store?.line_account_id ?? null)}
        staffRole={role}
        key={editTarget?.sequence ?? 0}
        reservation={opened}
        missing={missing}
        tables={tables}
        courses={menuItems}
        busy={busy}
        canWrite={canWrite}
        writeLockedReason={storeDevice ? resilience.writeLockedReason : undefined}
        verifyingLabel={storeDevice ? (resilience.uncertainWrite?.label ?? null) : undefined}
        onClose={() => setOpenId('')}
        onSave={async (patch: ReservationPatch) => {
          const target = editTarget
          const current = () => editContext.current.target === target && editContext.current.accountId === accountId && editContext.current.storeId === storeId
          if (!opened || !target || !current() || (storeDevice && resilience.writeLockedReason)) return { saved: false }
          let droppedMidEdit = false
          const expectedVer = typeof patch.expectedVersion === 'number' ? patch.expectedVersion : (opened.customer_version ?? 1)
          const saved = await mutate(
            () =>
              runReservationUpdateWithDeviceNetworkGuard({
                exec: () => restaurantTestApi.updateReservation(accountId, opened.id, patch),
                current,
                storeDevice,
                onNetworkDrop: () => {
                  droppedMidEdit = true
                  resilience.beginUncertainWrite({
                    label: `${withHonorific(String(patch.customerName ?? opened.customer_name), 'さま')}の予約変更`,
                    onResolvedApplied: () => setOpenId(''),
                    verify: (freshRows) => {
                      const fresh = freshRows.find((r) => r.id === opened.id)
                      return fresh && (fresh.customer_version ?? 1) > expectedVer
                        ? 'applied'
                        : 'not_applied'
                    },
                  })
                },
              }),
            '予約を変更しました。',
            { rethrow: (error) => !(error instanceof QuietError) && (!current() || isReservationInputError(error) || (storeDevice && isStoreDeviceOperatorError(error))), refreshInBackground: true },
          )
          if (!current()) return { saved: false }
          if (saved) {
            setOpenId('')
            if (storeDevice) setDayRetry((n) => n + 1)
          } else if (!droppedMidEdit) {
            void reload()
          }
          return { saved }
        }}
        onCancelReservation={(id) => {
          if (storeDevice && resilience.writeLockedReason) return
          setOpenId('')
          if (storeDevice) {
            ensureStoreDeviceOperator(storeId, () => setCancelId(id), '予約を取り消す前に、操作する担当者を選んでください。')
          } else {
            setCancelId(id)
          }
        }}
        onRestore={(id) => {
          if (storeDevice && resilience.writeLockedReason) return
          const targetName = opened?.customer_name ?? '予約'
          const run = () => save(
            () => restoreReservation(id),
            '予約を有効に戻しました。',
            undefined,
            undefined,
            false,
            {
              label: `${withHonorific(targetName, 'さま')}の予約を有効に戻す操作`,
              onResolvedApplied: () => setOpenId(''),
              verify: (freshRows) =>
                freshRows.find((r) => r.id === id)?.status === 'confirmed'
                  ? 'applied'
                  : 'not_applied',
            },
          ).then((ok) => { if (ok) setOpenId('') })
          if (storeDevice) {
            ensureStoreDeviceOperator(storeId, () => { void run() }, '予約を有効に戻す前に、操作する担当者を選んでください。')
            return
          }
          return run()
        }}
      />
      <CancelReservationDialog
        reservation={cancelling}
        accountId={cancelTarget?.accountId ?? ''}
        busy={busy}
        writeLockedReason={storeDevice ? resilience.writeLockedReason : undefined}
        verifyingLabel={storeDevice ? (resilience.uncertainWrite?.label ?? null) : undefined}
        onClose={() => setCancelId('')}
        onConfirm={(id) => {
          if (storeDevice && resilience.writeLockedReason) return
          if (!cancelTarget || cancelTarget.id !== id || cancelTarget.generation !== cancelScope.current.generation || cancelTarget.accountId !== cancelScope.current.accountId || cancelTarget.storeId !== cancelScope.current.storeId) return
          const targetName = cancelling?.customer_name ?? '予約'
          const run = () => save(
            () => restaurantTestApi.updateReservation(accountId, id, { status: 'cancelled', expectedVersion: (rows.find(r=>r.id===id)?.customer_version ?? 1) }),
            cancelling && cancelling.hold_expires_at && cancelling.status === 'pending' ? '押さえを解除しました。' : '予約を取り消しました。',
            undefined,
            undefined,
            true,
            {
              label:
                cancelling && cancelling.hold_expires_at && cancelling.status === 'pending'
                  ? '仮押さえの解除'
                  : `${withHonorific(targetName, 'さま')}の予約取消`,
              onResolvedApplied: () => setCancelId(''),
              verify: (freshRows) =>
                freshRows.find((r) => r.id === id)?.status === 'cancelled'
                  ? 'applied'
                  : 'not_applied',
            },
          ).then((ok) => {
            if (ok) {
              setCancelId('')
              if (storeDevice) setDayRetry((n) => n + 1)
            }
          })
          if (storeDevice) {
            ensureStoreDeviceOperator(storeId, () => { void run() }, '予約を取り消す前に、操作する担当者を選んでください。')
            return
          }
          return run()
        }}
      />
      {storeDevice ? (
        <StoreDeviceIntakeDrawer
          open={Boolean(createPreset)}
          accountId={accountId}
          storeId={storeId}
          tables={tables}
          courses={menuItems}
          currentDayYmd={toYmd(day)}
          currentDayReservations={rows}
          currentOpeningHours={night.openingHours?.hours ?? null}
          preset={createPreset}
          busy={busy}
          writeLockedReason={resilience.writeLockedReason}
          verifyingLabel={resilience.uncertainWrite?.label ?? null}
          onUncertainCreate={(spec) => {
            const knownIds = new Set(spec.knownReservationIds)
            const expectedName = spec.customerName.trim()
            resilience.beginUncertainWrite({
              label:
                spec.kind === 'walk_in'
                  ? `${withHonorific(expectedName, 'さま')}の飛び込み入店登録`
                  : `${withHonorific(expectedName, 'さま')}の予約登録`,
              onResolvedApplied: () => {
                onCreate(null)
                setMonthRevision((rev) => rev + 1)
              },
              verify: async (freshTodayRows, { fetchDayRows }) => {
                const targetRows =
                  spec.dateYmd === toYmd(day)
                    ? freshTodayRows
                    : await fetchDayRows(spec.dateYmd)
                const matched = targetRows.some((r) => {
                  if (knownIds.has(r.id)) return false
                  if (r.guest_count !== spec.guestCount) return false
                  if (r.customer_name.trim() !== expectedName) return false
                  if (spec.kind === 'walk_in') {
                    return !spec.tableId || r.table_id === spec.tableId
                  }
                  return Date.parse(r.starts_at) === Date.parse(spec.startsAt)
                })
                return matched ? 'applied' : 'not_applied'
              },
            })
          }}
          onClose={() => onCreate(null)}
          onCreated={({ lineWarning: warn }) => {
            if (warn) setLineWarning(warn)
            onCreate(null)
            setMonthRevision((rev) => rev + 1)
            setDayRetry((n) => n + 1)
            void reload()
          }}
        />
      ) : (
        <ReservationCreateDialog
          allergyAccountId={store?.line_account_id ?? null}
          open={Boolean(createPreset)}
          accountId={accountId}
          storeId={storeId}
          storeName={store?.name || ''}
          staffRole={role}
          lockedReason={newLock ?? undefined}
          tableDefinition={ctx.tableDefinition}
          tables={tables}
          courses={menuItems}
          preset={createPreset}
          busy={busy}
          onClose={() => onCreate(null)}
          onSubmit={async (payload) => {
            if (newLock) throw new QuietError()
            let lineFailed = false
            await mutate(
              async () => {
                const res = await restaurantTestApi.createReservation(accountId, payload)
                lineFailed = Boolean(payload.notifyLine && !res.data.lineNotice.sent)
                if (lineFailed) {
                  setLineWarning('予約は保存しました。LINE の確認は送れていません。友だちの連携と送信の状態を確かめてください。')
                }
                return res
              },
              '予約を入れました。',
              {
                rethrow: () => true,
                onCommitted: () => {
                  if (editContext.current.accountId !== accountId || editContext.current.storeId !== storeId) return false
                  onCreate(null)
                  setMonthRevision(revision => revision + 1)
                  setDayRetry((n) => n + 1)
                  return true
                },
              },
            )
            return { lineFailed }
          }}
        />
      )}
      <InboundTrialDialog
        open={showImport && !newLock}
        busy={busy}
        onClose={() => setShowImport(false)}
        onSubmit={(body) => {
          if (!store || newLock) return
          return save(() => restaurantTestApi.importReservation(accountId, {
            storeId: store.id, provider: body.provider, eventId: `ui-${Date.now()}`,
            reservation: {
              externalId: body.externalId, customerName: body.customerName, guestCount: body.guestCount, startsAt: body.startsAt,
              endsAt: new Date(new Date(body.startsAt).getTime() + 120 * 60_000).toISOString(),
            },
          }), '受信専用のデータとして取り込みました。').then((ok) => { if (ok) setShowImport(false) })
        }}
      />
      {closureEntry && closureEntry.accountId === accountId && closureEntry.storeId === storeId ? (
        <ClosureQuickAdd
          key={JSON.stringify(closureEntry)}
          accountId={accountId}
          storeId={storeId}
          timezone={store?.timezone || 'Asia/Tokyo'}
          today={todayIn(store?.timezone)}
          day={closureEntry.day}
          tables={tables}
          onClose={() => onClosure?.(null)}
          onSaved={() => {
            onClosure?.(null)
            setDayRetry(n => n + 1)
            setMonthRevision(revision => revision + 1)
            void reload()
          }}
        />
      ) : null}
      <StopTableDialog
        table={stopTableId ? tables.find(t => t.id === stopTableId && t.is_active) ?? null : null}
        accountId={accountId}
        accountName={accounts.find(a => a.id === accountId)?.name}
        store={store ?? null}
        tables={tables}
        reservations={stopDialogReservations}
        busy={busy}
        canManage={canImport}
        snapshotReady={snapshotReady}
        mutate={mutate}
        onReload={() => { setDayRetry(n => n + 1); return reload() }}
        onClose={() => setStopTableId('')}
        onStopped={() => { setDayRetry(n => n + 1) }}
      />
    </>
  )
}

/*
 * 見方（今日・今週・今月・一覧）と電話の予約を切り替える。口への絞り込みは器（shell）へ渡す：
 * 今日・今週・今月は月の取り直し、一覧は期間・状態・ページ送り（今と同じ口）。
 * `?view=list|week|month`・`?date=YYYY-MM-DD`・`?source=<予約元>`・`?store=<店舗>` を受け付ける。
 */
export default function ReservationsPage({ embedded = false, storeId: dashboardStoreId = '', initialDate, revision = 0 }: { embedded?: boolean; storeId?: string; initialDate?: string; revision?: number } = {}) {
  // URLを読む前に外枠を開くと、先頭の店舗が一度選ばれるため、読めてから開く。
  const [requestedStoreId, setRequestedStoreId] = useState<string | null>(null)
  const [view, setView] = useState<LedgerView>(embedded ? 'list' : 'today')
  const [todayAxis, setTodayAxis] = useState<'resource' | 'floor'>('resource')
  const [day, setDay] = useState<Date>(() => initialDate ? new Date(`${initialDate}T00:00:00+09:00`) : new Date())
  const [period, setPeriod] = useState('upcoming')
  const [status, setStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useListUrlValue('page', 1)
  const [pageSize, setPageSize] = useState(PAGE_SIZE)
  const [source, setSource] = useState('all')
  const [phone, setPhone] = useState<PhonePreset | null>(null)
  const [createPreset, setCreatePreset] = useState<ReservationCreatePreset | null>(null)
  const [closureEntry, setClosureEntry] = useState<ClosureEntry | null>(null)

  useEffect(() => {
    if (embedded) { setRequestedStoreId(dashboardStoreId); return }
    const params = new URLSearchParams(window.location.search)
    setRequestedStoreId(params.get('store') ?? '')
    const v = params.get('view')
    if (v === 'list' || v === 'week' || v === 'month') setView(v)
    const d = params.get('date')
    if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
      setDay(new Date(`${d}T00:00:00+09:00`))
    }
    const s = params.get('source')
    if (s) setSource(s)
    const q = params.get('q')
    if (q) setSearch(q)
  }, [embedded, dashboardStoreId])

  const query = useMemo<ReservationQuery>(() => {
    if (view === 'list') {
      const today = dayRange(new Date())
      const range = period === 'today'
        ? { from: today.from, to: today.to }
        : period === 'past'
          ? { from: undefined, to: today.from }
          : period === 'upcoming'
            ? { from: today.from, to: undefined }
            : { from: undefined, to: undefined }
      return {
        ...range,
        status: status === 'all' ? undefined : status,
        search: search.trim() || undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }
    }
    const m = monthRange(day)
    return { from: m.from, to: m.to, limit: 500, offset: 0 }
  }, [view, day, period, status, search, page, pageSize])

  const changeView = (next: LedgerView, initialAxis?: 'floor') => { setTodayAxis(initialAxis ?? 'resource'); setView(next); setPage(1) }
  const canWrite = canEditRestaurantReservations(useStaffRole())
  const storeDevice = useIsStoreDevice() && !embedded

  if (requestedStoreId === null) return <ListState kind="loading" />

  if (phone) {
    return (
      <RestaurantShell revision={revision} pageChrome={!embedded && !storeDevice} initialStoreId={requestedStoreId} boardId="rm92Y" title="電話の予約を入れる" description="" bare query={query}>
        {(ctx) => (
          <LedgerBody embedded={embedded} onView={changeView} todayAxis={todayAxis}
            ctx={ctx} view={view} day={day} period={period} status={status} search={search} page={page} source={source} phone={phone} createPreset={null}
            onDay={setDay} onPeriod={setPeriod} onStatus={setStatus} onSearch={setSearch} onPage={setPage} pageSize={pageSize} onPageSize={setPageSize} onSource={setSource} onPhone={setPhone} onCreate={setCreatePreset}
          />
        )}
      </RestaurantShell>
    )
  }

  return (
    <RestaurantShell
      initialStoreId={requestedStoreId}
      revision={revision}
      bare={embedded || storeDevice}
      pageChrome={!embedded && !storeDevice}
      templateHeading boundary={false}
      boardId={view === 'today' ? 'l9NlC0' : 'Z3FoM'}
      title="予約台帳"
      description={ctx=>`${ctx?.store?.name??''}・${view==='today'?dayTitle(toYmd(day)):view==='month'?`${Number(toYmd(day).slice(0,4))}年${Number(toYmd(day).slice(5,7))}月の予約`:PERIOD_LABEL[period]??'すべての予約'}`}
      query={query}
      layout={view === 'today' ? 'ledgerTight' : 'ledger'}
      headAfter={(ctx, storePicker) => (
        <HeadControls
          storePicker={storePicker}
          day={day}
          storeId={ctx?.selectedStoreId ?? ''}
          busy={!ctx || ctx.busy}
          canWrite={canWrite}
          onCreate={setCreatePreset}
          onHold={setPhone}
          onClosure={setClosureEntry}
        />
      )}
    >
      {(ctx) => (
        <LedgerBody embedded={embedded} onView={changeView} todayAxis={todayAxis}
          ctx={ctx} closureEntry={closureEntry} onClosure={setClosureEntry} view={view} day={day} period={period} status={status} search={search} page={page} pageSize={pageSize} onPageSize={setPageSize} source={source} phone={null} createPreset={createPreset}
          onDay={setDay}
          onPeriod={(value) => { setPeriod(value); setPage(1) }}
          onStatus={(value) => { setStatus(value); setPage(1) }}
          onSearch={(value) => { setSearch(value); setPage(1) }}
          onPage={setPage}
          onSource={setSource}
          onPhone={setPhone}
          onCreate={setCreatePreset}
        />
      )}
    </RestaurantShell>
  )
}
