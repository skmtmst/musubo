// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
// @ts-expect-error 画面確認用の見本データは素のJSで型定義を持たない。
import { BOOKING_AVAILABILITY, BOOKING_RESOURCES, BOOKING_SETTINGS } from '../../../../../../../scripts/visual-qa/fixtures.mjs'

const fx = vi.hoisted(() => ({
  tab: 'hours',
  editable: true,
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
  getAvailability: vi.fn(),
  listResources: vi.fn(),
  createException: vi.fn(),
  updateException: vi.fn(),
  deleteException: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(`tab=${fx.tab}`),
  usePathname: () => '/booking/menus',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', liffId: 'liff-1' }, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/v8/booking-menus/lib/edit-permission', () => ({ useBookingEdit: () => fx.editable }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: { ...actual.api, staff: { ...actual.api.staff, list: vi.fn().mockResolvedValue({ data: [] }) } },
    bookingApi: {
      ...actual.bookingApi,
      getSettings: fx.getSettings,
      saveSettings: fx.saveSettings,
      getAvailability: fx.getAvailability,
      listResources: fx.listResources,
      createException: fx.createException,
      updateException: fx.updateException,
      deleteException: fx.deleteException,
      listMenus: vi.fn().mockResolvedValue({ menus: [{ id: 'm-1', name: 'カット', duration_minutes: 60, base_price: 5000, is_active: 1, version: 1, assigned_staff: [] }] }),
      listStaff: vi.fn().mockResolvedValue({ staff: [{ id: 'st-1', name: '田中', display_name: '田中', is_active: 1 }] }),
      listRequests: vi.fn().mockResolvedValue({ requests: [], total: 0 }),
    },
  }
})

import BookingSettingsV8 from '@/v8/booking-menus/settings'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.tab = 'hours'
  fx.editable = true
  fx.getSettings.mockReset().mockResolvedValue({
    success: true,
    data: {
      version: 5,
      businessHoursConfigured: false,
      businessHours: [],
      maxActiveBookingsPerFriend: 3,
      exceptions: [{ id: 'ex-1', lineAccountId: 'acc-1', date: '2026-12-25', dateFrom: '2026-12-25', dateTo: '2026-12-25', reason: '冬季休業', scopeKind: 'store', kind: 'closed', version: 2 }],
      menuCount: 1,
    },
  })
  fx.saveSettings.mockReset().mockResolvedValue({ success: true, data: { version: 6 } })
  fx.getAvailability.mockReset().mockResolvedValue({ by_staff: [], closed_dates: [] })
  fx.listResources.mockReset().mockResolvedValue({ success: true, data: { resources: [{ id: 'res-1', name: '個室A', capacity: 1 }] } })
  fx.createException.mockReset().mockResolvedValue({
    success: true,
    data: { id: 'ex-2', date: '2026-12-31', reason: '大晦日', scopeKind: 'store', kind: 'closed', version: 1 },
  })
  fx.updateException.mockReset().mockResolvedValue({ success: true, data: { id: 'ex-1', version: 3 } })
  fx.deleteException.mockReset().mockResolvedValue({ success: true })
})

afterEach(cleanup)

describe('受付枠・営業時間・休業日の実動作と見本データ', () => {
  it('受付枠タブは店舗設定・applyStoreRules付き空き状況・設備一覧を読み、未設定営業時間を明示する', async () => {
    const { container } = render(React.createElement(BookingSettingsV8, { accountId: 'acc-1' }))
    await waitFor(() => {
      expect(fx.getSettings).toHaveBeenCalledWith('acc-1')
      expect(fx.getAvailability).toHaveBeenCalledWith('acc-1', expect.objectContaining({ applyStoreRules: true }))
      expect(fx.listResources).toHaveBeenCalledWith('acc-1')
    })
    await screen.findAllByText(/未設定（現在は担当者の勤務時間どおり）/)
    expect(container.textContent).not.toContain('件／時')
    expect(container.textContent).not.toContain('準備中')
    expect(container.querySelector('a[href="/users"]')).toBeNull()
  })

  it('休業日タブは登録済み休業日の削除前に確認窓を挟み、確定で版付き deleteException を呼ぶ', async () => {
    fx.tab = 'holidays'
    render(React.createElement(BookingSettingsV8, { accountId: 'acc-1' }))
    await screen.findByText('冬季休業')

    fireEvent.click(screen.getByRole('button', { name: '削除する' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('を削除しますか？')
    expect(fx.deleteException).not.toHaveBeenCalled()

    const confirmBtn = Array.from(dialog.querySelectorAll('button')).find((b) => /削除する|削除/.test(b.textContent ?? '')) as HTMLButtonElement
    fireEvent.click(confirmBtn)
    await waitFor(() => {
      expect(fx.deleteException).toHaveBeenCalledWith('acc-1', 'ex-1', 2)
    })
  })

  it('閲覧のみの担当者には休業日の削除ボタンをロックし押せないようにする', async () => {
    fx.tab = 'holidays'
    fx.editable = false
    render(React.createElement(BookingSettingsV8, { accountId: 'acc-1' }))
    await screen.findByText('冬季休業')
    const delBtn = screen.getByRole('button', { name: '削除する' }) as HTMLButtonElement
    expect(delBtn.getAttribute('aria-disabled') === 'true' || delBtn.disabled).toBe(true)
    fireEvent.click(delBtn)
    expect(fx.deleteException).not.toHaveBeenCalled()
  })

  it('画面確認用の予約設定・空き状況・設備の見本データが定義されている', () => {
    expect(BOOKING_SETTINGS).toBeTruthy()
    expect(BOOKING_AVAILABILITY).toBeTruthy()
    expect(Array.isArray(BOOKING_RESOURCES)).toBe(true)
  })
})
