// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  getEvent: vi.fn(),
  listOccurrenceSelector: vi.fn(),
  getOccurrenceApplicants: vi.fn(),
  adminCancelBooking: vi.fn(),
  decideBooking: vi.fn(),
  listBookings: vi.fn(),
  getBookingSummary: vi.fn(),
  absence: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams('id=event-1'),
  usePathname: () => '/events/bookings',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: 'A店', role: 'owner' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/api/helpers/gap2', () => ({ bookingMakeupApi: { absenceByStore: fx.absence } }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    eventsApi: {
      ...actual.eventsApi,
      getEvent: fx.getEvent,
      listOccurrenceSelector: fx.listOccurrenceSelector,
      getOccurrenceApplicants: fx.getOccurrenceApplicants,
      adminCancelBooking: fx.adminCancelBooking,
      decideBooking: fx.decideBooking,
      listBookings: fx.listBookings,
      getBookingSummary: fx.getBookingSummary,
    },
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: vi.fn().mockResolvedValue({ success: true, data: { id: 'me', role: 'owner', isActive: true } }) },
    },
  }
})

import EventBookingsV8 from '@/v8/events/bookings'
import BookingRecords from '@/v8/events/booking-records'

beforeEach(() => {
  Object.values(fx).forEach((m) => m.mockReset())
  fx.getEvent.mockResolvedValue({ id: 'event-1', name: '相談会', waitlist_enabled: 1 })
  fx.listOccurrenceSelector.mockResolvedValue({
    items: [{ id: 'slot-1', starts_at: '2099-06-01T01:00:00.000Z', ends_at: '2099-06-01T02:00:00.000Z', is_active: 1 }],
  })
  fx.getOccurrenceApplicants.mockResolvedValue({
    occurrence: { id: 'slot-1', eventId: 'event-1', startsAt: '2099-06-01T01:00:00.000Z', endsAt: '2099-06-01T02:00:00.000Z', capacity: 5, activeSeats: 2, version: 1 },
    summary: { bookingCount: 2, waitingCount: 0, activeSeats: 2 },
    snapshotId: 'snap-1',
    snapshotExpiresAt: '2099-06-01T00:15:00.000Z',
    applicants: [
      { source: 'booking', id: 'b-req', friendId: 'fr-secret-1234', displayName: null, pictureUrl: null, status: 'requested', partySize: 1, appliedAt: '2099-05-01T01:00:00.000Z', answers: null, firstParticipation: { isFirst: null, attendedCount: null, checkedAt: null }, offeredAt: null, offerExpiresAt: null },
      { source: 'booking', id: 'b-conf', friendId: 'fr-2', displayName: '申込 太郎', pictureUrl: null, status: 'confirmed', partySize: 1, appliedAt: '2099-05-01T01:00:00.000Z', answers: null, firstParticipation: { isFirst: null, attendedCount: null, checkedAt: null }, offeredAt: null, offerExpiresAt: null },
    ],
  })
  fx.getBookingSummary.mockResolvedValue({ requested: 1, confirmed: 1, cancelled: 0, totalCapacity: 5 })
  fx.listBookings.mockResolvedValue({
    total: 1,
    items: [
      { id: 'b-rec', friend_id: 'fr-secret-9999', friend_display_name: null, line_account_id: 'acc-secret-1234', line_account_name: null, status: 'confirmed', slot_starts_at: '2099-06-01T01:00:00.000Z', reminders: [] },
    ],
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('イベント申込者の安全なキャンセル・拒否と未取得表示', () => {
  it('運営キャンセルと拒否はブラウザ標準ダイアログを使わず共通確認窓で通知範囲を示し、失敗時も窓を閉じず案内を出す', async () => {
    const confirmSpy = vi.fn().mockReturnValue(true)
    const promptSpy = vi.fn().mockReturnValue('NG')
    vi.stubGlobal('confirm', confirmSpy)
    vi.stubGlobal('prompt', promptSpy)
    fx.decideBooking.mockRejectedValueOnce(new Error('D1_ERROR internal'))
    fx.adminCancelBooking.mockRejectedValueOnce(new Error('D1_ERROR internal'))

    const { container } = render(React.createElement(EventBookingsV8))
    // 名前未取得の行には内部IDの断片でなく「友だちは未取得」を出す
    expect(await screen.findByText('友だちは未取得')).toBeTruthy()
    expect(container.textContent).not.toContain('fr-secre')

    // 拒否の確認窓：window.promptを使わず、理由の扱いと失敗時残留を確認
    const reqMenu = container.querySelector<HTMLButtonElement>('[data-booking-id="b-req"][data-booking-action="menu"]')!
    fireEvent.click(reqMenu)
    fireEvent.click(await screen.findByRole('menuitem', { name: '断る' }))
    const rejectDialog = await screen.findByRole('alertdialog')
    expect(rejectDialog.textContent).toContain('理由は内部にだけ残り')
    expect(rejectDialog.textContent).toContain('友だちには決まったお知らせの文が届き')
    const reasonInput = within(rejectDialog).queryByRole('textbox')
    if (reasonInput) fireEvent.change(reasonInput, { target: { value: '  満席のため  ' } })
    fireEvent.click(within(rejectDialog).getByRole('button', { name: /断る/ }))
    await waitFor(() => expect(fx.decideBooking).toHaveBeenCalledTimes(1))
    expect(await within(rejectDialog).findByText(/予約を拒否できませんでした/)).toBeTruthy()
    expect(rejectDialog.textContent).not.toContain('D1_ERROR')
    fireEvent.click(within(rejectDialog).getByRole('button', { name: 'キャンセル' }))

    // 運営キャンセルの確認窓：window.confirmを使わず、LINE通知の不可逆説明と失敗時残留を確認
    const confMenu = container.querySelector<HTMLButtonElement>('[data-booking-id="b-conf"][data-booking-action="menu"]')!
    fireEvent.click(confMenu)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'キャンセルにする' }))
    const cancelDialog = await screen.findByRole('alertdialog')
    expect(cancelDialog.textContent).toContain('友だちへLINEでお知らせが届き')
    expect(cancelDialog.textContent).toContain('送ったお知らせは取り消せません')
    fireEvent.click(within(cancelDialog).getByRole('button', { name: 'キャンセルする' }))
    await waitFor(() => expect(fx.adminCancelBooking).toHaveBeenCalledTimes(1))
    expect(await within(cancelDialog).findByText(/予約をキャンセルできませんでした/)).toBeTruthy()

    expect(confirmSpy).not.toHaveBeenCalled()
    expect(promptSpy).not.toHaveBeenCalled()
  })

  it('申込記録はアカウント未取得に内部IDを出さず、タブ切替で申込一覧だけを取り直す', async () => {
    const { container } = render(React.createElement(BookingRecords, { accountId: 'acc-1', eventId: 'event-1', occurrenceId: 'slot-1' }))
    fireEvent.click(screen.getByText('申込記録・回答・通知予定'))
    expect(await screen.findByText('アカウントは未取得')).toBeTruthy()
    expect(container.textContent).not.toContain('acc-secr')

    const summaryCallsBefore = fx.getBookingSummary.mock.calls.length
    const listCallsBefore = fx.listBookings.mock.calls.length
    const statusTab = screen.queryByRole('tab', { name: /キャンセル/ }) ?? screen.queryByRole('button', { name: /キャンセル/ })
    if (statusTab) {
      fireEvent.click(statusTab)
      await waitFor(() => expect(fx.listBookings.mock.calls.length).toBeGreaterThan(listCallsBefore))
    }
    expect(fx.getBookingSummary.mock.calls.length).toBe(summaryCallsBefore)
  })
})
