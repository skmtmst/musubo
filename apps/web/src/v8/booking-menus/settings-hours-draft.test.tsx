// @vitest-environment happy-dom
import React, { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BookingSettings } from '@/lib/api'

const permission = vi.hoisted(() => ({ canEdit: true }))
const saveSettings = vi.hoisted(() => vi.fn())
const lifecycle = vi.hoisted(() => ({ hoursMounts: 0 }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams('tab=hours'),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccount: null }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('./lib/edit-permission', () => ({ useBookingEdit: () => permission.canEdit }))
vi.mock('./settings-parts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./settings-parts')>()
  function TrackedHoursTab(props: React.ComponentProps<typeof actual.HoursTabV8>) {
    useEffect(() => {
      lifecycle.hoursMounts += 1
    }, [])
    return <actual.HoursTabV8 {...props} />
  }
  return {
    ...actual,
    HoursTabV8: TrackedHoursTab,
  }
})
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  const initialSettings = {
    version: 3,
    timeZone: 'Asia/Tokyo',
    bookingWindowDays: 30,
    cutoffMinutesBefore: 60,
    cancelDeadlineMinutesBefore: 60,
    maxActiveBookingsPerFriend: 3,
    approvalMode: 'automatic',
    holdMinutes: 10,
    slotGranularityMinutes: 30,
    reminderDayBeforeTime: null,
    reminderHoursBefore: 2,
    businessHoursConfigured: true,
    exceptions: [],
    businessHours: [
      { weekday: 1, intervals: [{ start: '09:00', end: '18:00', capacity: 1 }] },
    ],
  } as unknown as BookingSettings
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, list: async () => ({ success: true, data: [] }) },
    },
    bookingApi: {
      ...actual.bookingApi,
      listMenus: async () => ({ menus: [] }),
      getSettings: async () => ({ success: true, data: initialSettings }),
      listStaff: async () => ({ staff: [] }),
      listResources: async () => ({ data: { resources: [] } }),
      getAvailability: async () => ({ by_staff: [], closed_dates: [] }),
      saveSettings,
    },
  }
})

import Settings from './settings'

afterEach(() => {
  cleanup()
  permission.canEdit = true
  lifecycle.hoursMounts = 0
  saveSettings.mockReset()
})

it('予約設定の受付枠タブで初回登録や下部保存帯の表示切替が起きても1回だけマウントし、編集中の下書きと焦点を保つ', async () => {
  const { rerender } = render(<Settings accountId="acc-1" />)

  const mondayCapacity = (await screen.findByLabelText('月曜日の同時受付数（1区間目）')) as HTMLInputElement
  expect(screen.getByRole('button', { name: '開ける時間を保存' })).toBeTruthy()
  expect(lifecycle.hoursMounts).toBe(1)

  fireEvent.change(mondayCapacity, { target: { value: '1001' } })
  fireEvent.click(screen.getByRole('switch', { name: '火曜日を開ける' }))
  expect(mondayCapacity.value).toBe('1001')
  expect(screen.getByRole('switch', { name: '火曜日を開ける' }).getAttribute('aria-checked')).toBe('true')

  fireEvent.click(screen.getByRole('button', { name: '開ける時間を保存' }))
  expect(saveSettings).not.toHaveBeenCalled()
  expect(mondayCapacity.getAttribute('aria-invalid')).toBe('true')

  const checkTime = screen.getByLabelText('確かめる開始時刻') as HTMLInputElement
  act(() => checkTime.focus())
  fireEvent.change(checkTime, { target: { value: '14:30' } })
  expect(document.activeElement).toBe(checkTime)

  /* saveDisabled が true → false と切り替わって下部操作帯が消えて再び出ても、再マウントせず下書きと焦点を保つ。 */
  permission.canEdit = false
  rerender(<Settings accountId="acc-1" />)
  expect(screen.queryByRole('button', { name: '開ける時間を保存' })).toBeNull()
  expect(lifecycle.hoursMounts).toBe(1)
  expect(screen.getByLabelText('月曜日の同時受付数（1区間目）')).toBe(mondayCapacity)
  expect(mondayCapacity.value).toBe('1001')
  expect(screen.getByRole('switch', { name: '火曜日を開ける' }).getAttribute('aria-checked')).toBe('true')
  expect(screen.getByLabelText('確かめる開始時刻')).toBe(checkTime)
  expect(document.activeElement).toBe(checkTime)

  permission.canEdit = true
  rerender(<Settings accountId="acc-1" />)
  expect(screen.getByRole('button', { name: '開ける時間を保存' })).toBeTruthy()
  expect(lifecycle.hoursMounts).toBe(1)
  expect(screen.getByLabelText('月曜日の同時受付数（1区間目）')).toBe(mondayCapacity)
  expect(mondayCapacity.value).toBe('1001')
  expect(screen.getByRole('switch', { name: '火曜日を開ける' }).getAttribute('aria-checked')).toBe('true')
  expect(screen.getByLabelText('確かめる開始時刻')).toBe(checkTime)
  expect(document.activeElement).toBe(checkTime)
})
