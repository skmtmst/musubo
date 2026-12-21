// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() },
  params: new URLSearchParams('id=ev-1'),
  account: { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false },
}))

vi.mock('@/components/layout/header', () => ({
  default: () => React.createElement('div', { 'data-testid': 'legacy-header' }, 'LEGACY_HEADER'),
}))
vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => fx.router,
  useSearchParams: () => fx.params,
  usePathname: () => '/booking/staff',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => fx.account,
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({
  useFeatureAccess: () => true,
  usePermissionAccess: () => true,
}))
vi.mock('@/v8/booking-menus/lib/edit-permission', () => ({ useBookingEdit: () => true }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: vi.fn().mockResolvedValue({ success: true, data: { role: 'owner' } }) },
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      events: {
        ...actual.api.events,
        get: vi.fn().mockResolvedValue({
          success: true,
          data: {
            id: 'ev-1', title: '春の相談会', description: '', status: 'published', capacity: 10,
            startAt: '2026-12-10T10:00:00Z', endAt: '2026-12-10T11:00:00Z', lineAccountId: 'acc-1',
            reservationCount: 2, version: 1,
          },
        }),
      },
    },
    bookingApi: {
      ...actual.bookingApi,
      listStaff: vi.fn().mockResolvedValue({ staff: [{ id: 'st-1', name: '田中', display_name: '田中', role: 'トリマー', is_active: 1, is_designation_optional: 0, sort_order: 1 }] }),
      listMenus: vi.fn().mockResolvedValue({ menus: [{ id: 'm-1', name: 'カット', duration_minutes: 60, base_price: 5000, is_active: 1, assigned_staff: [] }] }),
      listStaffMenusBulk: vi.fn().mockResolvedValue({ staff_menus: { 'st-1': ['m-1'] } }),
      listRequests: vi.fn().mockResolvedValue({ requests: [], total: 0 }),
      getSettings: vi.fn().mockResolvedValue({ success: true, data: { exceptions: [], businessHours: [], timeZone: 'Asia/Tokyo' } }),
      listResources: vi.fn().mockResolvedValue({ success: true, data: { resources: [] } }),
    },
  }
})

import BookingStaffPage from './staff/page'
import BookingBookingsPage from './bookings/page'
import BookingMenusStaffPage from './menus/staff/page'
import EventsEditPage from '../events/edit/page'

beforeEach(() => {
  verifiedStaffRole('owner')
})

afterEach(cleanup)

describe('旧Headerを本文上部へ置かず、各画面の主要操作を維持する', () => {
  it('予約スタッフ画面は旧Headerを描かず「＋ スタッフを作る」を出す', async () => {
    render(React.createElement(BookingStaffPage))
    expect(await screen.findByRole('button', { name: /スタッフを作る/ })).toBeTruthy()
    expect(screen.queryByTestId('legacy-header')).toBeNull()
  })

  it('予約一覧画面は旧Headerを描かず主要見出しと操作枠を出す', async () => {
    render(React.createElement(BookingBookingsPage))
    expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy()
    expect(screen.queryByTestId('legacy-header')).toBeNull()
  })

  it('メニュー担当画面は旧Headerを描かず主要見出しを出す', async () => {
    render(React.createElement(BookingMenusStaffPage))
    expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy()
    expect(screen.queryByTestId('legacy-header')).toBeNull()
  })

  it('イベント編集画面は旧Headerを描かず操作リンクを出す', async () => {
    render(React.createElement(EventsEditPage))
    expect(await screen.findByRole('link', { name: /変更の影響を確認/ })).toBeTruthy()
    expect(screen.queryByTestId('legacy-header')).toBeNull()
  })
})
