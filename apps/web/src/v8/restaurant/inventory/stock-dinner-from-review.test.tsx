// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { snapshotOf } from '../booking-kit/test-data'
import type { RestaurantV8Context } from '../booking-kit/public/shell'
import StockBoard from './stock'

const state = vi.hoisted(() => ({ account: 'account-1', role: 'owner' as string | null, guide: null as null | { phase: string; stepKey: string } }))
vi.mock('@/v8/onboarding/public/guide-shared/index', async load => ({ ...(await load<typeof import('@/v8/onboarding/public/guide-shared/index')>()), useSharedGuide: () => (state.guide ? { guide: state.guide } : null) }))
const api = vi.hoisted(() => ({ servicePeriodBoundary: vi.fn(), saveServicePeriodBoundary: vi.fn(), snapshot: vi.fn(), openingHours: vi.fn(), inventoryDay: vi.fn(), saveOpeningHours: vi.fn(), saveScopedInventoryAllocation: vi.fn(), generateInventory: vi.fn(), updateInventory: vi.fn() }))
vi.mock('@/lib/api/helpers/reservation-board', async importOriginal => { const original = await importOriginal<typeof import('@/lib/api/helpers/reservation-board')>(); return { ...original, reservationBoardApi: { ...original.reservationBoardApi, floors: vi.fn(async () => ({ success: true, data: [] })) } } })
vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, replace() {}, prefetch() {} }), usePathname: () => '/restaurant-test/inventory', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: state.account, accounts: [] }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => state.role, canManageRole: (role: string | null) => role === 'owner' || role === 'admin' }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: api }))
vi.mock('@/lib/api', async (load) => ({ ...(await load<typeof import('@/lib/api')>()), fetchApi: vi.fn(async () => ({ success: true, data: [] })) }))

const week = () => Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [] }))
const hours = (version = 0) => ({ data: { storeId: 'store-1', hours: version ? week() : null, version } })
const pending = <T,>() => { let resolve!: (value: T) => void; let reject!: (reason: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const allocation = { id: 'slot-1', store_id: 'store-1', starts_at: '2026-11-01T10:00:00Z', slot_minutes: 30, total_capacity: 20, ota_capacity: 1, line_capacity: 0, walk_in_capacity: 0, reserved_count: 0, version: 1 }
function context(stopped = false): RestaurantV8Context {
  const data = snapshotOf()
  if (stopped) data.tables = data.tables.map(table => ({ ...table, is_active: 0 }))
  return { data, store: data.stores[0], selectedStoreId: 'store-1', tableDefinition: { accountId: state.account, snapshot: data }, busy: false, mutate: vi.fn(async (action) => { await action(); return true }), reload: vi.fn(async () => {}) }
}
const draw = (ctx = context()) => <StockBoard ctx={ctx} canEdit={state.role === 'owner' || state.role === 'admin'} tabs={null} />
const allocationState = { version: 0, standard: null, day: null, hoursStatus: 'open' }

const boundary = (storeId: string, dinnerFromMinute: number | null, revision = 1) => ({ success: true, data: { storeId, dinnerFromMinute, defaultDinnerFromMinute: 900, revision } })
const field = () => screen.getByRole('button', { name: /^ディナーの始まり(?!の説明|を保存)/ })
async function pick(label: string) {
  fireEvent.click(await screen.findByRole('button', { name: /^ディナーの始まり(?!の説明|を保存)/ }))
  fireEvent.click(within(await screen.findByRole('option', { name: label })).getByRole('button'))
}
beforeEach(() => {
  state.account = 'account-1'; state.role = verifiedStaffRole('owner'); state.guide = null
  api.inventoryDay.mockResolvedValue({ data: [], allocation: allocationState })
  api.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours: week().map(d => ({ ...d, periods: [{ opensAt: '17:00', closesAt: '22:00' }] })), version: 1 } })
  api.snapshot.mockResolvedValue({ data: snapshotOf() })
  api.generateInventory.mockResolvedValue({ success: true }); api.saveOpeningHours.mockResolvedValue(hours(2))
  api.saveScopedInventoryAllocation.mockResolvedValue({ success: true })
  api.servicePeriodBoundary.mockImplementation(async (_a: string, storeId: string) => boundary(storeId, storeId === 'store-1' ? 1050 : null, storeId === 'store-1' ? 1 : 0))
  api.saveServicePeriodBoundary.mockImplementation(async (_a: string, body: { storeId: string; dinnerFromMinute: number | null }) => boundary(body.storeId, body.dinnerFromMinute, 2))
})
afterEach(() => { cleanup(); vi.resetAllMocks(); verifiedStaffRole(null) })

describe('ディナーの始まり（レビュー追加2）', () => {
  it('店を切り替えたら前の店の値・入力を残さず、次の店の値を読むまで欄を出さない', async () => {
    const ctx = context(); const view = render(draw(ctx))
    await waitFor(() => expect(field().textContent).toContain('17:30'))
    await pick('18:00')
    const next = pending<ReturnType<typeof boundary>>()
    api.servicePeriodBoundary.mockReturnValueOnce(next.promise)
    view.rerender(draw({ ...ctx, store: { ...ctx.store!, id: 'store-2' }, selectedStoreId: 'store-2' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: /^ディナーの始まり(?!の説明|を保存)/ })).toBeNull())
    expect(screen.queryByRole('button', { name: 'ディナーの始まりを保存' })).toBeNull()
    await act(async () => next.resolve(boundary('store-2', null, 0)))
    await waitFor(() => expect(field().textContent).toContain('決めない（15:00）'))
  })
  it('営業時間と一緒に保存して営業時間が失敗したら、ディナーの始まりは保存しない', async () => {
    api.saveOpeningHours.mockRejectedValue(new Error('network'))
    const ctx = { ...context(), mutate: vi.fn(async (action: () => Promise<unknown>) => { try { await action(); return true } catch { return false } }) }
    render(draw(ctx))
    await waitFor(() => expect(field().textContent).toContain('17:30'))
    fireEvent.click(screen.getByRole('switch', { name: '月曜日に予約を受ける' }))
    await pick('18:00')
    fireEvent.click(await screen.findByRole('button', { name: '営業時間を保存' }))
    await waitFor(() => expect(api.saveOpeningHours).toHaveBeenCalledTimes(1))
    await act(async () => { await Promise.resolve() })
    expect(api.saveServicePeriodBoundary).not.toHaveBeenCalled()
  })
  it('ディナーの始まりだけ変えても下の帯の分の余白をとる', async () => {
    const { container } = render(draw())
    await waitFor(() => expect(field().textContent).toContain('17:30'))
    expect(container.querySelector('[data-has-footer]')).toBeNull()
    await pick('18:00')
    await waitFor(() => expect(container.querySelector('[data-has-footer]')).not.toBeNull())
  })
  it('はじめにやることの案内中でも、ディナーの始まりだけ変えたら［ディナーの始まりを保存］を出す', async () => {
    state.guide = { phase: 'active', stepKey: 'scenario' }
    render(draw())
    await waitFor(() => expect(field().textContent).toContain('17:30'))
    await pick('18:00')
    fireEvent.click(await screen.findByRole('button', { name: 'ディナーの始まりを保存' }))
    await waitFor(() => expect(api.saveServicePeriodBoundary).toHaveBeenCalledWith('account-1', { storeId: 'store-1', dinnerFromMinute: 1080, expectedRevision: 1 }))
  })
})
