// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { seatBoardEntry } from '@line-crm/shared'
import { api } from '@/lib/api'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'
import { reservation, snapshotOf, tables } from '../booking-kit/test-data'

const fixture = vi.hoisted(() => ({ snapshot: vi.fn(), reservationsDay: vi.fn(), floors: vi.fn(), allPages: vi.fn(), openingHours: vi.fn(), customerSearch: vi.fn(), customerHistory: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, replace() {}, prefetch() {} }), usePathname: () => '/restaurant-test/reservations', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', accounts: [] }) }))
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ data: { style: 'restaurant' }, stale: false }) }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/api/helpers/reservation-board', () => ({ reservationBoardApi: { floors: fixture.floors }, allBoardPages: fixture.allPages }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffIdentity: () => ({ id: 'staff-demo' }), useStaffRole: () => 'owner', canManageRole: (role: string) => role === 'owner' }))
import ReservationsPage from './reservations'

const firstPage = Array.from({ length: 500 }, (_, index) => reservation(`first-${index}`, { customer_name: `見本${index}`, starts_at: '2026-10-01T09:00:00Z', ends_at: '2026-10-01T11:00:00Z' }))
const last = reservation('last-501', { customer_name: '501番目の見本', customer_phone: null, line_uid: null, starts_at: '2026-10-31T09:00:00Z', ends_at: '2026-10-31T11:00:00Z', table_id: 't1', status: 'confirmed' })
beforeEach(() => {
  vi.resetAllMocks(); verifiedStaffRole('owner')
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-01T03:00:00Z'))
  window.history.replaceState({}, '', '/restaurant-test/reservations?view=month&date=2026-10-01')
  vi.spyOn(api.accountSettings, 'getAllergyOptions').mockResolvedValue({success:true,data:{options:[],version:1}})
  fixture.snapshot.mockResolvedValue({ success: true, data: snapshotOf({ tables, reservations: firstPage, reservationTotal: 501 }) })
  fixture.allPages.mockResolvedValue([...firstPage, last].map(row => seatBoardEntry(row)))
  fixture.reservationsDay.mockResolvedValue({ success: true, data: { date: '2026-10-31', reservations: [last], closures: [] } })
  fixture.floors.mockResolvedValue({ success: true, data: [] })
  fixture.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours: null, version: 1 } })
  fixture.customerHistory.mockResolvedValue({ data: { visitCount: 0, visits: [] } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); verifiedStaffRole(null); forgetSessionSnapshot() })

it('月の親データが500件でも、501件目を月内訳から日別へ移って詳細で開ける', async () => {
  render(<ReservationsPage />)
  fireEvent.click(await screen.findByRole('button', { name: '2026-10-31・予約1件' }))
  const day = screen.getByRole('dialog')
  expect(within(day).getByText('501番目の見本')).toBeTruthy()
  expect(within(day).queryByRole('button', { name: /501番目の見本/ })).toBeNull()
  fireEvent.click(within(day).getByRole('button', { name: 'この日の台帳を開く' }))
  const entry = await screen.findByRole('button', { name: /501番目の見本.*名/ })
  fireEvent.click(entry)
  const detail = await screen.findByRole('dialog', { name: /501番目の見本/ })
  expect(within(detail).getByText(/501番目の見本/)).toBeTruthy()
  expect(fixture.reservationsDay).toHaveBeenCalledWith('account-1','store-1','2026-10-31')
  expect(within(detail).getByRole('button', { name: '内容を変更する' })).toBeTruthy()
})


it('月から座席表へ進んだ日の日別データで501件目の詳細を開ける', async () => {
  window.history.replaceState({}, '', '/restaurant-test/reservations?view=month&date=2026-10-31')
  fixture.floors.mockResolvedValue({ success: true, data: [{ id: 'f', storeId: 'store-1', name: '1階', width: 800, height: 600, version: 1, outline: [], fixtures: [], tables: [{ id: 't1', x: 80, y: 80, width: 100, height: 80, rotation: 0, shape: 'rectangle' }] }] })
  fixture.allPages.mockResolvedValue([...firstPage.map(row => ({ ...row, table_id: 't2' })), last].map(row => seatBoardEntry(row)))
  render(<ReservationsPage />)
  await screen.findByRole('button', { name: '2026-10-31・予約1件' })
  fireEvent.click(screen.getByRole('button', { name: '座席表', exact: true }))
  await waitFor(() => expect(fixture.reservationsDay).toHaveBeenCalledWith('account-1','store-1','2026-10-31'))
  fireEvent.click(await screen.findByRole('button', { name: /^T1/ }))
  fireEvent.click(await screen.findByRole('button', { name: /501番目の見本/ }))
  expect(await screen.findByRole('dialog', { name: /501番目の見本/ })).toBeTruthy()
})
