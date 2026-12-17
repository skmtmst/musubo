// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1',
  role: 'owner' as 'owner' | null,
  channels: vi.fn(),
  conflicts: vi.fn(),
  reassign: vi.fn(),
  fetchApi: vi.fn(),
  listStaff: vi.fn(),
  getSettings: vi.fn(),
  listMenus: vi.fn(),
  listExceptions: vi.fn(),
  getRules: vi.fn(),
  putRules: vi.fn(),
  getShifts: vi.fn(),
  getBreaks: vi.fn(),
  getBreakDates: vi.fn(),
  getGoogleCalendar: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/booking/staff/shifts',
  useSearchParams: () => new URLSearchParams('staff_id=st-1'),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, selectedAccount: { id: fx.accountId, name: '本店' }, accounts: [], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => fx.role,
  useServerStaffRole: () => fx.role,
}))
vi.mock('@/lib/use-permission-access', () => ({ usePermissionAccess: () => true }))
vi.mock('@/lib/use-same-page-url', () => ({ useSamePageUrl: () => ({ replace: vi.fn() }) }))
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn(), notifySaved: vi.fn() }))
vi.mock('../booking-menus/lib/booking-channels', () => ({
  bookingChannelsApi: {
    channels: (...args: unknown[]) => fx.channels(...args),
    conflicts: (...args: unknown[]) => fx.conflicts(...args),
    reassign: (...args: unknown[]) => fx.reassign(...args),
  },
}))
vi.mock('../booking-menus/channels-tables', () => ({
  default: () => null,
  StaffStatusChip: () => null,
  formatReadAt: () => '',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: (...args: unknown[]) => fx.fetchApi(...args),
    bookingApi: {
      ...actual.bookingApi,
      listStaff: (...args: unknown[]) => fx.listStaff(...args),
      getSettings: (...args: unknown[]) => fx.getSettings(...args),
      listMenus: (...args: unknown[]) => fx.listMenus(...args),
      listExceptions: (...args: unknown[]) => fx.listExceptions(...args),
      getAvailabilityRules: (...args: unknown[]) => fx.getRules(...args),
      putAvailabilityRules: (...args: unknown[]) => fx.putRules(...args),
      getShifts: (...args: unknown[]) => fx.getShifts(...args),
      getBreaks: (...args: unknown[]) => fx.getBreaks(...args),
      getBreakDates: (...args: unknown[]) => fx.getBreakDates(...args),
      getGoogleCalendar: (...args: unknown[]) => fx.getGoogleCalendar(...args),
    },
  }
})

import StaffShiftsV8 from './shifts'
import ChannelsTabV8 from '../booking-menus/channels-tab'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.accountId = 'acc-1'
  fx.role = 'owner'
  fx.channels.mockResolvedValue({
    success: true,
    data: {
      autoAssign: false,
      staff: [],
      summary: { netCount: 0, connectedCount: 0, totalStaff: 0, conflictCount: 0 },
    },
  })
  fx.conflicts.mockResolvedValue({ success: true, data: { conflicts: [] } })
  fx.listStaff.mockResolvedValue({ staff: [{ id: 'st-1', display_name: '山田', is_active: 1 }] })
  fx.getSettings.mockResolvedValue({ success: true, data: { timeZone: 'Asia/Tokyo', businessHoursConfigured: false, businessHours: [], exceptions: [] } })
  fx.listMenus.mockResolvedValue({ menus: [] })
  fx.listExceptions.mockResolvedValue({ data: { items: [] } })
  fx.getRules.mockResolvedValue({ rules: [{ weekday: 1, start_time: '09:00', end_time: '18:00' }] })
  fx.getShifts.mockResolvedValue({ shifts: [] })
  fx.getBreaks.mockResolvedValue({ breaks: [], version: 'v1' })
  fx.getBreakDates.mockResolvedValue({ breaks: [], version: 'v1' })
  fx.getGoogleCalendar.mockResolvedValue({ connection: null, service_account: { configured: false } })
})

afterEach(() => {
  cleanup()
})

describe('予約スタッフ勤務・予約経路の店切替時の旧データ書き込み防止と対象別ロック保持', () => {
  it('勤務時間の保存通信中に店を切り替えて元の店へ戻しても通信完了まで同じスタッフへ二重保存しない', async () => {
    const holdPut = deferred<{ rules: unknown[] }>()
    const holdAcc2 = deferred<{ staff: never[] }>()
    fx.listStaff.mockImplementation((accountId: string) => {
      if (accountId === 'acc-2') return holdAcc2.promise
      return Promise.resolve({ staff: [{ id: 'st-1', display_name: '山田', is_active: 1 }] })
    })
    fx.putRules.mockReturnValue(holdPut.promise)

    const view = render(<StaffShiftsV8 staffId="st-1" />)
    const mondayToggle = await screen.findByRole('switch', { name: '月曜日は出勤する' })
    fireEvent.click(mondayToggle)
    const rulesRegion = screen.getByRole('region', { name: 'いつもの勤務時間' })
    fireEvent.click(within(rulesRegion).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.putRules).toHaveBeenCalledTimes(1))

    fx.accountId = 'acc-2'
    view.rerender(<StaffShiftsV8 staffId="st-1" />)
    await waitFor(() => expect(screen.queryByRole('region', { name: 'いつもの勤務時間' })).toBeNull())

    fx.accountId = 'acc-1'
  fx.role = 'owner'
    view.rerender(<StaffShiftsV8 staffId="st-1" />)

    const mondayToggleAfter = await screen.findByRole('switch', { name: '月曜日は出勤する' })
    fireEvent.click(mondayToggleAfter)
    fireEvent.click(within(screen.getByRole('region', { name: 'いつもの勤務時間' })).getByRole('button', { name: '保存する' }))
    expect(fx.putRules).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdAcc2.resolve({ staff: [] })
      holdPut.resolve({ rules: [] })
      await Promise.resolve()
    })
  })

  it('予約経路の自動割り当て保存中に別の店へ切り替えると新しい店はブロックされず、元の店へ戻しても通信完了まで二重送信しない', async () => {
    const holdAcc1 = deferred<unknown>()
    const holdAcc2 = deferred<unknown>()
    fx.fetchApi.mockImplementation((path: string) => {
      if (String(path).includes('account_id=acc-1')) return holdAcc1.promise
      return holdAcc2.promise
    })

    const view = render(<ChannelsTabV8 accountId="acc-1" canEdit />)
    const toggle1 = await screen.findByRole('switch', { name: /指名なしの予約は/ })
    fireEvent.click(toggle1)
    await waitFor(() => expect(fx.fetchApi).toHaveBeenCalledTimes(1))

    view.rerender(<ChannelsTabV8 accountId="acc-2" canEdit />)
    const toggle2 = await screen.findByRole('switch', { name: /指名なしの予約は/ })
    fireEvent.click(toggle2)
    await waitFor(() => expect(fx.fetchApi).toHaveBeenCalledTimes(2))

    view.rerender(<ChannelsTabV8 accountId="acc-1" canEdit />)
    const toggle1Back = await screen.findByRole('switch', { name: /指名なしの予約は/ })
    fireEvent.click(toggle1Back)
    expect(fx.fetchApi).toHaveBeenCalledTimes(2)

    await act(async () => {
      holdAcc1.resolve({ success: true })
      holdAcc2.resolve({ success: true })
      await Promise.resolve()
    })
  })

  it('店切替で権限確認中（role=null）を挟んでStaffShiftsDetailが張り直されても通信完了まで同じスタッフへ二重保存しない', async () => {
    const holdPut = deferred<{ rules: unknown[] }>()
    fx.putRules.mockReturnValue(holdPut.promise)

    const view = render(<StaffShiftsV8 staffId="st-1" />)
    const mondayToggle = await screen.findByRole('switch', { name: '月曜日は出勤する' })
    fireEvent.click(mondayToggle)
    fireEvent.click(within(screen.getByRole('region', { name: 'いつもの勤務時間' })).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.putRules).toHaveBeenCalledTimes(1))

    fx.accountId = 'acc-2'
    fx.role = null
    view.rerender(<StaffShiftsV8 staffId="st-1" />)
    expect(screen.queryByRole('region', { name: 'いつもの勤務時間' })).toBeNull()

    fx.accountId = 'acc-1'
    fx.role = 'owner'
    view.rerender(<StaffShiftsV8 staffId="st-1" />)
    const mondayToggleAfter = await screen.findByRole('switch', { name: '月曜日は出勤する' })
    fireEvent.click(mondayToggleAfter)
    fireEvent.click(within(screen.getByRole('region', { name: 'いつもの勤務時間' })).getByRole('button', { name: '保存する' }))
    expect(fx.putRules).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdPut.resolve({ rules: [] })
      await Promise.resolve()
    })
  })
})
