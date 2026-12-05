// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error 画面確認用の見本データは素のJSで型定義を持たない。
import { BOOKING_AVAILABILITY_RULES, BOOKING_BREAKS, BOOKING_BREAK_DATES, BOOKING_GOOGLE_CALENDAR, BOOKING_STAFF_SHIFTS } from '../../../../../../../scripts/visual-qa/fixtures.mjs'

const fx = vi.hoisted(() => ({
  query: 'staff_id=bs-1',
  replace: vi.fn(),
  listStaff: vi.fn(),
  getRules: vi.fn(),
  putRules: vi.fn(),
  getBreaks: vi.fn(),
  getBreakDates: vi.fn(),
  getShifts: vi.fn(),
  getCalendar: vi.fn(),
}))

const stableRouter = { replace: (...args: unknown[]) => fx.replace(...args), push: vi.fn() }
vi.mock('next/navigation', () => ({
  useRouter: () => stableRouter,
  useSearchParams: () => new URLSearchParams(fx.query),
  usePathname: () => '/booking/staff/shifts',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: null }),
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: { ...actual.api, staff: { ...actual.api.staff, me: vi.fn().mockResolvedValue({ success: true, data: { id: 'me', name: 'me', role: 'owner', email: null } }) } },
    bookingApi: {
      ...actual.bookingApi,
      listMyStaff: vi.fn().mockResolvedValue({ staff: [] }),
      listStaff: fx.listStaff,
      getSettings: vi.fn().mockResolvedValue({ success: true, data: { timeZone: 'Asia/Tokyo', exceptions: [], businessHoursConfigured: false, businessHours: [] } }),
      listMenus: vi.fn().mockResolvedValue({ menus: [{ id: 'm-1', name: 'カット', duration_minutes: 60, base_price: 5000, is_active: 1 }] }),
      listExceptions: vi.fn().mockResolvedValue({ success: true, data: { items: [] } }),
      getAvailabilityRules: fx.getRules,
      putAvailabilityRules: fx.putRules,
      getBreaks: fx.getBreaks,
      getBreakDates: fx.getBreakDates,
      getShifts: fx.getShifts,
      getGoogleCalendar: fx.getCalendar,
      getAvailability: vi.fn().mockResolvedValue({ by_staff: [], closed_dates: [] }),
    },
  }
})

import { ApiError } from '@/lib/api'
import StaffShiftsPage from './page'

beforeEach(() => {
  fx.query = 'staff_id=bs-1'
  fx.replace.mockReset()
  fx.listStaff.mockReset().mockResolvedValue({
    staff: [{ id: 'bs-1', name: '佐々木', display_name: '佐々木', role: 'トリマー', is_active: 1, is_designation_optional: 0, sort_order: 1 }],
  })
  fx.getRules.mockReset().mockResolvedValue({ rules: [{ weekday: 1, start_time: '10:00', end_time: '19:00' }], version: 1 })
  fx.putRules.mockReset().mockResolvedValue({ ok: true })
  fx.getBreaks.mockReset().mockResolvedValue({ breaks: [], version: 'v1' })
  fx.getBreakDates.mockReset().mockResolvedValue({ breaks: [], version: 'd1' })
  fx.getShifts.mockReset().mockResolvedValue({ shifts: [] })
  fx.getCalendar.mockReset().mockResolvedValue({ connection: null, service_account: { configured: true } })
})

afterEach(cleanup)

describe('担当者別 勤務・シフト・休憩・外の予定の実動作', () => {
  it('staff_id指定時は通常勤務・休憩・日付休憩・日別シフト・Googleカレンダーを読み、共通部品で各節を描く', async () => {
    const { container } = render(React.createElement(StaffShiftsPage))
    await screen.findByRole('heading', { name: /いつもの勤務時間/ })

    expect(fx.listStaff).toHaveBeenCalledWith('account-a')
    expect(fx.getRules).toHaveBeenCalledWith('account-a', 'bs-1')
    expect(fx.getBreaks).toHaveBeenCalledWith('account-a', 'bs-1')
    expect(fx.getBreakDates).toHaveBeenCalledWith('account-a', 'bs-1')
    expect(fx.getShifts).toHaveBeenCalledWith('account-a', 'bs-1')
    expect(fx.getCalendar).toHaveBeenCalledWith('account-a', 'bs-1')

    for (const text of ['いつもの勤務時間', '休憩', 'この日だけ', '何週分かのシフト', 'Google カレンダー', '休憩の時間は予約枠から除きます']) {
      expect(container.textContent).toContain(text)
    }
    expect(container.textContent).not.toContain('準備中')
    expect(container.textContent).not.toContain('まだ予約枠には反映されません')
    expect(container.querySelector('input[type="date"]')).toBeNull()
    expect(container.querySelector('input[type="time"]')).toBeNull()
  })

  it('管理者がstaff_id未指定で開くと店舗の受付枠へ誘導する', async () => {
    fx.query = ''
    render(React.createElement(StaffShiftsPage))
    await waitFor(() => {
      expect(fx.replace).toHaveBeenCalledWith('/booking/menus?tab=hours')
    })
  })

  it('404では担当者が見つかりませんでしたと案内し、読込失敗では再読み込みボタンを出す', async () => {
    fx.getRules.mockRejectedValueOnce(new ApiError(404, 'not found'))
    const nf = render(React.createElement(StaffShiftsPage))
    await screen.findByText(/担当者が見つかりませんでした/)
    nf.unmount()

    fx.getRules.mockRejectedValueOnce(new ApiError(500, 'boom'))
    const err = render(React.createElement(StaffShiftsPage))
    expect(await screen.findByRole('button', { name: /勤務とシフトを再読み込み/ })).toBeTruthy()
    expect(err.container.textContent).not.toContain('boom')
    err.unmount()
  })

  it('撮影用の固定データ一式が本番と同じ器でそろう', () => {
    expect(BOOKING_AVAILABILITY_RULES).toBeTruthy()
    expect(BOOKING_BREAKS).toBeTruthy()
    expect(BOOKING_BREAK_DATES).toBeTruthy()
    expect(BOOKING_STAFF_SHIFTS).toBeTruthy()
    expect(BOOKING_GOOGLE_CALENDAR).toBeTruthy()
  })
})
