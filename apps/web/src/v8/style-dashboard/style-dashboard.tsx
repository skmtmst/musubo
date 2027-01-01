'use client'
import dynamic from '@/components/shared/deferred-component'
import { CheckoutDialog } from '@/v8/restaurant-reservations/public/checkout'
import { FirstStepsCard, FirstStepsFeedback, shouldKeepFirstStepsVisible, useFirstSteps, FirstRunDoneDialog, FirstRunPopup, useFirstRunPopup, MoreGuideCard } from '@/v8/dashboard/public/first-steps/index'
import { canEditFeature, canViewFeature } from '@/lib/staff-capability'
import { RESTAURANT_RESERVATION_KEY } from '@/lib/restaurant-reservation-access'
import { jstDate } from '@/lib/jst-datetime'
import { canManageRole } from '@/lib/staff-role'
import { ReservationFormRepairNotices, setupSummary } from '@/v8/onboarding/public/setup-card/index'
import { useStyleSetup } from '@/v8/onboarding/public/use-style-setup/index'
import { useSetupWizard } from '@/v8/onboarding/public/setup-wizard/index'
import { StyleChangeInline } from '@/v8/onboarding/public/style-entry/index'
import { FriendAddLink } from '@/v8/dashboard/public/friend-add/index'
import CalendarPeriod from '@/components/shared/calendar-period'
import { formatYen } from '@line-crm/shared';
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import { restaurantWalkIn } from '@/lib/terms'
import { CancelReservationDialog } from '@/components/shared/booking-confirm-dialogs'
import Button from '@/components/shared/button'
import DateField from '@/components/shared/date-field'
import DeltaChip from '@/components/shared/delta-chip'
import Dialog from '@/components/shared/dialog'
import EntitySelect from '@/components/shared/entity-select'
import { KpiValueMotionProvider } from '@/components/shared/kpi-value-motion'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import { lockUnless } from '@/components/shared/permission-lock'
import Notice from '@/components/shared/notice'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { useEventAbsence } from '@/v8/events'
import { RadioCardGroup } from '@/components/shared/radio-card'
import Radio from '@/components/shared/radio'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import RestaurantFloorViewer,{initialFloorView} from '@/components/shared/restaurant-floor-viewer'
import { DetailColumns } from '@/components/templates/detail-columns'
import { ListToolbarEnd, ListToolbarFrame, ListToolbarSearchSlot } from '@/components/shared/list-toolbar'
import SegmentedControl from '@/components/shared/segmented'
import Select from '@/components/shared/select'
import { Tabs } from '@/components/shared/tabs'
import TestModeNote from '@/components/shared/test-mode-note'
import { notifyToast } from '@/components/shared/toast'
import { DashboardPage, DashboardTop, DashboardSubtitle } from '@/components/templates/dashboard-page'
import { styleApi } from '@/lib/api/helpers/styles'
import { formatDate, formatNumber } from '@/lib/format'
import { restaurantTestApi, type RestaurantReservation } from '@/lib/restaurant-test-api'
import { Armchair,BellRing,CalendarCheck,CalendarDays,CalendarX2,Check,CircleUserRound,ClipboardList,Clock3,Copy,CreditCard,ExternalLink,Link2,MessageCircle,Plus,RefreshCw,Repeat2,SlidersHorizontal,Sparkles,UserPlus,UserRoundX,Users,Video } from 'lucide-react'
import type { ReactNode } from 'react'
import { useEffect,useMemo,useRef,useState } from 'react'
import { ReservationCreateDialog } from '@/v8/restaurant/front-desk/public/reservation-create-dialog/index'
import { WalkInDialog } from '@/v8/restaurant/front-desk/public/walk-in-dialog/index'
import { bookingEmptyState, EmptyBookings } from './empty-bookings'
import { StyleAnalyticsView } from './analytics'
import { CalendarScale,DayList,MonthCalendar,WeekCalendar } from './calendar'
import { RANGES,TAB_KEYS,TAB_PARAM,type DashboardTab,type DashboardView } from './config'
import { ANALYTICS_DAYS,COMPARE } from './dashboard-options'
import { jstToday,shiftDate } from './date-range'
import { IntroSlot, useIntroSlot } from './intro-slot'
import { LessonRoster } from './lesson-roster'
import type { IndustryStyle,StyleAlertAction,StyleKpi,StyleRow } from './model'
import { TodayCheck, TodayCheckAlert } from './today-check'
import { useNewBookingAck } from './use-new-booking-ack'
import { usePermissionAccess } from '@/lib/use-feature-access'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { useSeatWaitlistToday } from '@/v8/restaurant/seat-waitlist/public/today/index'
import { withSeatWaitlist } from './seat-waitlist-card'
import { TodayCareBody, useTodayCare, withTodayCare } from './today-care'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { RestaurantTimeTableBoard } from './restaurant-board'
import { restaurantRow } from './restaurant-today'
import { ClosureDialog,ViewDrawer } from './settings-panels'
import { StaffBoard } from './staff-board'
import styles from './style-dashboard.module.css'
import { TodayList } from './today-list'
import { useStyleDashboard } from './use-style-dashboard'
import { withHonorific } from '@line-crm/shared'




/*
 * ★V8 業種ダッシュボード（・・・・。絵 XBkC2）。
 * 4 業種（飲食・サロン・面談・教室）で同じ骨組み：
 *   頭（題＝業種の名前・日付と営業時間・すぐ使う操作）→ 日付の段（今日｜1週間｜1か月・日付・担当・比べる・読み直す）
 *   → 数の帯（5・「？」・前との比べ）→ 異常の帯 → タブ（1枚目・…・分析）＋表示の切り替え（盤｜一覧｜カレンダー）
 *   → 本文｜右の列（新着予約・お支払い・業種のカード）。
 * 動きは BEHAVIOR.md。
 */

const ReservationsPage = dynamic(() => import('@/v8/restaurant/reservations/index').then(module => module.ReservationsPage), { loading: () => <ListState kind="loading" /> })
const UpcomingCustomers = dynamic(() => import('./upcoming-customers').then(module => module.UpcomingCustomers), { loading: () => <ListState kind="loading" /> })

const KPI_ICON: Record<string, ReactNode> = {
  today: <CalendarCheck size={16} aria-hidden="true" />, waiting: <BellRing size={16} aria-hidden="true" />, free: <Armchair size={16} aria-hidden="true" />,
  noshow: <UserRoundX size={16} aria-hidden="true" />, new: <Sparkles size={16} aria-hidden="true" />, rebook: <Repeat2 size={16} aria-hidden="true" />,
  income: <CreditCard size={16} aria-hidden="true" />, meetings: <Video size={16} aria-hidden="true" />, results: <ClipboardList size={16} aria-hidden="true" />,
  week: <CalendarDays size={16} aria-hidden="true" />, classes: <CalendarCheck size={16} aria-hidden="true" />, attendance: <ClipboardList size={16} aria-hidden="true" />,
  fill: <Clock3 size={16} aria-hidden="true" />, recall: <BellRing size={16} aria-hidden="true" />,
}

const ALERT_ICON: Record<NonNullable<StyleAlertAction['icon']>, ReactNode> = {
  external: <ExternalLink size={16} aria-hidden="true" />, check: <Check size={16} aria-hidden="true" />, refresh: <RefreshCw size={16} aria-hidden="true" />,
  link: <Link2 size={16} aria-hidden="true" />, people: <Users size={16} aria-hidden="true" />,
}

function Kpi({ kpi, onPreparing }: { kpi: StyleKpi; onPreparing: () => void }) {
  return (
    <KpiCard
      presentation="band"
      title={kpi.title}
      icon={KPI_ICON[kpi.id] ?? <CircleUserRound size={16} aria-hidden="true" />}
      help={kpi.help}
      helpDisplay="question"
      value={kpi.value}
      valueText={kpi.valueText}
      unit={kpi.unit}
      delta={kpi.delta ? <DeltaChip tone={kpi.delta.tone}>{kpi.delta.text}</DeltaChip> : undefined}
      detail={kpi.detail}
      detailLayout="single"
      action={kpi.link ? kpi.link.href === '#preparing-payment' ? { label: kpi.link.label, onClick: onPreparing } : { label: kpi.link.label, href: kpi.link.href } : undefined}
    />
  )
}

export default function StyleDashboard({ style }: { style: IndustryStyle }) {
  const [floorView,setFloorView]=useState(initialFloorView)
  const [floorId,setFloorId]=useState('')
  const { cfg, router, tab, subTab, view, selectView, range, days, accountId, role, roleWrite, canWrite, rowWrite, rowLock, previousAt, latestSidebar, date, setDate, staff, setStaff, compare, setCompare, search, setSearch, failed, analytics, analyticsFailed, layout, layoutFailed, applyPresentation, metricSelectionFallback, reloadPresentation, defaultMetrics, viewOpen, setViewOpen, closureOpen, setClosureOpen, phoneOpen, setPhoneOpen, reservationPreset, setReservationPreset, walkInOpen, setWalkInOpen, busy, setBusy, rosterId, setRosterId, asideOpen, setAsideOpen, floors, loadedAt, store, tables, courses = [], boardRevision = 0, bumpBoardRevision, setParam, load, loadAnalytics, setCardDefaults, roster, rosterRow, today, preparing, openPayment, reload, subtitle, openRow, markVisit, futureVisitDialog, markNoShow, approve, undoVisit, checkoutRow, openCheckout, closeCheckout, saveCheckout, cancelRow, setCancelRow, refundRow, setRefundRow, resultRow, setResultRow, classRow, setClassRow, menuFor, confirmCancel, saveResult, testMode, alertAction, attend, reloadRoster, KIND, saveClosure, addNew } = useStyleDashboard(style)
  useEffect(()=>setFloorView(initialFloorView),[accountId])

  const setRange = (next: typeof range) => setParam({ range: next === 'today' ? null : next })
  const restaurantListTab = style === 'restaurant' && (tab === 'bookings' || tab === 'people')
  const canSeeCustomers = canViewFeature(RESTAURANT_RESERVATION_KEY, role)
  const absence = useEventAbsence({ accountId, scope: JSON.stringify([style, date, rosterId]), onSaved: reloadRoster })
  const setup = useStyleSetup(accountId || null, role)
  const setupRest = setupSummary(setup.data, !canManageRole(role))
  const wizard = useSetupWizard(accountId || null, setup.data?.state, role, setup.reload, Boolean(setup.error))
  const { qrRequested } = wizard
  const start = useFirstSteps(accountId || null, role, { style, qrOpen: qrRequested, defaultFolded: true })
  /* 初回ポップアップ（枠 02 ＝ PC / 枠 02b ＝ スマホ下部固定）と、上の帯の「はじめの設定 N/9」の札。 */
  const firstRunPopup = useFirstRunPopup({
    accountId: accountId || null, canManage: canManageRole(role), summary: start.summary, guidePhase: wizard.dialog || wizard.open || start.guide.loading ? 'loading' : start.guide.phase,
  })
  const introWaiting = start.status === 'loading' || setup.status === 'loading'
  const introSlot = useIntroSlot({ accountId, style, waiting: introWaiting, failed: Boolean(start.error || setup.error), shape: JSON.stringify([start.folded, start.summary?.done, start.summary?.total]) })
  const emptyBookingState = today ? bookingEmptyState(style, today) : null
  const hasEmptyBookingAction = tab === 'main' && range === 'today' && today && !search && (emptyBookingState === 'no-bookings' || emptyBookingState === 'no-classes')
  const roleLock = role === null ? undefined : lockUnless(roleWrite)
  const bookingLock = usePermissionLockReason(canWrite)
  /* 飲食店の休みは「予約枠・在庫」を任された人だけが入れられる。 */
  const canCloseDays = roleWrite && (style !== 'restaurant' || canEditFeature('/restaurant-test/inventory', role))
  const closureDenied = usePermissionLockReason(canCloseDays)
  const closureLock = roleLock ?? closureDenied
  const writeLock = roleLock ?? bookingLock
  const viewErrors = useSaveFormErrors()
  const restaurantStoreReady = Boolean(accountId && !store.loading && !store.error && store.tableDefinition?.accountId === accountId && store.tableDefinition.snapshot === store.snapshot && store.store && store.snapshot?.stores.includes(store.store))
  const cancelStoreId = cancelRow?.booking?.storeId ?? store.today?.find(row => row.id === cancelRow?.reservationId)?.store_id
  const storeLock = restaurantStoreReady ? undefined : (!store.loading && !store.showingPrevious) || store.error ? '店舗情報を確認できません。店舗の選択を確認するか、読み直してください。' : '店舗情報を読み込んでいます。確認が終わるまでお待ちください。'
  const reservationLock = cfg.walkIn ? storeLock ?? (!today ? failed ? '予約情報を確認できません。読み直してからお試しください。' : '予約情報を読み込んでいます。確認が終わるまでお待ちください。' : undefined) : undefined
  /* 盤の日にちは盤だけの物。上の数の帯は今日のまま動かさない。 */
  const boardFilters = style === 'restaurant' && tab === 'main' && view === 'board'
  const [boardDate, setBoardDate] = useState(date)
  const [boardStaff, setBoardStaff] = useState('all')
  const onBoard = useRef(false)
  useEffect(() => {
    const entered = boardFilters && !onBoard.current
    onBoard.current = boardFilters
    if (!boardFilters) return
    // ほかの表示で選んだ日にちは、盤を開いた時だけ引き継ぐ。
    if (entered && date !== jstToday()) setBoardDate(date)
    // 開いたまま0時を過ぎたら上の数だけを新しい今日へ進め、見ている盤の日にちは動かさない。
    const follow = () => { if (date !== jstToday()) setDate(jstToday()) }
    follow()
    const timer = setInterval(follow, 30_000)
    return () => clearInterval(timer)
  }, [boardFilters, date, setDate])
  useEffect(() => { if (boardFilters && staff !== 'all') { setBoardStaff(staff); setStaff('all') } }, [boardFilters, staff, setStaff])

  const headActions = (
    <>
      {cfg.walkIn ? <Button disabled={role === null} lockedReason={writeLock || storeLock} onClick={() => { if (canWrite && restaurantStoreReady) setWalkInOpen(true) }}><UserPlus size={16} aria-hidden="true" />{restaurantWalkIn}</Button> : null}
      <Button lockedReason={roleLock} {...(roleWrite ? { href: '/broadcasts' } : { disabled: role === null })}><MessageCircle size={16} aria-hidden="true" />LINE を送る</Button>
      <Button disabled={role === null} lockedReason={closureLock} onClick={() => { if (canCloseDays) setClosureOpen(true) }}><CalendarX2 size={16} aria-hidden="true" />休みを入れる</Button>
      <Button disabled={role === null} lockedReason={roleLock} onClick={() => { if (roleWrite) setViewOpen(true) }}><SlidersHorizontal size={16} aria-hidden="true" />表示を変更する</Button>
      {cfg.walkIn || (today && !hasEmptyBookingAction) ? <Button variant="primary" disabled={role === null} lockedReason={writeLock || reservationLock} onClick={() => { if (canWrite && (!cfg.walkIn || (restaurantStoreReady && today))) addNew(boardFilters ? { date: boardDate } : undefined) }}><Plus size={16} aria-hidden="true" />{cfg.primary}</Button> : null}
    </>
  )

  const staffOptions = [{ value: 'all', label: 'すべて' }, ...(today?.staff ?? []).map((s) => ({ value: s.id, label: s.name }))]
  const salonPeriodAnalytics = style === 'salon' && tab === 'analytics' && subTab !== 'payments'
  const analyticsTab = tab === 'analytics'
  const filters = (
    <ListToolbarFrame singleRow data-control-row>
      {analyticsTab
        ? <SegmentedControl aria-label="期間" value={days} onChange={(v) => setParam({ days: v })} options={ANALYTICS_DAYS} />
        : <SegmentedControl aria-label="期間" value={range} onChange={setRange} options={RANGES} />}
      {boardFilters ? null : <><div className={styles.dateBox} data-short={analyticsTab || undefined}><DateField value={date} onChange={setDate} displayFormat={analyticsTab ? 'short' : 'day'} clearable={false} /></div>
      <EntitySelect compact width={152} aria-label={cfg.staffNoun} valuePrefix={`${cfg.staffNoun}：`} value={staff} onChange={setStaff} options={staffOptions} /></>}
      <ListToolbarEnd>
        <Select size="content" label="比べる" aria-label="比べる" value={compare} onChange={setCompare} options={COMPARE} />
        {previousAt
          ? <span className={styles.updated} role="status" data-dashboard-previous={failed ? 'failed' : 'updating'}>前回 {formatDate(previousAt, { style: 'time' })} の表示{failed ? '（読み直せませんでした）' : '・更新中…'}</span>
          : loadedAt ? <span className={styles.updated}>更新 {formatDate(loadedAt, { style: 'time' })}</span> : null}
        {/* 上の段を軽くするため、読み直しは文字の押し口にする（題右は型が「…」へ畳む）。 */}
        {analyticsTab ? null : <Button variant="text" onClick={() => void reload()}><RefreshCw size={16} aria-hidden="true" />読み直す</Button>}
      </ListToolbarEnd>
    </ListToolbarFrame>
  )

  const resultRows = useMemo(() => (style === 'consult' ? (today?.rows ?? []).filter((r) => r.action === 'result') : []), [style, today?.rows])
  const tabItems = TAB_KEYS.filter((key) => key !== 'people' || style !== 'restaurant' || role === null || canSeeCustomers).map((key: DashboardTab) => ({
    label: cfg.tabs[key],
    ...(style === 'consult' && key === 'bookings' && resultRows.length ? { count: resultRows.length, countTone: 'warning' as const } : {}),
    current: key === tab,
    onClick: () => setParam({ tab: key === 'main' ? null : TAB_PARAM[key] }),
  }))
  const viewSwitch = tab === 'main' ? (
    <SegmentedControl aria-label="表示" appearance="track" size="small" fit="content" value={view} onChange={(v: DashboardView) => (selectView ? selectView(v) : setParam({ view: v === cfg.defaultView ? null : v }))} options={cfg.views} />
  ) : null

  /* 右の列は「今日の確認」1枚。項目ごとに開け閉めし、開き方は本人・アカウント・スタイルごとに覚える。書く操作は書ける人だけ（今までの右の列と同じ）。 */
  /* 席のキャンセル待ちは、書ける人（口と同じオーナー・管理者・スタッフ）だけ店のキャンセル待ちを読み、人数の札と待っている人の行を出す。 */
  const seatWaitlist = useSeatWaitlistToday({ accountId: accountId || '', storeId: store.store?.id ?? '', storeName: store.store?.name, enabled: style === 'restaurant' && roleWrite && restaurantStoreReady, onPreparing: preparing.open })
  const care = useTodayCare({ store, courses, sidebar: latestSidebar, access: role === null ? null : canSeeCustomers })
  const waitlistCards = withSeatWaitlist(today?.side ?? [], seatWaitlist)
  const sideCards = style === 'restaurant' && today ? withTodayCare(waitlistCards, care) : waitlistCards
  /*
   * 新着予約の確認済み：送れるのは口と同じく予約を編集できる人だけ（ホームの編集権限は問わない）。閲覧の代理ログイン中は管理者でも送らない。
   * 表示は送れるかと分け、送れない人にも同じ操作を灰色で出して理由を吹き出しで伝える（理由の文は共通の表）。役割の確認中は理由なしの押せない形。
   */
  const canEditReservations = usePermissionAccess('/restaurant-test/reservations')
  const ackLockedReason = usePermissionLockReason(canEditReservations)
  const newBookingAck = useNewBookingAck({ accountId: accountId || null, style, enabled: style === 'restaurant' && role !== null && canEditReservations && !ackLockedReason, refresh: load })
  const ackLock = style === 'restaurant' && !newBookingAck.active ? { reason: ackLockedReason } : undefined
  const side = sideCards.length ? <TodayCheck cards={sideCards} accountId={accountId || null} style={style} canWrite={rowWrite} ack={newBookingAck} ackLock={ackLock} extra={{ pay: testMode ? <TestModeNote /> : null }} bodies={{ ...(seatWaitlist.active ? { waitlist: seatWaitlist.body } : {}), ...(style === 'restaurant' ? { care: <TodayCareBody care={care} onRetry={() => void store.reload()} /> } : {}) }}
    onAction={(card) => (card.id === 'pay' ? openPayment() : card.id === 'rebook' ? preparing.open(card.title) : router.push('/broadcasts'))} /> : null

  const shownRoster = style === 'lesson' && (rosterId === undefined ? view !== 'calendar' : rosterId !== null && roster?.rowId === rosterId) ? roster : null
  let body: ReactNode
  const cancelRestaurantReservation = (r: RestaurantReservation) => setCancelRow({
    ...restaurantRow(r),
    booking: { id: r.id, storeId: r.store_id, kind: 'restaurant', version: r.customer_version ?? 1, updatedAt: null, price: 0, partySize: r.guest_count, startsAt: r.starts_at },
  })
  const editRestaurantReservation = (date: string, id: string) => router.push(`/restaurant-test/reservations?date=${encodeURIComponent(date)}&id=${encodeURIComponent(id)}`)
  if (restaurantListTab && tab === 'people' && !canSeeCustomers) {
    body = role === null ? <ListState kind="loading" /> : <ListState kind="forbidden" title="予約を見る権限がありません" description="管理者に、予約の閲覧を許可してもらってください。" />
  } else if (restaurantListTab) {
    body = store.store
      ? tab === 'people'
        ? <UpcomingCustomers key={`${accountId}/${store.store.id}`} accountId={store.accountId} storeId={store.store.id} tables={tables} courses={courses} role={role} canWrite={rowWrite && restaurantStoreReady} busy={Boolean(busy)} revision={boardRevision}
            onCancelReservation={cancelRestaurantReservation} onEditReservation={(r) => editRestaurantReservation(jstDate(new Date(r.starts_at)), r.id)} onReloadDashboard={() => void reload()} />
        : <ReservationsPage key={`${accountId}/${store.store.id}`} embedded storeId={store.store.id} revision={boardRevision} />
      : store.settled === false || store.loading ? <ListState kind="loading" />
      : store.error ? <ListState kind="error" title="店舗情報を読み込めませんでした" onRetry={() => void store.reload()} />
      : <ListState kind="empty" title="店舗がまだ登録されていません" description="店舗を登録すると、ここで予約を確認できます。" action={canManageRole(role) ? <Button href="/restaurant-test/stores/new">店舗を登録する</Button> : undefined} />
  } else if (!today) {
    body = failed ? <ListState kind="error" title="ダッシュボードを読み込めませんでした" onRetry={() => void reload()} /> : <ListState kind="loading" loadingShape="cards" />
  } else if (tab === 'analytics') {
    body = <StyleAnalyticsView fullWidthKpis={salonPeriodAnalytics} data={analytics} error={analyticsFailed} onTab={(t) => setParam({ sub: t })} onRetry={() => void loadAnalytics()} onRowOpen={() => router.push(cfg.links.bookings)} />
  } else if (style === 'consult' && tab === 'bookings') {
    // 結果待ち（OJ4Vu）：実施した面談のうち、結果をまだ付けていない物。押すと結果を付ける窓。
    // 右の列は1枚目と同じ開閉（狭い板ではタブの段の［今日の確認を見る］で開く）。
    body = (
      <DetailColumns variant="style-dashboard" asideLabel="今日の動き" expanded={asideOpen} onExpandedChange={setAsideOpen} showToggle={false} aside={side}>
          <TodayList style={style} rows={resultRows} note={`${formatNumber(resultRows.length)}件中 1〜${formatNumber(resultRows.length)}件・結果を付けると、分析の成約率に入ります`} canWrite={rowWrite} busyId={busy} menuFor={menuFor}
            onVisit={(r) => void markVisit(r)} onDepart={openCheckout} onUndo={() => {}} onResult={(r) => setResultRow(r)}
            empty={<ListState kind="empty" title="結果待ちの面談はありません" description="実施した面談に結果を付けると、ここから消えます。" />} />
      </DetailColumns>
    )
  } else if (tab !== 'main') {
    body = <ListState kind="empty" title={`${cfg.tabs[tab]}の一覧は専用の画面にあります`} description={`確認と操作は［${cfg.tabs[tab]}を開く］から行えます。`} action={<Button href={tab === 'bookings' ? cfg.links.bookings : cfg.links.people}>{`${cfg.tabs[tab]}を開く`}</Button>} />
  } else {
    const rows = today.rows.filter((r) => !search || r.name.includes(search) || (r.sub ?? '').includes(search) || (r.course ?? '').includes(search))
    const emptyBookings = hasEmptyBookingAction ? <EmptyBookings style={style} day={date === jstToday() ? '今日' : 'この日'} today={today} canWrite={canWrite} role={role} onBook={() => addNew()} onCreateClass={() => router.push('/events/new')} /> : null
    const filteredEmpty = <ListState kind="empty" emptyPreset="filtered" action={<Button onClick={() => setSearch('')}>検索を外す</Button>} />
    let main: ReactNode
    let aside: ReactNode = side
    if (view === 'calendar') {
      const calendarScale = <CalendarScale range={range} onRange={setRange} />
      if (range === 'month' && today.month) {
        main = <MonthCalendar scale={calendarScale} month={today.month} onMove={(s) => setDate(s === 0 ? jstToday() : shiftDate(date, 'month', s))} onDay={(d) => setDate(d)} />
        aside = <DayList month={today.month} href={cfg.links.bookings} canWrite={canWrite} />
      } else if (today.week) {
        main = <WeekCalendar scale={calendarScale} empty={emptyBookings} week={today.week} period={range === 'today' ? 'day' : 'week'} canWrite={canWrite} onMove={(s) => setDate(s === 0 ? jstToday() : shiftDate(date, range === 'today' ? 'today' : 'week', s))} onSlot={(day, time) => addNew({ date: day, time })} onOpen={(id) => { const row = today.rows.find((item) => item.id === id); if (row) openRow(row) }} />
        aside = null
      } else main = emptyBookings ?? <ListState kind="empty" title="カレンダーに出す予約はまだありません" />
    } else if (view === 'floor') {
      const floor = floors?.find((f) => f.id === floorId) ?? floors?.[0]
      main = floor ? <RestaurantFloorViewer lead={floors && floors.length > 1 ? <SegmentedControl fit="content" size="medium" aria-label="階・エリア" value={floor.id} onChange={setFloorId} options={floors.map((f) => ({ value: f.id, label: f.name }))} /> : undefined} view={floorView} onViewChange={setFloorView} floor={floor} labels={tables.map((t) => ({ id: t.id, label: t.code, active: Boolean(t.is_active), capacity: t.max_capacity }))} onSelect={() => router.push('/restaurant-test/tables')} />
        : <ListState kind="empty" title="座席の図がまだありません" action={canWrite ? <Button href="/restaurant-test/tables">座席の図を作る</Button> : undefined} />
    } else if (style === 'restaurant' && view === 'board') {
      if (store.loading) {
        main = <ListState kind="loading" />
      } else if (store.error || !store.store) {
        main = <ListState kind="error" title="店舗情報を確認できませんでした" error={store.error} onRetry={() => void store.reload()} />
      } else {
        main = (
          <RestaurantTimeTableBoard
            accountId={store.accountId}
            storeId={store.store.id}
            storeName={store.store.name}
            date={boardDate}
            today={jstToday()}
            onDate={setBoardDate}
            staffOptions={staffOptions}
            onStaff={setBoardStaff}
            staffFilter={boardStaff}
            staffFilterName={today.staff.find((s) => s.id === boardStaff)?.name}
            search={search}
            onSearch={setSearch}
            searchPlaceholder={cfg.search}
            tables={tables}
            courses={courses}
            canWrite={rowWrite}
            previousRows={store.showingPrevious && boardDate === jstToday() ? store.today : null}
            role={role}
            storeReady={restaurantStoreReady}
            busy={Boolean(busy)}
            revision={boardRevision}
            onSlot={(tableId, time) => {
              if (canWrite && restaurantStoreReady) addNew({ date: boardDate, time, tableId })
            }}
            onCancelReservation={cancelRestaurantReservation}
            onEditReservation={(id) => editRestaurantReservation(boardDate, id)}
            onReloadDashboard={() => void reload()}
          />
        )
      }
    } else if (view === 'board' && today.board) {
      main = <StaffBoard empty={search && !today.board.entries.some(e => e.name.includes(search) || e.menu.includes(search)) ? filteredEmpty : emptyBookings} board={today.board} search={search} onSearch={setSearch} canWrite={canWrite} onSlot={(staffId, time) => addNew({ staffId, time })}
        showAvatar={style !== 'hotel'} legendLabels={style === 'hotel' ? { active: '利用中・進行中', completed: '終了・利用済み' } : undefined}
        entryItems={(e) => menuFor(today.rows.find((r) => r.id === e.id) ?? { id: e.id, time: e.start, name: e.name })} />
    } else {
      main = (
        <>
          {/* 探す欄は左に置く（追加決まり1）。帯の余白が付かない包み（ListToolbarSearchSlot）で幅を保つ。 */}
          {style !== 'lesson' ? <div className={styles.listTools} data-dashboard-list-tools><div className={styles.search}><ListToolbarSearchSlot width={220} search={{ value: search, onChange: setSearch, placeholder: cfg.search }} /></div></div> : null}
          {rows.length > 0 ? emptyBookings : null}
          <TodayList style={style} rows={rows} note={today.rowsNote} canWrite={rowWrite} lockedReason={rowLock} busyId={busy} menuFor={menuFor} onVisit={(r) => void markVisit(r)} onNoShow={(r) => void markNoShow(r)} onApprove={(r) => void approve(r)} onResult={(r) => setResultRow(r)} onDepart={openCheckout} onUndo={(r) => void undoVisit(r)}
            empty={search ? filteredEmpty : emptyBookings ?? <ListState kind="empty" title={`${range === 'today' ? '今日' : range === 'week' ? '今週' : '今月'}の${style === 'consult' ? '面談' : style === 'lesson' ? 'クラス' : '予約'}はありません`} description={canWrite ? (style === 'consult' ? '予約の URL を案内すると、空いた時間に入ります。' : '空いている時間に予約を入れられます。') : undefined}
              action={style === 'consult' ? <Button variant="primary" onClick={() => { void navigator.clipboard?.writeText(`${window.location.origin}/booking`).then(() => notifyToast('予約 URL をコピーしました。')) }}><Copy size={16} aria-hidden="true" />予約 URL をコピー</Button> : <Button variant="primary" disabled={role === null} lockedReason={writeLock} onClick={() => { if (canWrite) addNew() }}><Plus size={16} aria-hidden="true" />{cfg.primary}</Button>} />}
            selectedId={style === 'lesson' ? (shownRoster ? shownRoster.rowId : null) : undefined} onSelect={style === 'lesson' ? (r) => setRosterId(r.id) : undefined} />
        </>
      )
    }
    if (shownRoster) aside = <LessonRoster roster={shownRoster} canWrite={canWrite} onClose={() => setRosterId(null)} onPay={openPayment} onAttend={(name) => void attend(shownRoster, name)} onAbsent={(name) => void attend(shownRoster, name, 'no_show')} absenceAllowed={absence.allowed} absenceLockedReason={absence.lockedReason} onReportAbsence={member => { if (member.bookingId && member.eventId && member.startsAt) absence.open({ bookingId: member.bookingId, eventId: member.eventId, startsAt: member.startsAt, name: member.name }) }} onLine={() => router.push('/broadcasts')} onCancelClass={() => { if (canWrite && rosterRow?.id === shownRoster.rowId) setClassRow(rosterRow) }} />
    body = (
      <DetailColumns variant={shownRoster ? 'style-roster' : 'style-dashboard'} aside={aside} asideLabel="今日の動き" expanded={asideOpen} onExpandedChange={setAsideOpen}
        showToggle={false}>{main}</DetailColumns>
    )
  }
  /* 追加決まり1: 右の列の開閉はタブの段の右端へ。タブの下に1つだけの段を作らない。 */
  const monthDayList = tab === 'main' && view === 'calendar' && range === 'month' && !!today?.month && !shownRoster
  const asideLabel = asideOpen ? '右の列を畳む' : roster ? '名簿を見る' : monthDayList ? '選んだ日の予約を見る' : '今日の確認を見る'
  const mainAside = tab === 'main' && !!today && (shownRoster ? true : view === 'calendar'
    ? (range === 'month' && !!today.month) || (!today.week && sideCards.length > 0)
    : sideCards.length > 0)
  const resultAside = style === 'consult' && tab === 'bookings' && !!today && sideCards.length > 0
  const asideToggle = mainAside || resultAside
  /* タブの段の右端の操作。狭い幅ではタブの下へ折り返す（タブに重ねない）。 */
  const tabRowActions = viewSwitch || asideToggle ? (
    <div className={styles.tabRowActions}>
      {viewSwitch}
      {asideToggle ? <span className={styles.tabAsideToggle}>{!asideOpen && style === 'restaurant' ? <TodayCheckAlert card={sideCards.find((card) => card.id === 'care')} /> : null}<Button size="compact" aria-expanded={asideOpen} onClick={() => setAsideOpen(!asideOpen)}>{asideLabel}</Button></span> : null}
    </div>
  ) : null

  const alert = !restaurantListTab && tab !== 'analytics' ? today?.alert : null

  return (
    <KpiValueMotionProvider scope={accountId ? JSON.stringify([accountId, style, date, range, days, staff, compare, tab, subTab, view]) : null}>
    <DashboardPage boardId={`style-${style}`} initialContent={{ scope: JSON.stringify([accountId, style]), pending: (introWaiting && introSlot.reserved === null) || (!today && !failed) }} title={cfg.title} help={cfg.help} actions={headActions}>
      <div className={styles.inset}>
        <DashboardTop intro={<>
        {absence.notice}
        {absence.dialog}
        {!roleWrite && role !== null ? <ReadOnlyNotice /> : null}
        {style === 'restaurant' && store.error && tab !== 'bookings' ? <Notice tone="warn" action={<>{canWrite ? <Button href="/settings/booking-media">店舗の選択を確認する</Button> : null}<Button onClick={() => void store.reload()}>店舗情報を読み直す</Button></>}>{canWrite ? '店舗情報を確認できませんでした。店舗の選択を確認するか、読み直してください。' : '店舗情報を確認できませんでした。読み直しても解決しない場合は管理者にお問い合わせください。'}</Notice> : null}
        {/* 未設定のボタンの警告の帯は出さない（承認済み Pen「はじめにやること08d_v04」でこの帯を削除）。 */}
        <IntroSlot slot={introSlot}>
        <ReservationFormRepairNotices notices={start.progress?.notices} role={role}/>
        {role !== null && (start.summary || start.error || setupRest || setup.error || !canManageRole(role)) ? <FirstStepsCard styleEntry={<StyleChangeInline state={setup.data?.state} error={setup.error} onRetry={setup.reload} />} onRetry={start.reload} summary={start.summary} keepVisible={shouldKeepFirstStepsVisible(start, setup)} folded={start.folded} onToggle={start.toggle} readOnly={role === 'viewer'} role={role} guide={start.guide} firstMessageInline={style === 'restaurant'}
          onRecheck={start.watchExpired ? start.rewatch : undefined}
          feedback={<>{start.error ? <FirstStepsFeedback error={start.error} onRetry={start.reload} /> : null}
            {setup.error && canManageRole(role) ? <ListState kind="error" density="compact" title="使い方の設定を確認できませんでした" error={setup.error} onRetry={setup.reload} /> : null}</>} /> : null}
        {/* はじめにやることが全部済んだ飲食店だけ「もっと使いこなす」（A08）。 */}
        {style === 'restaurant' && accountId && canManageRole(role) && start.summary && start.summary.done >= start.summary.total && !shouldKeepFirstStepsVisible(start, setup) ? <MoreGuideCard accountId={accountId} steps={start.progress?.moreGuide} /> : null}
        </IntroSlot>
        {metricSelectionFallback ? <Notice tone="info" action={<Button onClick={reloadPresentation}>表示設定を読み直す</Button>}>保存した表示設定を確認できないため、業種の初期表示にしています。</Notice> : null}
        </>} controls={restaurantListTab ? undefined : <div className={styles.head}>{subtitle ? <DashboardSubtitle>{subtitle}</DashboardSubtitle> : null}{filters}</div>}>
        {salonPeriodAnalytics || restaurantListTab || (today && today.kpis.length === 0) ? null : <KpiBand layout="link-row" maxColumns={5} data-style-dashboard={style}>
          {(today?.kpis ?? []).map((kpi) => <Kpi key={kpi.id} kpi={kpi} onPreparing={openPayment} />)}
        </KpiBand>}
        </DashboardTop>
        {alert ? (
          <Notice tone="warn" role="status" heading={alert.title} className={styles.alert}
            action={alert.actions.length ? <div className={styles.alertActions}>{alert.actions.map((a) => {
              const actionLock = a.icon === 'external' ? undefined : writeLock
              return (
              <Button key={a.id} size="compact" lockedReason={actionLock}
                {...(a.taskId || !a.href || actionLock ? { disabled: role === null, busy: busy === a.id, onClick: () => { if (!actionLock) void alertAction(a) } } : { href: a.href, external: a.icon === 'external' })}>{a.icon ? ALERT_ICON[a.icon] : null}{a.label}</Button>
              )
            })}</div> : undefined}>
            {alert.detail}
          </Notice>
        ) : null}
      </div>
      <div className={styles.tabRow}>
        <Tabs items={tabItems} label={`${cfg.title}のタブ`} size="compact" line="none" />
        {tabRowActions}
      </div>
      <div className={styles.content}><CalendarPeriod period={view === 'calendar' && today ? range === 'month' ? date.slice(0, 7) : today.week?.days[0]?.date ?? date : ''} scope={`${accountId}/${style}/${view}/${range}`}>{body}</CalendarPeriod></div>
      {style === 'restaurant' && store.store ? (
        <>
          <ReservationCreateDialog allergyAccountId={store.store.line_account_id ?? null} staffRole={role} storeName={store.store.name} tableDefinition={store.tableDefinition} open={phoneOpen} accountId={store.accountId} storeId={store.store.id} tables={tables} courses={store.snapshot?.menuItems ?? []} preset={reservationPreset} onClose={() => { setPhoneOpen(false); setReservationPreset(null) }}
            onSaved={({ lineFailed }) => { setPhoneOpen(false); setReservationPreset(null); bumpBoardRevision?.(); notifyToast(lineFailed ? '予約は入れました。LINE の確認は送れていません。' : '予約を入れました。', lineFailed ? { tone: 'error' } : undefined); void reload() }} />
          <WalkInDialog allergyAccountId={store.store.line_account_id ?? null} staffRole={role} tableDefinition={store.tableDefinition} open={walkInOpen} accountId={store.accountId} storeId={store.store.id} tables={tables} onClose={() => setWalkInOpen(false)}
            onSaved={({ seated }) => { setWalkInOpen(false); bumpBoardRevision?.(); notifyToast(seated ? '入店にしました。' : '席は取りました。来店の印は付けられませんでした。表の［来店］を押してください。', seated ? undefined : { tone: 'error' }); void reload() }} />
        </>
      ) : null}
      <SaveErrorScope errors={viewErrors}><ViewDrawer open={viewOpen} layout={layout} failed={layoutFailed} onRetry={reloadPresentation} industry={style} defaultMetrics={defaultMetrics} busy={busy === 'layout'} onClose={() => setViewOpen(false)}
        onChangeStyle={(next) => { if (!layout) return; setBusy('layout'); void styleApi.save(accountId, { expectedVersion: layout.version, style: next }).then(() => { notifyToast('型を変えました。'); window.location.assign('/') }).catch((e) => { if (!viewErrors.capture(e)) notifyToast(japaneseDetailOf(e) || '型を変えられませんでした。', { tone: 'error' }) }).finally(() => setBusy('')) }}
        onReset={() => { if (!layout) return; setBusy('layout'); void styleApi.resetCards(accountId, layout.version).then((r) => { if (!applyPresentation(r.data, true)) return; setCardDefaults(r.data.cards); notifyToast('型に戻しました。') }).catch((e) => notifyToast(japaneseDetailOf(e) || '型に戻せませんでした。', { tone: 'error' })).finally(() => setBusy('')) }}
        onSave={(next, metricIds) => { if (!layout) return; setBusy('layout'); void styleApi.saveCards(accountId, layout.version, next.map((c) => ({ id: c.id, visible: c.on })), metricIds).then((r) => { if (!applyPresentation(r.data)) return; setViewOpen(false); notifyToast('表示を保存しました。'); void load() }).catch((e) => { if (!viewErrors.capture(e)) notifyToast(japaneseDetailOf(e) || '表示を保存できませんでした。時間をおいて、もう一度お試しください。', { tone: 'error' }) }).finally(() => setBusy('')) }} /></SaveErrorScope>
      <ClosureDialog key={JSON.stringify([accountId, store?.store?.id ?? null])} open={closureOpen} date={boardFilters ? boardDate : date} busy={busy === 'closure'} seatNoun={style === 'restaurant' ? '卓' : style === 'lesson' ? '講師' : '担当者'} accountId={accountId} store={style === 'restaurant' && store.store ? { id: store.store.id, name: store.store.name } : undefined}
        targets={{ staff: style === 'restaurant' ? [] : (today?.staff ?? []), seats: style === 'restaurant' ? closureTables(tables) : [] }}
        affectedNote="その時間の予約は取り消しません。重なる予約への連絡は自動では送られません。"
        onClose={() => setClosureOpen(false)}
        onSave={(input) => saveClosure(input)}
        preview={async (input) => {
          if (style === 'restaurant' && store.store) {
            const res = await restaurantTestApi.previewClosure(accountId, { storeId: store.store.id, startDate: input.date, endDate: input.date, allDay: input.allDay, startTime: input.from ?? null, endTime: input.to ?? null, kind: KIND[input.reason] ?? 'other', memo: input.reason, tableIds: input.target === 'seat' ? input.ids : [] })
            if (!res.data.confirmationSnapshot) throw new Error('confirmation_unavailable')
            return { snapshot: res.data.confirmationSnapshot, rows: res.data.reservations.map((r) => ({ time: formatDate(r.startsAt, { style: 'time' }), name: `${withHonorific(r.customerName, 'さま')}`, sub: `${r.guestCount}名`, pay: null })) }
          }
          const res = await styleApi.closureConfirmation(accountId, { date: input.date, target: input.target === 'store' ? 'store' : 'staff', staffIds: input.target === 'staff' ? input.ids : [], allDay: input.allDay, startTime: input.from, endTime: input.to, reason: input.reason })
          return { snapshot: res.data.snapshot, rows: res.data.reservations.map((r) => ({ time: formatDate(r.startsAt, { style: 'time' }), name: `${withHonorific(r.name, 'さま')}`, sub: `${formatNumber(r.partySize)}名`, pay: null })) }
        }}
        mediaNote={style === 'restaurant' ? '他の予約サイトの同じ時間の枠は、それぞれの管理画面で閉じてください。' : null} />
      {/* 「はじめの設定を始めましょう」（承認済み Pen 枠 02 / 02b）。 */}
      {firstRunPopup.open && start.summary ? (
        <FirstRunPopup
          summary={start.summary}
          style={style}
          onStartGuide={() => { firstRunPopup.close(); start.guide.start() }}
          onClose={firstRunPopup.close}
          styleEntry={<StyleChangeInline state={setup.data?.state} error={setup.error} onRetry={setup.reload} />}
        />
      ) : null}
      {start.arrived && style !== 'restaurant' && accountId && canManageRole(role) ? <FirstRunDoneDialog accountId={accountId} style={style} minutes={start.firstRun?.minutes ?? null} steps={start.steps} progress={start.progress} onClose={start.dismissArrived} /> : null}
      {futureVisitDialog}
      {checkoutRow?<CheckoutDialog key={`${accountId}/${checkoutRow.id}`} description={`${withHonorific(checkoutRow.name)}・${checkoutRow.people??'—'}名・${checkoutRow.seat??'未配席'}`} canWrite={canWrite} onClose={closeCheckout} onSave={saveCheckout} onReload={()=>{closeCheckout();void reload()}}/>:null}
      {preparing.dialog}
      {seatWaitlist.overlays}
      {cancelRow ? (
        <CancelReservationDialog cancellationOnly targetSummary={<OperationTargetSummary accounts={[{ id: accountId }]} store={style === 'restaurant' ? (restaurantStoreReady && store.store && cancelStoreId === store.store.id ? { id: store.store.id, name: store.store.name } : { id: '' }) : undefined} />} open title={`${withHonorific(cancelRow.name, 'さま')}の予約を取り消しますか？`} subtitle={[cancelRow.time, cancelRow.people ? `${formatNumber(cancelRow.people)}名` : null, cancelRow.seat ?? cancelRow.staff, cancelRow.course].filter(Boolean).join('・')}
          facts={[{ label: 'お支払い', value: cancelRow.booking?.price ? `${formatYen(cancelRow.booking.price * (style === 'restaurant' ? cancelRow.booking.partySize : 1))}（支払いの記録は決済の口から）` : 'お支払いなし' }]}
          fullAmount={cancelRow.booking?.price ? cancelRow.booking.price * (style === 'restaurant' ? cancelRow.booking.partySize : 1) : null} testMode={testMode} busy={busy === 'cancel'}
          messageFor={(i) => `${withHonorific(cancelRow.name, 'さま')}　${i.reason ? `${i.reason}で` : style === 'hotel' ? 'ホテルの都合で' : 'お店の都合で'} ${cancelRow.time} のご予約を取り消しました。申し訳ありません。${i.refund === 'full' ? 'お支払いは全額を返金します。' : ''}`}
          onClose={() => setCancelRow(null)} onConfirm={(i) => void confirmCancel(cancelRow, i)} />
      ) : null}
      {refundRow ? (
        <Dialog open title="返金について" description={`${withHonorific(refundRow.name, 'さま')}・${refundRow.time}`} onCancel={() => setRefundRow(null)}>
          <p className="text-body">この画面から返金はできません。</p>
        </Dialog>
      ) : null}
      {classRow ? (
        <Dialog open title="休講について" description={`${classRow.name}・${classRow.time}${classRow.endTime ?? ''}・${classRow.sub ?? ''}`} onCancel={() => setClassRow(null)}>
          <p className="text-body">この画面から休講にはできません。</p>
          <p className="text-body">予約の変更や返金、LINE での連絡は行われません。</p>
        </Dialog>
      ) : null}
      {resultRow ? <ResultDialog row={resultRow} busy={busy === 'result'} onClose={() => setResultRow(null)} onSave={(outcome) => void saveResult(resultRow, outcome)} /> : null}
      {wizard.dialog}
      {qrRequested ? <FriendAddLink dialogOnly officialProfileUrl={undefined} canManage={canManageRole(role)} /> : null}
    </DashboardPage>
    </KpiValueMotionProvider>
  )
}

const OUTCOMES = [{ value: 'considering', label: '検討中' }, { value: 'won', label: '成約' }, { value: 'lost', label: '見送り' }] as const

/** 面談の［結果を付ける］の窓。結果は予約ごと。人の段階のタグも口が同じ時に直す。 */
function ResultDialog({ row, busy, onClose, onSave }: { row: StyleRow; busy: boolean; onClose: () => void; onSave: (outcome: 'considering' | 'won' | 'lost') => void }) {
  const [value, setValue] = useState<'considering' | 'won' | 'lost'>('considering')
  return (
    <Dialog open title="結果を付ける" description={`${withHonorific(row.name, 'さま')}・${row.time}${row.endTime ?? ''}・${row.sub ?? ''}`} designWidth={480} busy={busy} confirmLabel="結果を付ける" onCancel={onClose} onConfirm={() => onSave(value)}>
      <RadioCardGroup className={styles.resultChoices} legend="面談の結果">
        {OUTCOMES.map((o) => <Radio key={o.value} name="outcome" checked={value === o.value} onChange={() => setValue(o.value)}>{o.label}</Radio>)}
      </RadioCardGroup>
    </Dialog>
  )
}

/** 休みを入れる窓の卓の札。同じ名前の卓は番号を添えて見分ける。 */
function closureTables(tables: { id: string; code: string; label: string; is_active: number }[]) {
  const active = tables.filter((t) => t.is_active !== 0)
  const count = new Map<string, number>()
  for (const t of active) count.set(t.label || t.code, (count.get(t.label || t.code) ?? 0) + 1)
  return active.map((t) => { const name = t.label || t.code; return { id: t.id, name: (count.get(name) ?? 0) > 1 && t.code && t.code !== name ? `${name}（${t.code}）` : name } })
}
