// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  accountId: 'account-a' as string | null,
  listMenus: vi.fn(),
  listMenuStaff: vi.fn(),
  listRequests: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams('tab=menus'),
  usePathname: () => '/booking/menus',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, selectedAccount: { id: fx.accountId, liffId: 'test-liff' }, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/v8/booking-menus/lib/edit-permission', () => ({ useBookingEdit: () => true }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: { ...actual.api, staff: { ...actual.api.staff, list: vi.fn().mockResolvedValue({ data: [] }) } },
    bookingApi: {
      ...actual.bookingApi,
      listMenus: fx.listMenus,
      listMenuStaff: fx.listMenuStaff,
      listRequests: fx.listRequests,
      getSettings: vi.fn().mockResolvedValue({ success: true, data: { exceptions: [], businessHours: [], menuCount: 1 } }),
      listStaff: vi.fn().mockResolvedValue({ staff: [] }),
      listResources: vi.fn().mockResolvedValue({ success: true, data: { resources: [] } }),
      getAvailability: vi.fn().mockResolvedValue({ by_staff: [], closed_dates: [] }),
    },
  }
})

import BookingMenusPage from './page'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.accountId = 'account-a'
  fx.listMenus.mockReset()
  fx.listMenuStaff.mockReset()
  fx.listRequests.mockReset()
})

afterEach(cleanup)

describe('予約メニュー一覧の安全状態・集計利用・古い応答破棄', () => {
  it('読込失敗時にAPIの生エラー文を出さず再試行できる', async () => {
    fx.listMenus.mockRejectedValueOnce(new Error('RAW_DB_CONN_ERROR'))
    const { container } = render(React.createElement(BookingMenusPage))
    await screen.findByRole('button', { name: /もう一度読み込む|再試行/ })
    expect(container.textContent).not.toContain('RAW_DB_CONN_ERROR')
    expect(container.textContent).not.toContain('旧デザインでは')
  })

  it('担当と30日件数はメニュー一覧の集計から描画し、個別staff取得や予約明細取得を呼ばない', async () => {
    fx.listMenus.mockResolvedValue({
      menus: [{
        id: 'm-1', name: 'トリミングコース', duration_minutes: 60, base_price: 6000, price_mode: 'fixed',
        is_active: 1, version: 1,
        assigned_staff: [{ id: 'st-1', name: '担当花子', display_name: '担当花子' }],
        booking_count_30_days: 17,
      }],
    })
    const { container } = render(React.createElement(BookingMenusPage))
    await screen.findAllByText('トリミングコース')
    expect(container.textContent).toContain('担当花子')
    expect(container.textContent).toContain('17')
    expect(fx.listMenuStaff).not.toHaveBeenCalled()
    expect(fx.listRequests).not.toHaveBeenCalled()
  })

  it('アカウント切替後に届いた前のアカウントの一覧で画面を上書きしない', async () => {
    let resolveOld!: (v: unknown) => void
    fx.listMenus
      .mockReturnValueOnce(new Promise((r) => { resolveOld = r }))
      .mockResolvedValueOnce({
        menus: [{ id: 'm-b', name: 'B店のメニュー', duration_minutes: 30, base_price: 3000, price_mode: 'fixed', is_active: 1, version: 1, assigned_staff: [], booking_count_30_days: 2 }],
      })

    const view = render(React.createElement(BookingMenusPage))
    fx.accountId = 'account-b'
    view.rerender(React.createElement(BookingMenusPage))

    await screen.findAllByText('B店のメニュー')
    await act(async () => {
      resolveOld({
        menus: [{ id: 'm-a', name: 'A店の古いメニュー', duration_minutes: 30, base_price: 3000, price_mode: 'fixed', is_active: 1, version: 1, assigned_staff: [], booking_count_30_days: 9 }],
      })
    })
    expect(screen.getAllByText('B店のメニュー').length).toBeGreaterThan(0)
    expect(screen.queryByText('A店の古いメニュー')).toBeNull()
  })
})
