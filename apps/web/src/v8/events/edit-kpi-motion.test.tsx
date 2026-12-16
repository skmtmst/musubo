// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EVENT_DEFAULT_DRAFT } from '@/components/events/event-draft-shared'
import { KpiValueMotionProvider } from '@/components/shared/kpi-value-motion'

vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(), useSearchParams: () => new URLSearchParams('id=event-a') }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a', selectedAccount: { id: 'a', name: '見本の店' }, accounts: [{ id: 'a', name: '見本の店' }] }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/v8/booking-payments/public/menu-payment/index', () => ({ PaymentSideCard: () => null, PaymentUnconnectedSideCard: () => null }))
vi.mock('./edit-form', () => ({ default: () => null }))
vi.mock('@/lib/api', async original => ({ ...await original<typeof import('@/lib/api')>(), eventsApi: {
  getEvent: async () => ({ ...EVENT_DEFAULT_DRAFT, id: 'event-a', name: '体験イベント', lifecycle_status: 'draft', version: 1 }),
  listSlots: async () => ({ items: [] }),
  getBookingSummary: async () => ({ confirmed: 1, confirmedSeats: 2, totalCapacity: 10, requested: 3, waitlist: 4, cancelled: 5 }),
} }))
import EventEdit from './edit'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(window, 'matchMedia').mockReturnValue(Object.assign(new EventTarget(), { matches: false }) as MediaQueryList)
  vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete')
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => window.setTimeout(() => callback(0), 16))
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(handle => window.clearTimeout(handle))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

it('予約と定員は最初から一つの分数を出し、隣の件数だけを回す', async () => {
  const { container } = render(<KpiValueMotionProvider scope="a"><EventEdit /></KpiValueMotionProvider>)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  const cards = Array.from(container.querySelectorAll('[data-kpi-label]')).map(label => label.parentElement!.parentElement!)
  const fraction = cards.find(card => card.textContent?.includes('予約 / 定員'))!
  const requested = cards.find(card => card.textContent?.includes('承認待ち'))!
  expect(fraction.querySelector('[data-kpi-number]')?.textContent).toBe('2 / 10')
  expect(fraction.querySelector('[data-kpi-roll]')).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(17) })
  expect(requested.querySelector('[data-kpi-roll]')).not.toBeNull()
  expect(fraction.querySelector('[data-kpi-roll]')).toBeNull()
  expect(fraction.querySelector('[data-kpi-number]')?.textContent).toBe('2 / 10')
  await act(async () => { await vi.advanceTimersByTimeAsync(700) })
  expect(fraction.querySelector('[data-kpi-roll]')).toBeNull()
  expect(requested.querySelector('[data-kpi-roll]')).toBeNull()
  expect(fraction.querySelector('[data-kpi-number]')?.textContent).toBe('2 / 10')
})
