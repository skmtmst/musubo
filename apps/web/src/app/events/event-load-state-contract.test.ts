// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1',
  searchParams: 'id=ev-1',
  fetchApi: vi.fn(),
  getEvent: vi.fn(),
  listSlots: vi.fn(),
  listOccurrenceSelector: vi.fn(),
  getOccurrenceApplicants: vi.fn(),
  getBookingSummary: vi.fn(),
  listBookings: vi.fn(),
  decideBooking: vi.fn(),
  absence: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(fx.searchParams),
  usePathname: () => '/events',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: fx.accountId,
    accounts: [
      { id: 'acc-1', name: 'A店', role: 'owner' },
      { id: 'acc-2', name: 'B店', role: 'owner' },
    ],
    loading: false,
  }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api/helpers/gap2', () => ({ bookingMakeupApi: { absenceByStore: fx.absence } }))
vi.mock('@/v8/events/edit-form', () => ({ default: () => React.createElement('div', null, 'event-form-stub') }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: fx.fetchApi,
    eventsApi: {
      ...actual.eventsApi,
      getEvent: fx.getEvent,
      listSlots: fx.listSlots,
      listOccurrenceSelector: fx.listOccurrenceSelector,
      getOccurrenceApplicants: fx.getOccurrenceApplicants,
      getBookingSummary: fx.getBookingSummary,
      listBookings: fx.listBookings,
      decideBooking: fx.decideBooking,
    },
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
      staff: { ...actual.api.staff, me: async () => ({ success: true, data: { id: 'me', role: 'owner', isActive: true } }) },
    },
  }
})

import EventsListV8 from '@/v8/events/list'
import EventBookingsV8 from '@/v8/events/bookings'
import BookingRecords from '@/v8/events/booking-records'
import EventEditV8 from '@/v8/events/edit'

beforeEach(() => {
  fx.accountId = 'acc-1'
  fx.searchParams = 'id=ev-1'
  fx.fetchApi.mockReset().mockImplementation(async (url: string) => {
    if (url.includes('filter=pending')) return { items: [], total: 0 }
    return { items: [], total: 0, kpi: { published_count: 0, upcoming_bookings: 0, pending_approval: 0, low_fill_count: 0, nearest_low_starts_at: null } }
  })
  fx.getEvent.mockReset().mockResolvedValue({ id: 'ev-1', name: '春の相談会', lifecycle_status: 'published', waitlist_enabled: 1 })
  fx.listSlots.mockReset().mockResolvedValue({ items: [] })
  fx.listOccurrenceSelector.mockReset().mockResolvedValue({
    items: [{ id: 'slot-1', starts_at: '2099-06-01T01:00:00.000Z', ends_at: '2099-06-01T02:00:00.000Z', is_active: 1 }],
  })
  fx.getOccurrenceApplicants.mockReset().mockResolvedValue({
    occurrence: { id: 'slot-1', eventId: 'ev-1', startsAt: '2099-06-01T01:00:00.000Z', endsAt: '2099-06-01T02:00:00.000Z', capacity: 10, activeSeats: 3, version: 1 },
    summary: { bookingCount: 3, waitingCount: 0, activeSeats: 3 },
    snapshotId: 'snap-1',
    snapshotExpiresAt: '2099-06-01T00:15:00.000Z',
    applicants: [
      { source: 'booking', id: 'b-1', friendId: 'f-1', displayName: '確認 太郎', pictureUrl: null, status: 'requested', partySize: 1, appliedAt: '2099-05-01T01:00:00.000Z', answers: null, firstParticipation: { isFirst: null, attendedCount: null, checkedAt: null }, offeredAt: null, offerExpiresAt: null },
    ],
  })
  fx.getBookingSummary.mockReset().mockResolvedValue({ requested: 1, confirmed: 2, cancelled: 0, activeSeats: 3, totalCapacity: 10 })
  fx.listBookings.mockReset().mockResolvedValue({
    total: 25,
    items: [
      { id: 'b-rec-1', friend_id: 'f-1', friend_display_name: '予約 太郎', status: 'confirmed', slot_starts_at: '2099-06-01T01:00:00.000Z', reminders: [] },
    ],
  })
  fx.decideBooking.mockReset()
})

afterEach(cleanup)

describe('イベント一覧・申込者・編集画面の読み込み状態と競合防止', () => {
  it('イベント一覧は失敗時に0件扱いせず消えていないことを案内し、切替前の遅い応答を捨て、検索語をq/filter/sortで送る', async () => {
    fx.fetchApi.mockRejectedValueOnce(new Error('network down'))
    const { container } = render(React.createElement(EventsListV8))
    expect(await screen.findByText(/消えていません/)).toBeTruthy()
    expect(container.textContent).not.toContain('200件まで表示しています')
    cleanup()

    // アカウント切替前の遅い応答は採用しない
    let resolveOld!: (v: unknown) => void
    fx.fetchApi.mockImplementation((url: string) => {
      if (url.includes('filter=pending')) return Promise.resolve({ items: [], total: 0 })
      if (url.includes('acc-1')) return new Promise((resolve) => { resolveOld = resolve })
      return Promise.resolve({
        items: [{ id: 'ev-b', name: 'B店イベント', is_published: 1, slot_count: 1, active_seats: 0, total_capacity: 10, pending_count: 0, waitlist_count: 0, next_starts_at: null }],
        total: 1,
        kpi: { published_count: 1, upcoming_bookings: 0, pending_approval: 0, low_fill_count: 0, nearest_low_starts_at: null },
      })
    })
    const view = render(React.createElement(EventsListV8))
    await waitFor(() => expect(fx.fetchApi.mock.calls.some(([u]) => String(u).includes('acc-1'))).toBe(true))

    fx.accountId = 'acc-2'
    view.rerender(React.createElement(EventsListV8))
    expect(await screen.findByText('B店イベント')).toBeTruthy()

    await act(async () => {
      resolveOld({
        items: [{ id: 'ev-a', name: 'A店古いイベント', is_published: 1, slot_count: 1, active_seats: 0, total_capacity: 10, pending_count: 0, waitlist_count: 0, next_starts_at: null }],
        total: 1,
      })
      await Promise.resolve()
    })
    expect(screen.queryByText('A店古いイベント')).toBeNull()

    // 検索語は切り詰めてq・filter・sort付きで送る
    const searchInput = screen.getByRole('searchbox')
    fireEvent.change(searchInput, { target: { value: 'あ'.repeat(150) } })
    await waitFor(() => {
      const urls = fx.fetchApi.mock.calls.map(([u]) => String(u))
      expect(urls.some((u) => u.includes('q=') && u.includes('filter=') && u.includes('sort='))).toBe(true)
    })
  })

  it('申込者一覧は取得失敗時に未取得の帯を0件にせず消えていない旨を出し、切替で前イベントを残さず、確定失敗時も一覧を残して案内する', async () => {
    fx.getOccurrenceApplicants.mockRejectedValueOnce(new Error('load failed'))
    const { container } = render(React.createElement(EventBookingsV8))
    expect(await screen.findByText(/申込者は消えていません/)).toBeTruthy()
    const kpiBand = container.querySelector('[data-shared-part="kpi-band"]')
    expect(kpiBand?.textContent).toContain('—')
    cleanup()

    // 確定操作の失敗は生エラーを出さず画面文言を出し一覧を残す
    fx.decideBooking.mockRejectedValueOnce(new Error('D1_ERROR internal leak'))
    const view = render(React.createElement(EventBookingsV8))
    expect(await screen.findByText(/春の相談会/)).toBeTruthy()
    expect(await screen.findByText('確認 太郎')).toBeTruthy()

    const approveBtn = screen.getByRole('button', { name: '承認する' })
    fireEvent.click(approveBtn)
    expect(await screen.findByText(/予約を確定できませんでした/)).toBeTruthy()
    expect(view.container.textContent).not.toContain('D1_ERROR')
    expect(screen.getByText('確認 太郎')).toBeTruthy()

    // イベント切替時は前のイベント名をすぐ消す
    let resolveEvent2!: (v: unknown) => void
    fx.getEvent.mockReturnValueOnce(new Promise((resolve) => { resolveEvent2 = resolve }))
    fx.searchParams = 'id=ev-2'
    view.rerender(React.createElement(EventBookingsV8))
    await waitFor(() => expect(screen.queryByText(/春の相談会/)).toBeNull())
    await act(async () => {
      resolveEvent2({ id: 'ev-2', name: '秋の相談会', lifecycle_status: 'published', waitlist_enabled: 1 })
      await Promise.resolve()
    })
    expect(await screen.findByText(/秋の相談会/)).toBeTruthy()
  })

  it('申込記録はgetBookingSummaryとページ送りで残席と件数を表示する', async () => {
    render(React.createElement(BookingRecords, { accountId: 'acc-1', eventId: 'ev-1', occurrenceId: 'slot-1' }))
    fireEvent.click(screen.getByText('申込記録・回答・通知予定'))
    await waitFor(() => {
      expect(fx.getBookingSummary).toHaveBeenCalledWith('acc-1', 'ev-1')
      expect(fx.listBookings).toHaveBeenCalledWith('acc-1', 'ev-1', expect.objectContaining({ page: 1, limit: 20 }))
    })
    expect(await screen.findByText(/定員 10・残り7/)).toBeTruthy()
    expect(screen.getByRole('navigation')).toBeTruthy()
  })

  it('編集画面は集計の取得失敗を0件にせず帯と読み直しを出し、listBookingsではなくgetBookingSummaryを使う', async () => {
    fx.getBookingSummary.mockRejectedValueOnce(new Error('summary failed'))
    render(React.createElement(EventEditV8))
    expect(await screen.findByText(/一部を読み込めませんでした。読み込めなかった数は「—」で表示しています。/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '読み直す' })).toBeTruthy()
    expect(fx.getBookingSummary).toHaveBeenCalledWith('acc-1', 'ev-1')
    expect(fx.listBookings).not.toHaveBeenCalled()
  })
})
