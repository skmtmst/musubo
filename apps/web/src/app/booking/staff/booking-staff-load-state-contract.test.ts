// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  tab: 'holidays',
  listStaff: vi.fn(),
  getSettings: vi.fn(),
  createException: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(`tab=${fx.tab}`),
  usePathname: () => '/booking/staff',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', liffId: 'liff-1' }, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({
  usePermissionAccess: () => true,
  useFeatureAccess: () => true,
}))
vi.mock('@/v8/booking-menus/lib/edit-permission', () => ({ useBookingEdit: () => true }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: { ...actual.api, staff: { ...actual.api.staff, list: vi.fn().mockResolvedValue({ data: [] }) } },
    bookingApi: {
      ...actual.bookingApi,
      listStaff: fx.listStaff,
      getSettings: fx.getSettings,
      createException: fx.createException,
      listMenus: vi.fn().mockResolvedValue({ menus: [] }),
      listResources: vi.fn().mockResolvedValue({ success: true, data: { resources: [] } }),
      getAvailability: vi.fn().mockResolvedValue({ by_staff: [], closed_dates: [] }),
      listRequests: vi.fn().mockResolvedValue({ requests: [], total: 0 }),
    },
  }
})

import BookingStaffPage from './page'
import BookingSettingsV8 from '@/v8/booking-menus/settings'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.tab = 'holidays'
  fx.listStaff.mockReset().mockResolvedValue({ staff: [] })
  fx.getSettings.mockReset().mockResolvedValue({
    success: true,
    data: { version: 1, exceptions: [], businessHours: [], businessHoursConfigured: false, menuCount: 0 },
  })
  fx.createException.mockReset()
})

afterEach(cleanup)

describe('予約スタッフ・受付時間の一覧状態と休業日保存失敗', () => {
  it('予約スタッフは失敗時にエラー状態を描画し再読込で一覧へ復帰する', async () => {
    fx.listStaff
      .mockRejectedValueOnce(new Error('INTERNAL_STAFF_ERR'))
      .mockResolvedValueOnce({ staff: [{ id: 'st-1', name: '佐藤', display_name: '佐藤', role: '担当', is_active: 1, is_designation_optional: 0, sort_order: 1 }] })
    const { container } = render(React.createElement(BookingStaffPage))
    const retry = await screen.findByRole('button', { name: /予約スタッフを再読み込み/ })
    expect(container.textContent).not.toContain('INTERNAL_STAFF_ERR')
    fireEvent.click(retry)
    await screen.findByText('佐藤')
  })

  it('受付設定の読込失敗でエラー状態を描画し、休業日の保存失敗で内部エラー文を出さず専用案内を出す', async () => {
    fx.getSettings.mockRejectedValueOnce(new Error('SETTINGS_500'))
    const errView = render(React.createElement(BookingSettingsV8, { accountId: 'acc-1' }))
    await screen.findByRole('button', { name: /もう一度読み込む|再試行|やり直す/ })
    expect(errView.container.textContent).not.toContain('SETTINGS_500')
    errView.unmount()

    fx.getSettings.mockResolvedValue({
      success: true,
      data: { version: 1, exceptions: [], businessHours: [], businessHoursConfigured: false, menuCount: 0 },
    })
    fx.createException.mockRejectedValueOnce(new Error('SQL_EXCEPTION_DETAIL'))
    render(React.createElement(BookingSettingsV8, { accountId: 'acc-1' }))
    const dayCell = (await screen.findAllByRole('gridcell')).find((el) => el.tagName === 'BUTTON') as HTMLButtonElement
    fireEvent.click(dayCell)
    const saveBtn = await screen.findByRole('button', { name: '休業日を保存する' })
    fireEvent.click(saveBtn)
    await waitFor(() => {
      expect(fx.createException).toHaveBeenCalled()
    })
    await waitFor(() => {
      expect(document.body.textContent).toContain('休業日を保存できませんでした。')
    })
    expect(document.body.textContent).not.toContain('SQL_EXCEPTION_DETAIL')
  })
})
