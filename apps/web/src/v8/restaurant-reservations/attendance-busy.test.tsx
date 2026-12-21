// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/restaurant-test-api', () => ({
  restaurantTestApi: {
    customerHistory: vi.fn().mockResolvedValue({ data: { visitCount: 0, visits: [] } }),
  },
}))

import ReservationDetailDialog from './detail-dialog'
import { ApiError } from '@/lib/api'
import { reservation, snapshotOf } from '../restaurant/booking-kit/test-data'
import type { RestaurantReservation } from '@/lib/restaurant-test-api'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

afterEach(() => {
  cleanup()
  verifiedStaffRole(null)
  vi.clearAllMocks()
})

it('予約詳細の「来店にする」は通信中にスピナー（aria-busy）を出し、連打を防ぎ、失敗時に元の表示へ戻る', async () => {
  verifiedStaffRole('owner')
  const data = snapshotOf()
  const row = reservation('r1', { customer_name: '高橋 健', arrived_at: null, departed_at: null }) as RestaurantReservation
  const pending = deferred<{ error: Error }>()
  const attendance = vi.fn(() => pending.promise)

  render(
    <ReservationDetailDialog
      reservation={row}
      accountId="account-1"
      tables={data.tables}
      courses={data.menuItems}
      busy={false}
      canWrite
      onClose={vi.fn()}
      onCancel={vi.fn()}
      onRestore={vi.fn()}
      onEdit={vi.fn()}
      onAttendance={attendance}
    />,
  )

  const dialog = screen.getByRole('dialog')
  const visitButton = within(dialog).getByRole('button', { name: '来店にする', exact: true }) as HTMLButtonElement

  fireEvent.click(visitButton)
  fireEvent.click(visitButton)

  expect(attendance).toHaveBeenCalledTimes(1)
  expect(visitButton.getAttribute('aria-busy')).toBe('true')
  expect(visitButton.textContent).toContain('処理中…')
  expect(visitButton.querySelector('svg')).toBeTruthy()

  await act(async () => {
    pending.resolve({ error: new ApiError(500, '通信に失敗しました') })
  })

  await waitFor(() => expect(visitButton.getAttribute('aria-busy')).toBeNull())
  expect(visitButton.textContent).toBe('来店にする')
  expect(visitButton.disabled).toBe(false)
  expect(within(dialog).getByRole('alert')).toBeTruthy()
})

it('取消済み予約の「予約を有効に戻す」も通信中にスピナーを出し、完了で戻る', async () => {
  verifiedStaffRole('owner')
  const data = snapshotOf()
  const row = reservation('r1', { customer_name: '高橋 健', status: 'cancelled' }) as RestaurantReservation
  const pending = deferred<boolean>()
  const onRestore = vi.fn(() => pending.promise)

  render(
    <ReservationDetailDialog
      reservation={row}
      accountId="account-1"
      tables={data.tables}
      courses={data.menuItems}
      busy={false}
      canWrite
      onClose={vi.fn()}
      onCancel={vi.fn()}
      onRestore={onRestore}
      onEdit={vi.fn()}
    />,
  )

  const dialog = screen.getByRole('dialog')
  const restoreButton = within(dialog).getByRole('button', { name: '予約を有効に戻す', exact: true }) as HTMLButtonElement

  fireEvent.click(restoreButton)
  fireEvent.click(restoreButton)

  expect(onRestore).toHaveBeenCalledTimes(1)
  expect(restoreButton.getAttribute('aria-busy')).toBe('true')
  expect(restoreButton.textContent).toContain('処理中…')

  await act(async () => {
    pending.resolve(true)
  })

  await waitFor(() => expect(restoreButton.getAttribute('aria-busy')).toBeNull())
  expect(restoreButton.textContent).toBe('予約を有効に戻す')
})
