// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { reservation, snapshotOf } from '../restaurant/booking-kit/test-data'
import { resetListUrlState, flushListUrlState } from '@/components/shared/list-url-state'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'

const fx = vi.hoisted(() => ({ replace: vi.fn(), snapshot: vi.fn(), customers: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: fx.replace, prefetch: vi.fn() }),
  usePathname: () => '/', useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-1', selectedAccount: { id: 'account-1', name: '本店' }, accounts: [], loading: false }),
  useOptionalAccount: () => ({ selectedAccountId: 'account-1', loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: vi.fn(), usePageCrumbs: vi.fn() }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner', useStaffIdentity: () => ({ id: 'owner' }) }))
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: {
  get: async () => ({ success: true, data: { style: 'restaurant', styleSelected: true, cards: [], version: 1, metricIds: [] } }),
  summary: async () => { throw new Error('summary unavailable') },
  schedule: async () => { throw new Error('schedule unavailable') },
  warnings: async () => ({ success: true, data: { count: 0, items: [] } }),
  starterItems: async () => ({ success: true, data: { items: [] } }),
} }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: {
  snapshot: fx.snapshot,
  upcomingCustomers: fx.customers,
  storeContext: async () => ({ data: { selectedStore: { id: 'store-1' } } }),
  reservationsDay: async () => ({ data: { reservations: [], closures: [] } }),
  channelCloseTasks: async () => ({ data: [] }),
  mediaLinks: async () => ({ data: [] }),
  channels: async () => ({ data: [] }),
  rotation: async () => ({ data: null }),
  openingHours: async () => ({ data: { hours: [] } }),
} }))
import StyleDashboard from './style-dashboard'

beforeEach(() => {
  resetListUrlState()
  localStorage.clear(); sessionStorage.clear(); forgetSessionSnapshot()
  window.history.replaceState(null, '', '/?tab=people')
  fx.replace.mockReset()
  fx.snapshot.mockReset().mockImplementation(async (_id, query) => ({ success: true, data: snapshotOf({
    reservations: query?.limit === 20 ? [reservation('r1', { customer_name: '結合確認の予約' })] : [],
    reservationTotal: 50,
  }) }))
fx.customers.mockReset().mockResolvedValue({ success: true, data: { items: [{ key: 'u1', visitCount: 0, friend: null, reservations: [reservation('u1', { customer_name: '結合確認のお客さま' })] }], total: 50, reservationTotal: 50, truncated: false, limit: 20, offset: 0 } })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] }), { status: 200 })))
})
afterEach(() => { cleanup(); resetListUrlState(); forgetSessionSnapshot(); vi.unstubAllGlobals() })

it('本物の一覧とダッシュボードを結合し、タブを移るたび両一覧の先頭を取得する', async () => {
  const view = render(<StyleDashboard style="restaurant" />)
  await screen.findByText('結合確認のお客さま')
  fireEvent.click(screen.getByRole('button', { name: '次のページ' }))
  await waitFor(() => expect(fx.customers).toHaveBeenCalledWith('account-1', expect.objectContaining({ storeId: 'store-1', offset: 20 })))
  flushListUrlState()
  view.rerender(<StyleDashboard style="restaurant" />)
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  expect(screen.queryByRole('heading', { name: '予約済みのお客さま' })).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: '予約' }))
  const bookingsUrl = fx.replace.mock.calls.at(-1)![0]
  await act(async () => {
    window.history.replaceState(null, '', bookingsUrl)
    window.dispatchEvent(new PopStateEvent('popstate'))
    view.rerender(<StyleDashboard style="restaurant" />)
  })
  await waitFor(() => expect(fx.snapshot).toHaveBeenCalledWith('account-1', expect.objectContaining({ limit: 20, offset: 0 })))
  expect(await screen.findByText('結合確認の予約')).toBeTruthy()
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  expect(screen.queryByRole('heading', { name: '予約台帳' })).toBeNull()
  fx.customers.mockClear()
  await act(async () => {
    window.history.replaceState(null, '', '/?tab=bookings&page=2')
    window.dispatchEvent(new PopStateEvent('popstate'))
    view.rerender(<StyleDashboard style="restaurant" />)
  })
  fireEvent.click(screen.getByRole('tab', { name: '予約済みのお客さま' }))
  await act(async () => {
    window.history.replaceState(null, '', fx.replace.mock.calls.at(-1)![0])
    window.dispatchEvent(new PopStateEvent('popstate'))
    view.rerender(<StyleDashboard style="restaurant" />)
  })
  await waitFor(() => expect(fx.customers).toHaveBeenCalledWith('account-1', expect.objectContaining({ offset: 0 })))
  flushListUrlState()
  expect(new URLSearchParams(window.location.search).has('page')).toBe(false)
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
})
