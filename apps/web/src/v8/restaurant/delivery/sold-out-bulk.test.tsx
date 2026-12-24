// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import type { DeliveryMenuItem, DeliveryService, DeliveryServiceState } from '@/lib/restaurant-delivery-api'

/* 品切れのまとめての設定は、共通の一括の流れで「今見えていて選んだ商品」だけを1回送る。 */
const fixture = vi.hoisted(() => ({
  orders: vi.fn(), menuItems: vi.fn(), bulkSoldOut: vi.fn(), snapshot: vi.fn(), ubereatsConnection: vi.fn(), history: vi.fn(),
}))

vi.mock('@/lib/restaurant-delivery-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/restaurant-delivery-api')>()
  return { ...actual, restaurantDeliveryApi: { ubereatsConnection: fixture.ubereatsConnection, orders: fixture.orders, menuItems: fixture.menuItems, bulkSoldOut: fixture.bulkSoldOut, history: fixture.history } }
})
vi.mock('@/lib/restaurant-test-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/restaurant-test-api')>()
  return { ...actual, restaurantTestApi: { snapshot: fixture.snapshot } }
})
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-1', setSelectedAccountId: vi.fn(), accounts: [], loading: false }),
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => verifiedStaffRole('owner'),
  useStaffIdentityLoad: () => ({ failed: false }),
  canManageRole: (role: string | null) => role === 'owner' || role === 'admin',
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
  usePathname: () => '/restaurant-test/delivery',
  useSearchParams: () => new URLSearchParams('view=sold-out'),
}))

import DeliveryPage from './delivery'

const serviceState = (service: DeliveryService, label: string): DeliveryServiceState => ({
  service, label, connectionStatus: 'connected', version: 1, target: `target-${service}`, intakeStatus: 'open', stopUntil: null, todayCount: 0, todayAmount: 0,
})
const item = (id: string, name: string): DeliveryMenuItem => ({
  id, version: 1, target: `menu-${id}`, name, category: '弁当', price: 980, soldOut: false, soldOutAt: null,
  services: [{ service: 'demaecan', label: '出前館' }],
})

beforeEach(() => {
  fixture.ubereatsConnection.mockResolvedValue({ connection: { status: 'connected', lastError: null } })
  fixture.snapshot.mockResolvedValue({ success: true, data: { stores: [{ id: 'store-1', organization_id: 'org-1', name: '架空店', code: 'S1', area: null, capacity: 20, timezone: 'Asia/Tokyo', status: 'active', line_status: 'connected', google_status: 'connected', line_account_id: 'account-1', line_account_name: '架空' }] } })
  fixture.orders.mockResolvedValue({
    success: true, store: { id: 'store-1', name: '架空店' }, services: [serviceState('demaecan', '出前館')],
    kpis: { todayCount: 0, todayCountDelta: 0, handedOverCount: 0, todaySales: 0, todaySalesDeltaPercent: 0, averageAmount: 0, urgentCount: 0, averagePrepMinutes: 0, averagePrepMinutesDelta: 0 },
    tab: 'new', tabCounts: { all: 0, new: 0, cooking: 0, handed_over: 0 }, orders: [],
  })
  fixture.menuItems.mockResolvedValue({ success: true, store: { id: 'store-1', name: '架空店' }, items: [item('tofu', '豆腐ハンバーグ'), item('curry', 'カレー弁当')] })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('今見えていて選んだ商品だけを送り、絞り込みで隠れた選択は送らない', async () => {
  fixture.bulkSoldOut.mockResolvedValue({ updated: ['curry'], failed: [] })
  render(<DeliveryPage />)
  fireEvent.click(await screen.findByLabelText('豆腐ハンバーグを選ぶ'))
  fireEvent.change(screen.getByRole('searchbox', { name: '商品名で探す' }), { target: { value: 'カレー' } })
  await waitFor(() => expect(screen.queryByText('豆腐ハンバーグ')).toBeNull())
  fireEvent.click(screen.getByLabelText('カレー弁当を選ぶ'))
  fireEvent.click(screen.getByRole('button', { name: '選んだ商品を品切れにする' }))
  await waitFor(() => expect(fixture.bulkSoldOut).toHaveBeenCalledTimes(1))
  expect(fixture.bulkSoldOut).toHaveBeenCalledWith('account-1', ['curry'], true, { expectedStoreId: 'store-1', expectedItems: [{ id: 'curry', version: 1, target: 'menu-curry' }] })
})

it('続けて2回押しても、送るのは1回だけ', async () => {
  fixture.menuItems.mockResolvedValue({ success: true, store: { id: 'store-1', name: '架空店' }, items: [item('curry', 'カレー弁当')] })
  let release: (value: { updated: string[]; failed: string[] }) => void = () => {}
  fixture.bulkSoldOut.mockImplementation(() => new Promise(resolve => { release = resolve }))
  render(<DeliveryPage />)
  fireEvent.click(await screen.findByLabelText('カレー弁当を選ぶ'))
  const button = screen.getByRole('button', { name: '選んだ商品を品切れにする' })
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(() => expect(fixture.bulkSoldOut).toHaveBeenCalledTimes(1))
  release({ updated: ['curry'], failed: [] })
  await waitFor(() => expect(screen.getByText('1品を品切れにしました。')).toBeTruthy())
  expect(fixture.bulkSoldOut).toHaveBeenCalledTimes(1)
})
