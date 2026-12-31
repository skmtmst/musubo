// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountStyle } from '@line-crm/shared'
import type { BookingAdminDetail, BookingRequest } from '@/lib/api'
import type { BookingDetailModel } from './detail/use-booking-detail'
import BookingDetailV8 from './booking-detail'
import BookingLedgerPage from './page'
import BookingDetailScreen from './detail/detail-screen'
import SalonChartTab from '@/v8/friend-detail/salon-chart-tab'
import type { SalonChartOverview } from '@/lib/api/salon-charts'

const mocks = vi.hoisted(() => ({
  style: { current: 'salon' as AccountStyle },
  accountId: { current: 'acc-salon' as string | null },
  getBooking: vi.fn(),
  listRequests: vi.fn(),
  requestsSummary: vi.fn(),
  listMenus: vi.fn(),
  listStaff: vi.fn(),
  staffMe: vi.fn(),
  salonOverview: vi.fn(),
}))

vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({
    data: { style: mocks.style.current },
    error: null,
    reload: vi.fn(),
    stale: false,
    status: 'ready' as const,
  }),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: mocks.accountId.current,
    selectedAccount: { id: mocks.accountId.current, name: '表参道サロン', liffId: 'liff-1' },
    accounts: [],
    loading: false,
  }),
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))

vi.mock('@/lib/use-feature-access', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/use-feature-access')>()
  return {
    ...actual,
    usePermissionAccess: () => true,
  }
})

vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a>,
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams('view=list&status=confirmed'),
  usePathname: () => '/booking/bookings',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: { me: mocks.staffMe },
    },
    bookingApi: {
      ...actual.bookingApi,
      ...(await import('@/test-utils/booking-visit-api-mock')).bookingVisitApiMock(),
      getBooking: mocks.getBooking,
      listRequests: mocks.listRequests,
      requestsSummary: mocks.requestsSummary,
      listMenus: mocks.listMenus,
      listStaff: mocks.listStaff,
      getBreaks: async () => ({ breaks: [] }),
      getAvailabilityBatch: async () => ({ by_menu: [] }),
    },
  }
})

vi.mock('@/lib/api/helpers/booking-advanced', () => ({
  bookingAdvancedApi: {
    card: async () => ({ success: true, data: null }),
    group: async () => ({ success: true, data: null }),
  },
}))

vi.mock('@/lib/api/helpers/gap1', () => ({
  bookingCancellationApi: {
    charges: async () => ({
      success: true,
      data: { charges: [], quote: { eligible: false }, testMode: true },
    }),
  },
}))

vi.mock('@/lib/api/salon-charts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/salon-charts')>()
  return {
    ...actual,
    salonChartsApi: {
      ...actual.salonChartsApi,
      overview: mocks.salonOverview,
    },
  }
})

const SUMMARY_COUNTS = {
  total: 1,
  requested: 0,
  monthTotal: 1,
  monthConfirmed: 1,
  monthCancelled: 0,
  lastMonthTotal: 0,
  todayTotal: 1,
  weekTotal: 1,
  byMenu: [],
}

function makeBookingRow(friendId: string | null): BookingRequest {
  return {
    id: 'bk-501',
    friend_id: friendId,
    friend_name: '松本 彩香',
    booking_customer_id: 'cust-1',
    starts_at: '2026-12-24T11:00:00+09:00',
    ends_at: '2026-12-24T12:30:00+09:00',
    status: 'confirmed',
    customer_note: null,
    internal_note: null,
    price_at_booking: 14_500,
    menu_name: 'カット＋カラー',
    staff_name: '佐藤 美咲',
    staff_id: 'staff-sato',
    requested_at: '2026-12-20T10:00:00+09:00',
    decided_at: '2026-12-20T10:05:00+09:00',
    external_event_id: null,
    source: friendId ? 'liff' : 'phone',
  } as unknown as BookingRequest
}

function makeDetailModel(friendId: string | null): BookingDetailModel {
  const detail: BookingAdminDetail = {
    id: 'bk-501',
    menuId: 'menu-1',
    menuName: 'カット＋カラー',
    staffId: 'staff-sato',
    staffName: '佐藤 美咲',
    status: 'confirmed',
    price: 14_500,
    startsAt: '2026-12-24T11:00:00+09:00',
    endsAt: '2026-12-24T12:30:00+09:00',
    requestedAt: '2026-12-20T10:00:00+09:00',
    decidedAt: '2026-12-20T10:05:00+09:00',
    source: friendId ? 'liff' : 'phone',
    customerNote: null,
    internalNote: null,
    calendarSync: 'synced',
    customer: {
      displayName: '松本 彩香',
      isLineLinked: Boolean(friendId),
      friendId,
      bookingCustomerId: 'cust-1',
      phone: '090-1234-5678',
      petName: null,
      tags: [],
      mileageBalance: null,
    },
    previousHandover: null,
    notificationPolicy: { send_line_confirmation: true, day_before: true, hours_before: true },
    history: [],
    operations: [],
    reminders: [],
    auditLogs: [],
    auditLogTotal: 0,
    lockVersion: 1,
  } as unknown as BookingAdminDetail

  return {
    id: 'bk-501',
    selectedAccountId: 'acc-salon',
    canOperate: true,
    canRefundCharges: true,
    loading: false,
    acting: false,
    decideTarget: null,
    setDecideTarget: vi.fn(),
    closeDecideTarget: vi.fn(),
    error: '',
    setError: vi.fn(),
    loadError: '',
    bookingMissing: false,
    detail,
    editing: false,
    setEditing: vi.fn(),
    editMenus: [],
    editStaff: [],
    editMenusStatus: 'ready',
    editStaffStatus: 'ready',
    editMenuId: 'menu-1',
    setEditMenuId: vi.fn(),
    editStaffId: 'staff-sato',
    setEditStaffId: vi.fn(),
    editDate: '2026-12-24',
    setEditDate: vi.fn(),
    editSlot: '',
    setEditSlot: vi.fn(),
    editPrice: '14500',
    setEditPrice: vi.fn(),
    editInternalNote: '',
    setEditInternalNote: vi.fn(),
    editNotifyLine: false,
    setEditNotifyLine: vi.fn(),
    candidates: [],
    candidatesStatus: 'ready',
    savingEdit: false,
    startEditing: vi.fn(),
    cancelEditing: vi.fn(),
    saveEditing: vi.fn(async () => undefined),
    load: vi.fn(async () => undefined),
    runDecide: vi.fn(async () => undefined),
    retryingCalendar: false,
    handleRetryCalendar: vi.fn(async () => undefined),
    retryingOpId: null,
    handleRetryOperation: vi.fn(async () => undefined),
    historyExpanded: false,
    setHistoryExpanded: vi.fn(),
    loadingMoreAuditLogs: false,
    auditLogLoadMoreError: '',
    loadMoreAuditLogs: vi.fn(async () => undefined),
    previewStatus: 'idle',
    previewText: '',
    reloadPreview: vi.fn(),
    staffResolved: true,
    status: 'confirmed',
    editable: true,
    isLineLinked: Boolean(friendId),
    failedCalendarOps: [],
    failedNotificationOps: [],
    queuedCalendar: false,
    notificationOps: [],
    shownAuditLogs: [],
    auditRemaining: 0,
    auditTruncated: false,
    attentionItems: [],
    historyOpen: false,
    setHistoryOpen: vi.fn(),
    saving: false,
    retrying: null,
    auditLoading: false,
    auditError: '',
    loadMoreAudit: vi.fn(),
    decide: vi.fn(),
    startEdit: vi.fn(),
    saveEdit: vi.fn(),
    retryCalendar: vi.fn(),
    retryNotification: vi.fn(),
  } as unknown as BookingDetailModel
}

beforeEach(() => {
  vi.resetAllMocks()
  window.sessionStorage.clear()
  mocks.style.current = 'salon'
  mocks.accountId.current = 'acc-salon'
  mocks.staffMe.mockResolvedValue({ success: true, data: { role: 'owner', permissionKeys: [] } })
  mocks.getBooking.mockResolvedValue({ booking: { historyTotal: 4 } })
  mocks.requestsSummary.mockResolvedValue(SUMMARY_COUNTS)
  mocks.listMenus.mockResolvedValue({ menus: [] })
  mocks.listStaff.mockResolvedValue({ staff: [] })
})

afterEach(() => {
  cleanup()
})

describe('サロンのカルテ：予約詳細3か所からのカルテ入口と遷移先初期表示', () => {
  it('サロン店舗かつ LINE友だち紐づき予約では、小窓・台帳引き出し・予約詳細の3か所すべてに正しいURLの入口を出す', async () => {
    const expectedHref = '/friends/detail?id=friend-42&tab=charts&bookingId=bk-501'
    const linkedRow = makeBookingRow('friend-42')
    mocks.listRequests.mockResolvedValue({ requests: [linkedRow], total: 1 })

    // 1. 小窓（BookingDetailV8）
    const modal = render(
      <BookingDetailV8
        booking={linkedRow}
        usageStyle="salon"
        accountId="acc-salon"
        canOperate
        onClose={() => undefined}
        onCancel={() => undefined}
        detailHref="/booking/bookings/detail?id=bk-501"
      />,
    )
    const modalLink = screen.getByRole('link', { name: 'この予約のカルテを開く' })
    expect(modalLink.getAttribute('href')).toBe(expectedHref)
    modal.unmount()

    // 2. 台帳の引き出し（BookingLedgerPage -> 行選択で右側の DetailPanel を開く）
    const drawer = render(<BookingLedgerPage />)
    const rowCells = await screen.findAllByText(/松本 彩香/)
    fireEvent.click(rowCells.find((el) => el.closest('tr'))!.closest('tr')!)
    const drawerLink = await screen.findByRole('link', { name: 'この予約のカルテを開く' })
    expect(drawerLink.getAttribute('href')).toBe(expectedHref)
    const rescheduleLink = screen.getByRole('link', { name: '日時を変更する' })
    const completeBtn = screen.getByRole('button', { name: '来店にする' })
    const footerRow = rescheduleLink.closest('[data-button-row]')
    expect(footerRow).toBeTruthy()
    expect(completeBtn.closest('[data-button-row]')).toBe(footerRow)
    drawer.unmount()

    // 3. 予約詳細画面（BookingDetailScreen）
    const detail = render(<BookingDetailScreen model={makeDetailModel('friend-42')} usageStyle="salon" />)
    const detailLink = screen.getByRole('link', { name: 'この予約のカルテを開く' })
    expect(detailLink.getAttribute('href')).toBe(expectedHref)
    detail.unmount()
  })

  it('サロン店舗でも友だち未紐づけの電話予約では、3か所すべてで壊れたリンクを出さず理由文を出す', async () => {
    const phoneOnlyRow = makeBookingRow(null)
    mocks.listRequests.mockResolvedValue({ requests: [phoneOnlyRow], total: 1 })

    // 1. 小窓
    const modal = render(
      <BookingDetailV8
        booking={phoneOnlyRow}
        usageStyle="salon"
        accountId="acc-salon"
        canOperate
        onClose={() => undefined}
        onCancel={() => undefined}
        detailHref="/booking/bookings/detail?id=bk-501"
      />,
    )
    expect(screen.getByText('LINEの友だちと紐づくとカルテを開けます')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'この予約のカルテを開く' })).toBeNull()
    modal.unmount()

    // 2. 台帳の引き出し
    const drawer = render(<BookingLedgerPage />)
    const rowCells = await screen.findAllByText(/松本 彩香/)
    fireEvent.click(rowCells.find((el) => el.closest('tr'))!.closest('tr')!)
    expect(await screen.findByText('LINEの友だちと紐づくとカルテを開けます')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'この予約のカルテを開く' })).toBeNull()
    drawer.unmount()

    // 3. 予約詳細画面
    const detail = render(<BookingDetailScreen model={makeDetailModel(null)} usageStyle="salon" />)
    expect(screen.getByText('LINEの友だちと紐づくとカルテを開けます')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'この予約のカルテを開く' })).toBeNull()
    detail.unmount()
  })

  it.each(['standard', 'restaurant', 'hotel', 'consult', 'lesson', 'ec'] as const)(
    'サロン以外の業種（%s）では3か所ともカルテ入口を出さず他業種の表示を変えない',
    async (nonSalonStyle) => {
      mocks.style.current = nonSalonStyle
      const linkedRow = makeBookingRow('friend-42')
      mocks.listRequests.mockResolvedValue({ requests: [linkedRow], total: 1 })

      const modal = render(
        <BookingDetailV8
          booking={linkedRow}
          usageStyle={nonSalonStyle}
          accountId="acc-salon"
          canOperate
          onClose={() => undefined}
          onCancel={() => undefined}
          detailHref="/booking/bookings/detail?id=bk-501"
        />,
      )
      expect(screen.queryByText('この予約のカルテを開く')).toBeNull()
      expect(screen.queryByText('LINEの友だちと紐づくとカルテを開けます')).toBeNull()
      modal.unmount()

      const drawer = render(<BookingLedgerPage />)
      const rowCells = await screen.findAllByText(/松本 彩香/)
      fireEvent.click(rowCells.find((el) => el.closest('tr'))!.closest('tr')!)
      expect(screen.queryByText('この予約のカルテを開く')).toBeNull()
      drawer.unmount()

      const detail = render(
        <BookingDetailScreen model={makeDetailModel('friend-42')} usageStyle={nonSalonStyle} />,
      )
      expect(screen.queryByText('この予約のカルテを開く')).toBeNull()
      detail.unmount()
    },
  )

  it('?bookingId= 付きで開いたとき、未作成なら予約の日時・担当・メニューが入った新規作成欄を開き、閲覧のみなら未作成案内を出す', async () => {
    const draftOverview: SalonChartOverview = {
      friendId: 'friend-42',
      lineAccountId: 'acc-salon',
      accountName: '表参道サロン',
      hasAnyContent: false,
      note: null,
      previousNotes: [],
      items: [],
      selectedChart: null,
      requestedBooking: {
        id: 'bk-501',
        lineAccountId: 'acc-salon',
        startsAt: '2026-12-24T11:00:00+09:00',
        endsAt: '2026-12-24T12:30:00+09:00',
        visitDate: '2026-12-24',
        visitTimeLabel: '11:00〜12:30',
        staffId: 'staff-sato',
        staffName: '佐藤 美咲',
        menuName: 'カット＋透明感カラー',
        status: 'confirmed',
        isFromPreviousStore: false,
        canCreateChart: true,
      },
      restricted: false,
      selection: {
        status: 'booking_draft',
        chartId: null,
        bookingId: 'bk-501',
        message: null,
      },
      staffOptions: [{ id: 'staff-sato', displayName: '佐藤 美咲', isSelf: true }],
      permissions: {
        readOnly: false,
        canCreate: true,
        canEditNote: true,
        canBypassAssignedRestriction: true,
        canManageRestrictedStaffAssignment: true,
        canArchive: true,
        myStaffIds: ['staff-sato'],
      },
      paging: { limit: 20, hasMore: false, nextCursor: null },
    }

    mocks.salonOverview.mockResolvedValueOnce({ success: true, data: draftOverview })
    const editable = render(
      <SalonChartTab
        friendId="friend-42"
        accountId="acc-salon"
        initialChartId={null}
        initialBookingId="bk-501"
      />,
    )

    expect(await screen.findByText('2026年12月24日（木）のカルテ')).toBeTruthy()
    expect(screen.getByDisplayValue('カット＋透明感カラー')).toBeTruthy()
    expect(screen.getByRole('link', { name: '予約 #501' }).getAttribute('href')).toBe(
      '/booking/bookings/detail?id=bk-501',
    )
    editable.unmount()

    // 閲覧のみユーザーが未作成予約を開いたときは「この予約のカルテはまだ作成されていません」を出す
    mocks.salonOverview.mockResolvedValueOnce({
      success: true,
      data: {
        ...draftOverview,
        requestedBooking: {
          ...draftOverview.requestedBooking!,
          canCreateChart: false,
        },
        permissions: {
          ...draftOverview.permissions,
          readOnly: true,
          canCreate: false,
          canEditNote: false,
          canArchive: false,
        },
      },
    })
    render(
      <SalonChartTab
        friendId="friend-42"
        accountId="acc-salon"
        initialChartId={null}
        initialBookingId="bk-501"
      />,
    )
    expect(await screen.findByText('この予約のカルテはまだ作成されていません')).toBeTruthy()
  })
})
