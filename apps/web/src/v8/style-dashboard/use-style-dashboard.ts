'use client'
import { useBulkRunner } from '@/components/shared/bulk-runner'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { denyPreviousView, isPreviousViewDenied, isViewDenied, usePreviousViewDenied } from '@/lib/previous-view-denied'
import { readPreviousViewOwner, usePreviousViewOwner } from '@/lib/previous-view-owner'
import { staffIdentityGeneration } from '@/lib/staff-identity-state'
import { forgetDeviceSnapshotsExcept, readDeviceSnapshot, writeDeviceSnapshot } from '@/lib/device-read-snapshot'
import { ApiError } from '@/lib/api/transport/errors'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import { type CancelReservationInput } from '@/components/shared/booking-confirm-dialogs'
import { usePreparingDialog } from '@/components/shared/preparing-dialog'
import { notifyToast } from '@/components/shared/toast'
import { usePageCrumbs,usePageTitle } from '@/components/shell/page-chrome'
import { useAccount } from '@/contexts/account-context'
import { bookingApi,eventsApi } from '@/lib/api'
import { reservationBoardApi } from '@/lib/api/helpers/reservation-board'
import { styleApi } from '@/lib/api/helpers/styles'
import { formatDate, formatNumber } from '@/lib/format'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import { useStaffRole } from '@/lib/staff-role'
import { canEditRestaurantReservations } from '@/lib/restaurant-reservation-access'
import type { RestaurantClosureKind,RestaurantFloor,StyleCard,StyleSnapshot } from '@line-crm/shared'
import { usePathname,useRouter,useSearchParams } from 'next/navigation'
import { useCallback,useEffect,useMemo,useRef,useState,type SetStateAction } from 'react'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { canWriteRole } from '@/v8/restaurant/dashboard/public/summarize/index'
import { useStoreToday } from '@/v8/restaurant/dashboard/public/use-store-today/index'
import { useFutureVisitConfirm } from '@/v8/restaurant-reservations/public/future-visit-confirm/index'
import { ANALYTICS_TAB_IDS,analyticsWindow,toAnalytics,toLayout,toToday } from './adapter'
import { STYLE_CONFIG,rangeFromParam,tabFromParam,viewFromParam,type DashboardView } from './config'
import { slimDashboardSnapshot,type DashboardSnapshot } from './dashboard-snapshot'
import { jstToday } from './date-range'
import { attendanceTargets, lessonRosterMembers, loadLessonBookings } from './lesson-roster-data'
import type { IndustryStyle,StyleAlertAction,StyleAnalytics,StyleClosureInput,StyleLayout,StyleRoster,StyleRow,StyleToday } from './model'
import { rowMenuItems } from './parts'
import { selectedKpis } from './metric-selection'
import { isLiveLessonBooking } from './lesson-roster-state'
import { restaurantAlert,restaurantToday } from './restaurant-today'
const VIEW_STORAGE_PREFIX = 'lh_style_dashboard_view:'
/** 前回の表示をこの端末に残す時間（Masato 12/20 決定A：12時間）。 */
export const DASHBOARD_SNAPSHOT_MAX_AGE = 12 * 60 * 60 * 1000
/** 読めた数字と予定。session は読んだ時の本人、at は読めた時刻、stale は後の読み直しに失敗した印。 */
type DashboardRead = { scope: string; value: StyleToday; snapshot?: StyleSnapshot; session: number; at: number; stale: boolean }
/** 端末に残す前回の表示の鍵。アカウントと本人（権限を含む）ごとに分け、切り替えたら他の分を捨てる。 */
export function dashboardSnapshotKey(accountId: string, owner: string, scope: string): string {
  return `dashboard:${accountId}|${owner}|${scope}`
}

export function dashboardViewStorageKey(accountId: string, style: IndustryStyle): string {
  return `${VIEW_STORAGE_PREFIX}${encodeURIComponent(accountId)}:${encodeURIComponent(style)}`
}

function readRememberedDashboardView(key: string | null, style: IndustryStyle): DashboardView | null {
  if (!key || typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return null
    return STYLE_CONFIG[style].views.some((v) => v.value === raw) ? (raw as DashboardView) : null
  } catch {
    return null
  }
}

export function useStyleDashboard(style: IndustryStyle) {
  const cfg = STYLE_CONFIG[style]
  usePageTitle(cfg.title)
  usePageCrumbs([{ label: 'ホーム', href: '/' }])
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const tab = tabFromParam(params.get('tab'))
  const rawViewParam = params.get('view')
  const range = rangeFromParam(params.get('range'))
  // 出していない分析の切り口（古いリンクの ?sub=）は、既定の切り口で開く。
  const requestedSub = params.get('sub')
  const subTab = requestedSub && (ANALYTICS_TAB_IDS[style] ?? []).includes(requestedSub) ? requestedSub : cfg.analyticsDefault
  const days = params.get('days') ?? '30'
  const { selectedAccountId } = useAccount()
  const accountId = selectedAccountId ?? ''
  const viewKey = accountId ? dashboardViewStorageKey(accountId, style) : null
  const sessionViewKey = viewKey ?? `${VIEW_STORAGE_PREFIX}:${encodeURIComponent(style)}`
  const [selectedViews, setSelectedViews] = useState<ReadonlyMap<string, DashboardView>>(() => new Map())
  const [pressedView, setPressedView] = useState<{ key: string; fromParam: string | null; view: DashboardView } | null>(null)
  useEffect(() => {
    setPressedView((prev) => (prev && prev.fromParam !== rawViewParam ? null : prev))
  }, [rawViewParam])
  const sessionView = selectedViews.get(sessionViewKey) ?? null
  // 飲食店は開くたびに初期の「盤（時間×卓）」から始める。ほかの業種は端末に覚えた表示で開く。
  const remembersView = style !== 'restaurant'
  const rememberedView = !remembersView ? null :
    (sessionView && STYLE_CONFIG[style].views.some((v) => v.value === sessionView) ? sessionView : null) ??
    readRememberedDashboardView(viewKey, style)
  const view: DashboardView =
    pressedView && pressedView.key === sessionViewKey && pressedView.fromParam === rawViewParam && STYLE_CONFIG[style].views.some((v) => v.value === pressedView.view)
      ? pressedView.view
      : rawViewParam !== null
        ? viewFromParam(style, rawViewParam)
        : rememberedView ?? cfg.defaultView
  const role = useStaffRole()
  const roleWrite = canWriteRole(role)
  /* 飲食店の予約は、役割だけでなく予約の権限を任された人だけが変えられる。 */
  const canWrite = roleWrite && (style !== 'restaurant' || canEditRestaurantReservations(role))
  const canWriteRef = useRef(canWrite)
  canWriteRef.current = canWrite
  const [date, setDate] = useState(jstToday)
  const [staff, setStaff] = useState('all')
  const [compare, setCompare] = useState(COMPARE[0].value)
  const [search, setSearch] = useState('')
  // 飲食だけは今の飲食の口（今日の予約・卓・知らせ）も読む。業種の口が無いときはここから組み立てる。
  const store = useStoreToday(style === 'restaurant' ? selectedAccountId : null)
  const confirmedStoreId = store.confirmedStoreId ?? ''
  /*
   * 飲食の数字と予定は、確かめた店を指定して読み、その店の物として出し、その店の控えに残す（取得・表示・保存を同じ店にする）。
   * 店を確かめ直している間や確かめ直しに失敗した間も、読む店は変えない。店が分からないまま読んだ答えは控えに残さない。
   */
  const storeTarget = useRef({ accountId, id: '' })
  if (storeTarget.current.accountId !== accountId) storeTarget.current = { accountId, id: '' }
  if (confirmedStoreId && storeTarget.current.id !== confirmedStoreId) storeTarget.current = { accountId, id: confirmedStoreId }
  const readStoreId = style === 'restaurant' ? storeTarget.current.id : ''
  const readReady = style !== 'restaurant' || readStoreId !== '' || store.settled !== false
  const storeQuery = useMemo(() => (readStoreId ? { store_id: readStoreId } : {}), [readStoreId])
  const snapshotScope = JSON.stringify([accountId, style, range, date, staff, compare, view])
  const scope = `${snapshotScope}|${readStoreId}`
  const currentScope = useRef(scope)
  currentScope.current = scope
  const loadSequence = useRef(0)
  const analyticsSequence = useRef(0)
  const [dataState, setDataState] = useState<DashboardRead | null>(null)
  const data = dataState?.scope === scope ? dataState.value : null
  const setData = (value: SetStateAction<StyleToday | null>) => setDataState((previous) => {
    const next = typeof value === 'function' ? value(previous?.scope === scope ? previous.value : null) : value
    return next ? { ...(previous?.scope === scope ? previous : { scope, session: staffIdentityGeneration(), at: Date.now(), stale: false }), value: next } : null
  })
  const [failed, setFailed] = useState(false)
  // 前回の表示（この端末に12時間）。同じ本人・同じ権限の物だけを、最新を読み終えるまでの間だけ使い、読めたら必ず差し替える。
  const owner = usePreviousViewOwner()
  useEffect(() => {
    if (accountId && owner) forgetDeviceSnapshotsExcept(['dashboard', 'dashboard-intro', 'store-today', 'home', 'setup-chip'].map((name) => `${name}:${accountId}|${owner}|`))
  }, [accountId, owner])
  const storedRead = useMemo(() => {
    const stored = accountId && owner ? readDeviceSnapshot<DashboardSnapshot>(dashboardSnapshotKey(accountId, owner, snapshotScope), DASHBOARD_SNAPSHOT_MAX_AGE) : null
    // 読む店が替わったら読み直し、入場時の控えを持ち続けない。
    return stored && (stored.value.storeId ?? '') === readStoreId ? stored : null
  }, [accountId, owner, snapshotScope, readStoreId])
  const analyticsScope = JSON.stringify([scope, tab, days, subTab])
  const currentAnalyticsScope = useRef(analyticsScope)
  currentAnalyticsScope.current = analyticsScope
  const [analyticsState, setAnalyticsState] = useState<{ scope: string; value: StyleAnalytics } | null>(null)
  const analytics = analyticsState?.scope === analyticsScope ? analyticsState.value : null
  const setAnalytics = (value: SetStateAction<StyleAnalytics | null>) => setAnalyticsState((previous) => {
    const next = typeof value === 'function' ? value(previous?.scope === analyticsScope ? previous.value : null) : value
    return next ? { scope: analyticsScope, value: next } : null
  })
  const [analyticsFailed, setAnalyticsFailed] = useState(false)
  const layoutScope = JSON.stringify([accountId, style])
  const [layoutState, setLayoutState] = useState<{ scope: string; value: StyleLayout } | null>(null)
  const layout = layoutState?.scope === layoutScope ? layoutState.value : null
  const setLayout = useCallback((value: StyleLayout | null) => setLayoutState(value ? { scope: layoutScope, value } : null), [layoutScope])
  const [viewOpen, setViewOpen] = useState(false)
  useEffect(() => { setViewOpen(false) }, [accountId, style])
  const [closureOpen, setClosureOpen] = useState(false)
  const [phoneOpen, setPhoneOpen] = useState(false)
  const [reservationPreset, setReservationPreset] = useState<{ date?: string; time?: string; tableId?: string } | null>(null)
  const [walkInOpen, setWalkInOpen] = useState(false)
  useEffect(() => { setPhoneOpen(false); setReservationPreset(null); setWalkInOpen(false) }, [accountId, style])
  const [busy, setBusy] = useState('')
  const [rosterId, setRosterId] = useState<string | null | undefined>(undefined)
  const [asideOpen, setAsideOpen] = useState(false)
  const [floors, setFloors] = useState<RestaurantFloor[] | null>(null)
  const [loadedAt, setLoadedAt] = useState<Date | null>(null)

  /* 前回の数字も、飲食は選んでいる店が控えの店と同じと確かめた時だけ使う。見る権限が無いと返ったら、通信の失敗と違ってもう使わない。 */
  const previousDenied = usePreviousViewDenied(accountId)
  const previousRead = storedRead && !previousDenied && (style !== 'restaurant' || (confirmedStoreId !== '' && readStoreId === confirmedStoreId)) ? storedRead : null
  const previousData = useMemo(() => {
    if (!previousRead) return null
    try { return toToday(style, previousRead.value.summary, previousRead.value.schedule, date, range) } catch { return null }
  }, [previousRead, style, date, range])
  const tables = useMemo(() => (store.snapshot?.tables ?? []).filter((t) => t.store_id === store.store?.id), [store.snapshot, store.store])
  const courses = useMemo(() => (store.snapshot?.menuItems ?? []).filter((m) => m.store_id === store.store?.id), [store.snapshot, store.store])
  const [boardRevision, setBoardRevision] = useState(0)
  const bumpBoardRevision = useCallback(() => setBoardRevision((n) => n + 1), [])

  const setParam = useCallback((next: Record<string, string | null>) => {
    const q = new URLSearchParams(params.toString())
    // 一覧を切り替えたら、前のタブのページ番号は持ち越さない。
    if ('tab' in next && next.tab !== params.get('tab')) q.delete('page')
    for (const [k, v] of Object.entries(next)) { if (v === null) q.delete(k); else q.set(k, v) }
    router.replace(`${pathname}${q.toString() ? `?${q}` : ''}`, { scroll: false })
  }, [params, pathname, router])

  const selectView = useCallback((next: DashboardView) => {
    if (remembersView) setSelectedViews((prev) => {
      if (prev.get(sessionViewKey) === next) return prev
      const copy = new Map(prev)
      copy.set(sessionViewKey, next)
      return copy
    })
    setPressedView({ key: sessionViewKey, fromParam: rawViewParam, view: next })
    if (remembersView && viewKey && typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(viewKey, next)
      } catch {
        // 端末に保存できない時は、この画面の中だけの選択にする。
      }
    }
    setParam({ view: next === cfg.defaultView ? null : next })
  }, [remembersView, sessionViewKey, viewKey, rawViewParam, setParam, cfg.defaultView])

  const staffId = staff === 'all' ? undefined : staff
  const compareParam = compare as 'previous' | 'last_year' | 'last_week'
  const load = useCallback(async () => {
    const sequence = ++loadSequence.current
    const session = staffIdentityGeneration()
    setFailed(false)
    if (!accountId || !readReady) return
    try {
      // 数は summary、盤・一覧・日週月は schedule（API-CONTRACT-4 §10）。
      const query = { style, range, date, staff_id: staffId, ...storeQuery }
      const [summary, schedule] = await Promise.all([
        styleApi.summary(accountId, { ...query, compare: compareParam }),
        styleApi.schedule(accountId, { ...query, display: view === 'calendar' ? 'calendar' : view === 'list' ? 'list' : 'board', calendar_view: range === 'month' ? 'month' : range === 'week' ? 'week' : 'day', ...(style === 'restaurant' && view === 'board' ? { axis: 'table' as const } : {}) }),
      ])
      if (sequence !== loadSequence.current || currentScope.current !== scope) return
      const at = Date.now()
      setDataState({ scope, value: toToday(style, summary.data, schedule.data, date, range), snapshot: summary.data, session, at, stale: false }); setFailed(false)
      setLoadedAt(new Date(at))
      const reader = readPreviousViewOwner()
      if (!reader || isPreviousViewDenied(accountId) || session !== staffIdentityGeneration() || (style === 'restaurant' && !readStoreId)) return
      writeDeviceSnapshot<DashboardSnapshot>(dashboardSnapshotKey(accountId, reader, snapshotScope), slimDashboardSnapshot({ summary: summary.data, schedule: schedule.data, storeId: readStoreId }), at)
    } catch (caught) {
      if (sequence !== loadSequence.current || currentScope.current !== scope) return
      const denied = isViewDenied(caught)
      if (denied) denyPreviousView(accountId)
      // 通信の失敗では、同じ本人が直前に読めた物を、読めた時刻と失敗の印つきで残す。見る権限が無い時は残さない。
      setDataState((previous) => (!denied && previous?.scope === scope && previous.session === staffIdentityGeneration() ? { ...previous, stale: true } : null))
      setLoadedAt(null); setFailed(true)
    }
  }, [accountId, style, range, date, staffId, compareParam, view, scope, snapshotScope, readStoreId, readReady, storeQuery])
  useEffect(() => { void load(); return () => { loadSequence.current += 1 } }, [load])

  const loadAnalytics = useCallback(async () => {
    const sequence = ++analyticsSequence.current
    setAnalyticsFailed(false)
    if (!accountId || !readReady || tab !== 'analytics') return
    try {
      const res = await styleApi.analytics(accountId, { style, ...analyticsWindow(date, Number(days) || 30), staff_id: staffId, ...storeQuery, compare: compareParam === 'last_week' ? 'previous' : compareParam })
      // 担当者・卓の名前に加えて、飲食店はコースの名前も引く（コースごとの予約に内部の ID を出さない）。
      const names = Object.fromEntries([...(data?.staff ?? []).map((x) => [x.id, x.name] as const), ...(store.snapshot?.menuItems ?? []).map((m) => [m.id, m.name] as const)])
      if (sequence !== analyticsSequence.current || currentAnalyticsScope.current !== analyticsScope) return
      setAnalyticsState({ scope: analyticsScope, value: toAnalytics(style, res.data, subTab, names) }); setAnalyticsFailed(false)
    } catch { if (sequence === analyticsSequence.current && currentAnalyticsScope.current === analyticsScope) { setAnalyticsState(null); setAnalyticsFailed(true) } }
  }, [accountId, style, tab, days, subTab, staffId, compareParam, date, data?.staff, store.snapshot?.menuItems, analyticsScope, readReady, storeQuery])
  useEffect(() => { void loadAnalytics(); return () => { analyticsSequence.current += 1 } }, [loadAnalytics])

  const [cardDefaults, setCardDefaults] = useState<StyleCard[] | undefined>(undefined)
  const loadedLayoutScope = useRef<string | null>(null)
  const currentLayoutScope = useRef(layoutScope)
  currentLayoutScope.current = layoutScope
  const [presentationRead, setPresentationRead] = useState(0)
  const [layoutFailed, setLayoutFailed] = useState(false)
  const reloadPresentation = () => { invalidateApiReads('/api/dashboard/style', accountId); loadedLayoutScope.current = null; setPresentationRead(value => value + 1) }
  const [selectionState, setSelectionState] = useState<{ scope: string; metricIds?: string[]; metricsCustomized?: boolean } | null>(null)
  const applyPresentation = (next: { cards: StyleCard[]; version: number; metricIds?: string[]; metricsCustomized?: boolean }, reset = false) => {
    if (currentLayoutScope.current !== layoutScope) return false
    loadedLayoutScope.current = layoutScope
    setLayout(toLayout(style, next.cards, next.version, reset ? next.cards : cardDefaults, next))
    setSelectionState({ scope: layoutScope, metricIds: next.metricIds, metricsCustomized: next.metricsCustomized })
    return true
  }
  useEffect(() => {
    if (!accountId || (!viewOpen && loadedLayoutScope.current === layoutScope)) return
    let active = true
    // 同じ店の表示設定を読み直す間は、前の表示を残す（窓が空になって何もできないように見えない）。
    if (loadedLayoutScope.current !== layoutScope) setLayout(null)
    setLayoutFailed(false)
    const read = async () => {
      try {
        const r = await styleApi.get(accountId)
        if (active) {
          loadedLayoutScope.current = layoutScope
          setLayout(toLayout(style, r.data.cards, r.data.version, cardDefaults, r.data))
          setSelectionState({ scope: layoutScope, metricIds: r.data.metricIds, metricsCustomized: r.data.metricsCustomized })
        }
      } catch { if (active) { if (loadedLayoutScope.current !== layoutScope) { setLayout(null); setSelectionState({ scope: layoutScope }) } setLayoutFailed(true) } }
    }
    void read()
    return () => { active = false }
  }, [accountId, style, viewOpen, cardDefaults, layoutScope, setLayout, presentationRead])

  // 教室の名簿は今のイベント予約の一覧から読む（API-CONTRACT-4 §9）。
  const [roster, setRoster] = useState<StyleRoster | null>(null)
  const [rosterRevision, setRosterRevision] = useState(0)
  const rosterRow = style === 'lesson' && data ? (rosterId === undefined ? data.rows[0] : data.rows.find((r) => r.id === rosterId)) ?? null : null
  useEffect(() => {
    if (!rosterRow?.reservationId || !accountId) { setRoster(null); return }
    let active = true
    const controller = new AbortController()
    setRoster(null)
    const slotId = rosterRow.id.replace(/^class:/, '')
    void loadLessonBookings(accountId, rosterRow.reservationId, slotId, controller.signal).then((items) => {
      if (!active) return
      const live = items.filter(isLiveLessonBooking)
      setRoster({
        rowId: rosterRow.id, head: `${rosterRow.time}${rosterRow.endTime ?? ''}・${rosterRow.sub ?? ''}`, title: rosterRow.name, pay: { label: '払い方は決済をつないでから', tone: 'neutral' },
        meta: `予約 ${live.length}・待ち ${rosterRow.waiting ?? '—'}`, payLinkCount: 0, more: items.length > 7 ? `ほか ${items.length - 7}人` : '',
        members: lessonRosterMembers(items),
      })
    }).catch(() => { if (active) setRoster(null) })
    return () => { active = false; controller.abort() }
  }, [accountId, rosterRow?.id, rosterRow?.reservationId, rosterRevision]) // eslint-disable-line react-hooks/exhaustive-deps

  // 飲食の「座席表」は今の座席の図を出す。
  useEffect(() => {
    if (style !== 'restaurant' || view !== 'floor' || !accountId || !store.store) return
    let active = true
    void reservationBoardApi.floors(accountId, store.store.id).then((r) => { if (active) setFloors(Array.isArray(r.data) ? r.data : null) }).catch(() => { if (active) setFloors(null) })
    return () => { active = false }
  }, [style, view, accountId, store.store])

  // 業種の口が読めないとき：飲食は今の口から組み立てる。ほかは「読み込めませんでした」。
  const fallback = useMemo(() => (style === 'restaurant' && failed ? restaurantToday(store, tables, Date.now()) : null), [style, failed, store, tables])
  // 異常の帯：飲食は今の「枠を閉じる知らせ」（媒体の知らせは必ず出す）。ほかは口に帯の中身が無いので出さない。
  const restaurantBand = useMemo(() => (style === 'restaurant' ? restaurantAlert(store) : null), [style, store])
  const metricSelectionFallback = selectionState?.scope === layoutScope && typeof selectionState.metricsCustomized !== 'boolean'
  const selected = selectionState?.scope === layoutScope && selectionState.metricsCustomized === true ? selectionState.metricIds : undefined
  /** 最新がまだ無く前回の表示を出している間と、読み直しに失敗して直前の表示を残している間。行の操作は止める。 */
  const staleRead = dataState?.scope === scope && dataState.stale ? dataState : null
  const showingPrevious = Boolean(staleRead) || (!data && Boolean(previousData)) || Boolean(store.showingPrevious)
  const previousAt = staleRead ? new Date(staleRead.at) : showingPrevious && previousRead && !data ? new Date(previousRead.savedAt) : null
  /** 行の操作（来店・退店・席の変更など）は、最新を読み終えてから。 */
  const rowWrite = canWrite && !showingPrevious
  canWriteRef.current = rowWrite
  const shown = data ?? previousData
  const snapshot = dataState?.scope === scope ? dataState.snapshot : showingPrevious ? previousRead?.value.summary : undefined
  const today = shown ? { ...shown, alert: restaurantBand, kpis: selected && snapshot ? selectedKpis(style, snapshot, range, selected) : shown.kpis } : fallback
  const preparing = usePreparingDialog()
  const openPayment = () => preparing.open('お支払い')
  const reload = async () => {
    bumpBoardRevision()
    await Promise.all([load(), style === 'restaurant' ? store.reload() : Promise.resolve(), loadAnalytics()])
  }

  const asOf = today ? formatDate(today.asOf, { style: 'time' }) : null
  const hours = today?.hoursLabel ? `営業 ${today.hoursLabel}` : null
  const subtitle = [formatDate(`${date}T00:00:00+09:00`, { style: 'day' }), hours, asOf ? `${asOf} 時点` : null].filter(Boolean).join('・')

  const bookingId = (row: StyleRow) => row.booking?.id ?? row.reservationId ?? row.id
  // 旧Meet相談は通常予約に属さない。受信箱の「次の予定」と同じ友だち詳細へ渡す。
  const detailHref = (row: StyleRow): string | null => {
    if (row.booking?.kind === 'meet') return row.booking.friendId ? `/friends/detail?id=${encodeURIComponent(row.booking.friendId)}` : null
    return style === 'salon' || style === 'consult' || style === 'hotel'
      ? `/booking/bookings?booking=${encodeURIComponent(bookingId(row))}`
      : `/booking/bookings?id=${encodeURIComponent(row.id)}`
  }
  const openRow = (row: StyleRow) => {
    if (style === 'restaurant') router.push(`/restaurant-test/reservations?id=${encodeURIComponent(row.reservationId ?? row.id)}`)
    else if (style === 'lesson') setRosterId(row.id)
    else {
      const href = detailHref(row)
      if (href) router.push(href)
      else notifyToast('相談者を確認できないため詳細を開けません。読み直してから、もう一度お試しください。', { tone: 'error' })
    }
  }
  const version = (row: StyleRow) => row.booking?.version ?? store.today?.find((r) => r.id === row.reservationId)?.customer_version ?? 1
  const run = async (row: StyleRow, fn: () => Promise<unknown>, ok: string, fail: string) => {
    setBusy(row.id)
    try { await fn(); notifyToast(ok) } catch (caught) { notifyToast(japaneseDetailOf(caught) || fail, { tone: 'error' }) } finally { await reload(); setBusy('') }
  }
  /*
   * 先の日付の予約は来店にする前に、予約台帳と同じ窓で確かめる。今日の表に無い予約（日付を変えて見ている時）は1件を読み、店の暦の判定を受け取る。
   * 読んだ予約が今の店と違う・行を出した時と版が違う時は送らずに一覧を読み直す。二重押しの守りは送信と読み直しが終わるまで続ける。
   */
  const visitScope = `${scope}|${store.store?.id ?? ''}`
  const currentVisitScope = useRef(visitScope)
  currentVisitScope.current = visitScope
  const futureVisit = useFutureVisitConfirm(visitScope)
  const visitChecking = useRef(false)
  const markRestaurantVisit = async (row: StyleRow, id: string) => {
    if (visitChecking.current || !canWriteRef.current) return
    visitChecking.current = true
    const startedIn = visitScope
    const storeId = store.store?.id
    const still = () => currentVisitScope.current === startedIn && canWriteRef.current
    const stop = async (message: string) => { notifyToast(message, { tone: 'error' }); await reload() }
    try {
      const known = storeId ? store.today?.find((r) => r.id === id && r.store_id === storeId) : undefined
      const target = known
        ? { customerName: known.customer_name, startsAt: known.starts_at, warning: known.attendanceWarning, storeId: known.store_id, version: known.customer_version ?? 1 }
        : await restaurantTestApi.reservationEntry(accountId, id).then(({ data: { reservation: r } }) => ({ customerName: r.customerName, startsAt: r.startsAt, warning: r.attendanceWarning, storeId: r.scopeId, version: r.version }))
      if (!still()) return
      if (!storeId || target.storeId !== storeId || (row.booking?.storeId != null && row.booking.storeId !== storeId)) return await stop('この店の予約か確かめられませんでした。一覧を読み直しました。')
      const shownVersion = row.booking?.version ?? known?.customer_version
      if (shownVersion == null || shownVersion !== target.version) return await stop('予約の内容が変わりました。一覧を読み直しました。もう一度選んでください。')
      if (!(await futureVisit.confirm(target)) || !still()) return
      await run(row, () => restaurantTestApi.postSeatVisitMark(accountId, id, { kind: 'visited', expectedVersion: shownVersion, requestId: crypto.randomUUID() }), '来店にしました。', '来店にできませんでした。')
    } catch (caught) {
      notifyToast(japaneseDetailOf(caught) || '来店にできませんでした。', { tone: 'error' })
    } finally { visitChecking.current = false }
  }
  const markVisit = (row: StyleRow) => {
    if (style === 'restaurant' && row.reservationId) return markRestaurantVisit(row, row.reservationId)
    if (row.booking?.kind === 'meet' && row.booking.updatedAt) return run(row, () => styleApi.saveMeetResult(accountId, row.booking!.id, { expectedUpdatedAt: row.booking!.updatedAt!, attendance: 'visited' }), '実施にしました。', '実施にできませんでした。')
    if (row.booking) return run(row, () => bookingApi.postVisitMark(accountId, bookingId(row), { kind: 'visited' }), style === 'hotel' ? 'ご利用にしました。' : '来店にしました。', style === 'hotel' ? 'ご利用にできませんでした。' : '来店にできませんでした。')
    openRow(row)
  }
  /** 無断・欠席の印（開始の時刻を過ぎた予約だけ。あとで戻せる）。 */
  const markNoShow = (row: StyleRow) => {
    if (!row.past) return
    if (style === 'restaurant' && row.reservationId) return run(row, () => restaurantTestApi.postSeatVisitMark(accountId, row.reservationId!, { kind: 'no_show', expectedVersion: version(row), requestId: crypto.randomUUID() }), '無断にしました。来店の印の取り消しで戻せます。', '無断にできませんでした。')
    if (row.booking?.kind === 'meet' && row.booking.updatedAt) return run(row, () => styleApi.saveMeetResult(accountId, row.booking!.id, { expectedUpdatedAt: row.booking!.updatedAt!, attendance: 'no_show' }), '欠席にしました。', '欠席にできませんでした。')
    return run(row, () => bookingApi.postVisitMark(accountId, bookingId(row), { kind: 'no_show' }), style === 'consult' ? '欠席にしました。' : '無断にしました。', '印を付けられませんでした。')
  }
  const approve = (row: StyleRow) => run(row, () => bookingApi.decideRequest(accountId, bookingId(row), 'approve'), '承認しました。お客さまに確定の LINE が届きます。', '承認できませんでした。')
  const undoVisit = (row: StyleRow) => {
    if (style !== 'restaurant' || !row.reservationId) return
    return run(row, () => restaurantTestApi.deleteSeatVisitMark(accountId, row.reservationId!, version(row), crypto.randomUUID()), '来店の印を取り消しました。', '取り消せませんでした。')
  }
  const [cancelTarget, setCancelTarget] = useState<{ row: StyleRow; generation: number } | null>(null)
  const cancelTargetRef = useRef(cancelTarget)
  if (!canWrite) cancelTargetRef.current = null
  useEffect(() => () => { cancelTargetRef.current = null }, [])
  const cancelStoreId = style === 'restaurant' ? store.store?.id ?? null : null
  const cancelScope = useRef({ accountId, style, storeId: cancelStoreId, generation: 0 })
  if (cancelScope.current.accountId !== accountId || cancelScope.current.style !== style || cancelScope.current.storeId !== cancelStoreId) {
    cancelScope.current = { accountId, style, storeId: cancelStoreId, generation: cancelScope.current.generation + 1 }
  }
  const renderedCancelScope = cancelScope.current
  const cancelRow = cancelTarget && cancelTarget === cancelTargetRef.current && cancelTarget.generation === cancelScope.current.generation ? cancelTarget.row : null
  const setCancelRow = (row: StyleRow | null) => {
    if (renderedCancelScope !== cancelScope.current) return
    if (!row && cancelTarget !== cancelTargetRef.current) return
    const target = row ? { row, generation: cancelScope.current.generation } : null
    cancelTargetRef.current = target
    setCancelTarget(target)
  }
  useEffect(() => { setBusy(value => value === 'cancel' ? '' : value) }, [accountId, style, cancelStoreId])
  const [checkoutTarget,setCheckoutTarget]=useState<{row:StyleRow;scope:string;version:number}|null>(null)
  const checkoutRow=checkoutTarget?.scope===scope&&rowWrite?checkoutTarget.row:null
  const openCheckout=(row:StyleRow)=>{if(canWriteRef.current&&currentScope.current===scope&&!busy)setCheckoutTarget({row,scope,version:version(row)})}
  const closeCheckout=()=>setCheckoutTarget(null)
  const saveCheckout=async(checkoutAmount:number|undefined,requestId:string)=>{
    if(!canWriteRef.current||!checkoutTarget||checkoutTarget.scope!==currentScope.current)throw new ApiError(409,'最新の予約を読み直してください。')
    const target=checkoutTarget
    setBusy(target.row.id)
    try {
      await restaurantTestApi.attendance(accountId,target.row.reservationId??target.row.id,{action:'depart',expectedVersion:target.version,requestId,checkoutAmount})
      if(currentScope.current===target.scope){setCheckoutTarget(null);notifyToast('退店にしました。卓が空きました。');await reload()}
    }finally{if(currentScope.current===target.scope)setBusy('')}
  }
  const [refundRow, setRefundRow] = useState<StyleRow | null>(null)
  const [resultRow, setResultRow] = useState<StyleRow | null>(null)
  const [classRow, setClassRow] = useState<StyleRow | null>(null)
  const permissionLock = usePermissionLockReason(canWrite)
  /* 飲食の予約の行は、予約を任されていない担当者にも操作を理由つきで残す。閲覧のみの人には置かない。 */
  const rowLock = style === 'restaurant' && role === 'staff' ? permissionLock ?? undefined : undefined
  const menuFor = (row: StyleRow) => rowMenuItems(style, row, rowWrite, {
    open: openRow,
    visit: (r) => void markVisit(r),
    line: () => router.push('/chats'),
    pay: openPayment,
    copy: (r) => {
      const href = detailHref(r)
      if (!href) { openRow(r); return }
      void navigator.clipboard?.writeText(`${window.location.origin}${href}`).then(() => notifyToast('予約 URL をコピーしました。'))
    },
    roster: (r) => setRosterId(r.id),
    noShow: (r) => void markNoShow(r),
    cancel: (r) => setCancelRow(r),
    refund: (r) => setRefundRow(r),
    cancelClass: (r) => { setRosterId(r.id); setClassRow(r) },
  }, rowLock)
  /** 取り消す（h2lHCH）。理由は口の cancellationReason へ。返金は決済の口（組3）の一部返金・理由つきが要る。 */
  const confirmCancel = async (row: StyleRow, input: CancelReservationInput) => {
    if (!canWriteRef.current || !cancelTarget || cancelTarget !== cancelTargetRef.current || cancelTarget.row !== row || cancelTarget.generation !== cancelScope.current.generation || !accountId) return
    if (style === 'restaurant' && (!cancelScope.current.storeId || (row.booking?.storeId && row.booking.storeId !== cancelScope.current.storeId))) return
    const generation = cancelTarget.generation
    let reasonSaved = false
    setBusy('cancel')
    try {
      if (style === 'restaurant' && row.reservationId) await restaurantTestApi.updateReservation(accountId, row.reservationId, { status: 'cancelled', expectedVersion: version(row), cancellationReason: input.reason })
      else {
        if (row.booking?.kind === 'booking') {
          const revision = row.booking.confirmationRevision
          if (!Number.isSafeInteger(revision) || revision == null || row.booking.version == null) throw new ApiError(409, '予約の版を確認できません。一覧を読み直してください。', 'confirmation_missing')
          const saved = await styleApi.saveBooking(accountId, bookingId(row), { expectedVersion: row.booking.version, expectedConfirmationRevision: revision, cancellationReason: input.reason })
          reasonSaved = true
          const nextRevision = saved.data?.confirmationRevision
          if (!Number.isSafeInteger(nextRevision) || nextRevision !== revision + 1) throw new ApiError(409, '予約の版を確認できません。一覧を読み直してください。', 'confirmation_missing')
          await bookingApi.decideRequest(accountId, bookingId(row), 'cancel', nextRevision)
        } else {
          if (row.booking?.version != null) { await styleApi.saveBooking(accountId, bookingId(row), { expectedVersion: row.booking.version, cancellationReason: input.reason }); reasonSaved = true }
          await bookingApi.decideRequest(accountId, bookingId(row), 'cancel')
        }
      }
      if (cancelScope.current.generation !== generation || cancelTargetRef.current !== cancelTarget) { notifyToast('前に選んだ予約を取り消しました。'); return }
      setCancelRow(null)
      notifyToast('予約を取り消しました。')
      if (input.refund !== 'none' || input.notify) openPayment()
    } catch (caught) { if (caught instanceof ApiError && caught.status === 409 && cancelScope.current.generation === generation && cancelTargetRef.current === cancelTarget) setCancelRow(null); notifyToast(caught instanceof ApiError && caught.code === 'confirmation_missing' ? '予約の版を確認できません。最新の予約を確認してください。' : caught instanceof ApiError && caught.status === 409 ? (reasonSaved ? '理由の保存後に予約が変更されたため、取消しませんでした。最新の予約を確認してください。' : '確認した予約が変更されました。最新の予約を確認してください。') : reasonSaved ? '理由は保存されましたが、取消の結果を確認できません。元のアカウントで予約を確認してください。' : (japaneseDetailOf(caught) || '取り消せませんでした。'), { tone: 'error' }) } finally { if (cancelScope.current.generation === generation) { setBusy(''); void reload() } }
  }
  /** 面談の結果（検討中・成約・見送り）。予約ごとに持つ（ 追記 4 ⑤）。 */
  const saveResult = async (row: StyleRow, outcome: 'considering' | 'won' | 'lost') => {
    setBusy('result')
    try {
      if (row.booking?.kind === 'meet' && row.booking.updatedAt) await styleApi.saveMeetResult(accountId, row.booking.id, { expectedUpdatedAt: row.booking.updatedAt, outcome })
      else await styleApi.saveBooking(accountId, bookingId(row), { expectedVersion: row.booking?.version ?? 1, outcome })
      setResultRow(null)
      notifyToast('結果を付けました。分析の成約率に入ります。')
    } catch (caught) { notifyToast(japaneseDetailOf(caught) || '結果を付けられませんでした。', { tone: 'error' }) } finally { setBusy(''); void reload() }
  }
  const [testMode, setTestMode] = useState(false)
  useEffect(() => { if (accountId) void bookingApi.getPaymentConfig(accountId).then((r) => setTestMode(Boolean(r.data?.testMode))).catch(() => setTestMode(false)) }, [accountId])

  const alertAction = async (action: StyleAlertAction) => {
    if (action.taskId && style === 'restaurant') {
      setBusy(action.id)
      try { await restaurantTestApi.completeChannelCloseTask(accountId, action.taskId); notifyToast('枠を閉じた印を付けました。') } catch (caught) {
        notifyToast(japaneseDetailOf(caught) || '印を付けられませんでした。', { tone: 'error' })
      } finally { await reload(); setBusy('') }
      return
    }
    if (action.href) router.push(action.href)
  }

  /* 出席・無断欠席（全員まとめても）は共通の一括の流れで送る。店・権限・名簿が変わったら残りは送らない。 */
  const attendRunner = useBulkRunner<StyleRoster['members'][number]>({
    getId: (member) => member.bookingId ?? '',
    live: canWrite && roster ? attendanceTargets(roster, null) : [],
    scope: `${accountId}|${canWrite}|${roster?.rowId ?? ''}`,
    allowed: canWrite,
  })
  const attendAccount = useRef(accountId)
  attendAccount.current = accountId
  const attend = async (r: StyleRoster, bookingId: string | null, status: 'attended' | 'no_show' = 'attended') => {
    if (busy || attendRunner.blocked) return
    const ids = attendanceTargets(r, bookingId).map((member) => member.bookingId!)
    if (ids.length === 0) return
    setBusy('attend')
    const startedAccount = accountId
    const out = await attendRunner.each(ids, async (member) => {
      await eventsApi.updateBooking(accountId, member.eventId!, member.bookingId!, { status })
    })
    /* 消すのは自分の印だけ。止まった間に始まった別の操作の印には触らない。 */
    setBusy(value => value === 'attend' ? '' : value)
    if (!out) return
    /* 同じ店のまま止まったら（権限・名簿が変わった）、知らせのとおり名簿を読み直す。店が変わったら前の店には触らない。 */
    if (out.interrupted) {
      if (attendAccount.current === startedAccount) { setRosterRevision(value => value + 1); void load() }
      return
    }
    const failedCount = out.failed.length + out.missing.length
    const word = status === 'attended' ? '出席' : '無断欠席'
    notifyToast(failedCount ? `${formatNumber(failedCount)}人を${word}にできませんでした。` : `${word}にしました。`, failedCount ? { tone: 'error' } : undefined)
    setRosterId(r.rowId)
    setRosterRevision(value => value + 1)
    void load()
  }

  const KIND: Record<string, RestaurantClosureKind> = { 貸切: 'private_event', 臨時休業: 'temporary_closed' }
  const saveClosure = async (input: StyleClosureInput) => {
    setBusy('closure')
    try {
      if (!input.expectedSnapshot) throw new Error('confirmation_unavailable')
      if (style === 'restaurant' && store.store) {
        const res = await restaurantTestApi.createClosure(accountId, { storeId: store.store.id, startDate: input.date, endDate: input.date, allDay: input.allDay, startTime: input.from ?? null, endTime: input.to ?? null, kind: KIND[input.reason] ?? 'other', memo: input.reason, tableIds: input.target === 'seat' ? input.ids : [], expectedSnapshot: input.expectedSnapshot })
        notifyToast(res.data.reservations.length ? `休みを入れました。重なる予約が ${formatNumber(res.data.reservations.length)}件あります（取り消していません）。` : '休みを入れました。')
      } else {
        await styleApi.closeHoursConfirmed(accountId, { date: input.date, target: input.target === 'store' ? 'store' : 'staff', staffIds: input.target === 'staff' ? input.ids : [], allDay: input.allDay, startTime: input.from, endTime: input.to, reason: input.reason, expectedSnapshot: input.expectedSnapshot })
        notifyToast('休みを入れました。予約は取り消していません。')
      }
      setClosureOpen(false)
      void reload()
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409 && (caught.code === 'confirmation_changed' || caught.message === 'confirmation_changed')) {
        const count = (caught.data as { count?: unknown } | null)?.count
        setClosureOpen(false); void reload()
        notifyToast(`予約が変わりました。${typeof count === 'number' ? `現在 ${formatNumber(count)} 件です。` : ''}最新の状態を確認してください。`, { tone: 'error' })
      } else notifyToast(japaneseDetailOf(caught) || '休みを入れられませんでした。', { tone: 'error' })
    } finally { setBusy('') }
  }

  const addNew = (slot?: { date?: string; time?: string; staffId?: string; tableId?: string }) => {
    if (!canWrite) return
    if (style === 'restaurant' && store.store) {
      setReservationPreset({
        date: slot?.date ?? date,
        time: slot?.time,
        tableId: slot?.tableId ?? (slot?.staffId && tables.some((t) => t.id === slot.staffId) ? slot.staffId : undefined),
      })
      setPhoneOpen(true)
    }
    else if (style === 'lesson') router.push('/events')
    else if (style === 'salon' || style === 'consult' || style === 'hotel') {
      const query = new URLSearchParams({ date: slot?.date ?? date })
      const selectedStaff = slot?.staffId ?? staffId
      if (selectedStaff) query.set('staffId', selectedStaff)
      if (slot?.time) query.set('time', slot.time)
      router.push(`/booking/bookings/new?${query}`)
    }
    else router.push('/booking/bookings?new=1')
  }


  return { cfg, router, pathname, params, tab, view, selectView, range, subTab, days, selectedAccountId, accountId, role, roleWrite, canWrite, rowWrite, rowLock, showingPrevious, latestSidebar: dataState?.scope === scope && !dataState.stale ? dataState.snapshot?.sidebar : undefined, previousAt, date, setDate, staff, setStaff, compare, setCompare, search, setSearch, data, setData, failed, setFailed, analytics, setAnalytics, analyticsFailed, setAnalyticsFailed, layout, layoutFailed, setLayout, applyPresentation, metricSelectionFallback, reloadPresentation, defaultMetrics: data?.kpis ?? fallback?.kpis ?? [], viewOpen, setViewOpen, closureOpen, setClosureOpen, phoneOpen, setPhoneOpen, reservationPreset, setReservationPreset, walkInOpen, setWalkInOpen, busy, setBusy, rosterId, setRosterId, asideOpen, setAsideOpen, floors, loadedAt, setLoadedAt, store, tables, courses, boardRevision, bumpBoardRevision, setParam, staffId, compareParam, load, loadAnalytics, cardDefaults, setCardDefaults, roster, setRoster, rosterRow, fallback, restaurantBand, today, preparing, openPayment, reload, asOf, hours, subtitle, openRow, version, run, bookingId, markVisit, futureVisitDialog: futureVisit.dialog, markNoShow, approve, undoVisit, checkoutRow, openCheckout, closeCheckout, saveCheckout, cancelRow, setCancelRow, refundRow, setRefundRow, resultRow, setResultRow, classRow, setClassRow, menuFor, confirmCancel, saveResult, testMode, setTestMode, alertAction, attend, reloadRoster: () => { setRosterRevision(value => value + 1); void load() }, KIND, saveClosure, addNew }
}

import { COMPARE } from './dashboard-options'
