// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  snapshot: vi.fn(),
  reservationsDay: vi.fn(),
  openingHours: vi.fn(),
  allPages: vi.fn(),
  floors: vi.fn(),
  storeContext: vi.fn(),
  listStores: vi.fn(),
}))

vi.mock('@/lib/api/helpers/reservation-board', async (original) => ({
  ...(await original<typeof import('@/lib/api/helpers/reservation-board')>()),
  reservationBoardApi: { floors: (...args: unknown[]) => fixture.floors(...args) },
  allBoardPages: (...args: unknown[]) => fixture.allPages(...args),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
  usePathname: () => '/restaurant-test/reservations',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-1', accounts: [{ id: 'account-1', name: '見本店' }] }),
}))
vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({ data: { style: 'restaurant' }, stale: false }),
}))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffIdentity: () => ({ id: 'staff-1' }),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/components/shared/style-gate', async (original) => ({
  ...(await original<typeof import('@/components/shared/style-gate')>()),
  useNewBookingLockReason: () => null,
}))

import ReservationsPage from './reservations'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'
import { reservation, snapshotOf, store } from '../booking-kit/test-data'

beforeEach(() => {
  verifiedStaffRole('owner')
  const prevBooking = reservation('r-prev', {
    store_id: 'store-1',
    table_id: 't1',
    customer_name: '前夜からのお客さま',
    starts_at: '2026-09-30T23:00:00+09:00',
    ends_at: '2026-10-01T01:00:00+09:00',
    status: 'confirmed',
  })
  const eveningBooking = reservation('r-eve', {
    store_id: 'store-1',
    table_id: 't1',
    customer_name: '夜のお客さま',
    starts_at: '2026-10-01T18:30:00+09:00',
    ends_at: '2026-10-01T20:30:00+09:00',
    status: 'confirmed',
  })
  fixture.storeContext.mockReset().mockResolvedValue({ data: { selectedStore: { id: 'store-1', name: store.name } } })
  fixture.listStores.mockReset().mockResolvedValue({
    data: {
      organization: { id: 'org-1', account_id: 'account-1', tenant_id: null, tenant_name: null, name: '見本', status: 'active' },
      stores: [store],
    },
  })
  fixture.snapshot.mockReset().mockResolvedValue({
    success: true,
    data: snapshotOf({ reservations: [prevBooking, eveningBooking], reservationTotal: 2 }),
  })
  fixture.floors.mockReset().mockResolvedValue({ success: true, data: [] })
  fixture.reservationsDay.mockReset().mockResolvedValue({
    data: {
      date: '2026-10-01',
      reservations: [prevBooking, eveningBooking],
      closures: [
        {
          id: 'cl-1',
          storeId: 'store-1',
          name: '点検',
          startDate: '2026-10-01',
          endDate: '2026-10-01',
          allDay: false,
          startTime: '17:00',
          endTime: '18:00',
          kind: 'maintenance',
          memo: '設備点検',
          tableIds: ['t1'],
          notifyMedia: false,
          createdBy: null,
          createdByName: null,
          createdAt: '2026-09-01T00:00:00Z',
          updatedAt: '2026-09-01T00:00:00Z',
          version: 1,
        },
      ],
    },
  })
  fixture.openingHours.mockReset().mockResolvedValue({
    data: {
      storeId: 'store-1',
      hoursStatus: 'available',
      hours: Array.from({ length: 7 }, (_, weekday) => ({
        weekday,
        periods: [{ opensAt: '17:00', closesAt: '23:00' }],
      })),
      version: 1,
      updatedBy: null,
      updatedAt: null,
    },
  })
  fixture.allPages.mockReset().mockResolvedValue([
    {
      id: 'r-eve',
      kind: 'seats',
      version: 1,
      scopeId: 'store-1',
      startsAt: '2026-10-01T09:30:00.000Z',
      endsAt: '2026-10-01T11:30:00.000Z',
      status: 'confirmed',
      customerName: '夜のお客さま',
      guestCount: 2,
      resourceIds: ['t1'],
      resourceLabel: 'T1',
      source: 'line',
      courseName: 'おまかせコース',
      note: null,
      dining: null,
      holdExpiresAt: null,
    },
  ])
})

afterEach(() => {
  cleanup()
  verifiedStaffRole(null)
  forgetSessionSnapshot()
  vi.restoreAllMocks()
})

it('予約台帳の当日の印刷に店舗の営業時間と休業を渡し、空き時間の省略帯と休みの枠を描く', async () => {
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => setTimeout(() => cb(0), 0) as unknown as number)
  let header = ''
  let cutLabel = ''
  let closedText = ''
  vi.spyOn(window, 'print').mockImplementation(() => {
    const sheet = document.querySelector('[data-reservation-print]')!
    header = sheet.querySelector('p.text-body')?.textContent ?? ''
    cutLabel = sheet.querySelector('[data-paper-cut-label]')?.textContent ?? ''
    closedText = sheet.querySelector('[data-board-paper] [data-state="closed"]')?.textContent ?? ''
  })

  render(<ReservationsPage initialDate="2026-10-01" />)
  const printBtn = await screen.findByRole('button', { name: '印刷' })
  await waitFor(() => expect(fixture.openingHours).toHaveBeenCalled())

  fireEvent.click(printBtn)
  await waitFor(() => expect(header).toContain('1:00〜17:00 は予約がないため省略'))
  expect(cutLabel).toBe('1:00〜17:00予約なし・省略')
  expect(closedText).toContain('設備点検')
  expect(closedText).toContain('・休み')
})
