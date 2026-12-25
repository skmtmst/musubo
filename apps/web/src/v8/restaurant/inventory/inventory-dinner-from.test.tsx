import { PERMISSION_LOCK_REASON, PERMISSION_LOCK_SUMMARY } from '@/components/shared/permission-lock'
// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 日付の見本を作る前に日本時間で固定し、待ち合わせのタイマーは動かす。
vi.hoisted(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
})

const fixture = vi.hoisted(() => ({
  snapshot: vi.fn(), inventoryDay: vi.fn(), openingHours: vi.fn(), saveOpeningHours: vi.fn(), saveScopedInventoryAllocation: vi.fn(),
  updateInventory: vi.fn(), generateInventory: vi.fn(), listIntakeAddresses: vi.fn(), issueIntakeAddress: vi.fn(),
  servicePeriodBoundary: vi.fn(), saveServicePeriodBoundary: vi.fn(),
}))
const fetchApi = vi.hoisted(() => vi.fn())
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))

vi.mock('@/lib/api/helpers/reservation-board', async importOriginal => { const original = await importOriginal<typeof import('@/lib/api/helpers/reservation-board')>(); return { ...original, reservationBoardApi: { ...original.reservationBoardApi, floors: vi.fn(async () => ({ success: true, data: [] })) } } })
vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, replace() {}, prefetch() {} }), usePathname: () => '/restaurant-test/inventory', useSearchParams: () => new URLSearchParams(window.location.search) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', accounts: [] }) }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => role.value, canManageRole: (r: string | null) => r === 'owner' || r === 'admin' }))
vi.mock('@/lib/api', async (load) => ({ ...(await load<typeof import('@/lib/api')>()), fetchApi }))

import { ApiError } from '@/lib/api'
import InventoryPage from './inventory'
import { snapshotOf, tables } from '../booking-kit/test-data'

const at = (dayOffset: number, hour: number, minute = 0) => {
  const today = new Date()
  today.setDate(today.getDate() + dayOffset)
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(today)
  return new Date(`${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+09:00`).toISOString()
}

const slot = (id: string, hour: number, occupied: string[], seats: number, over: Record<string, unknown> = {}) => ({
  id, store_id: 'store-1', starts_at: at(0, hour), slot_minutes: 30, total_capacity: 20, ota_capacity: 8, line_capacity: 6, walk_in_capacity: 6,
  reserved_count: seats, occupied_seats: seats, occupiedTableIds: occupied, freeSeats: 20 - seats, version: 3, allocationSource: 'legacy', updated_by_name: '見本 30', updated_at: at(0, 14, 2), ...over,
})
const days = [slot('s17', 17, ['pa'], 8), slot('s19', 19, ['pa', 't1', 't2', 't3', 't4'], 18, { ota_capacity: 6, line_capacity: 4, walk_in_capacity: 4 })]
const hours = Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: weekday === 1 ? [] : [{ opensAt: '17:00', closesAt: '22:00' }] }))
const channels = [
  { id: 'hp', code: 'hotpepper', name: 'Hot Pepper グルメ', todayCount: 9, lastReceivedAt: at(0, 18, 42), unreadableCount: 0, receiveMethod: 'email_forward', status: 'receiving', daysWithoutReceipt: 0 },
  { id: 'rt', code: 'retty', name: 'Retty', todayCount: 0, lastReceivedAt: at(-7, 12), unreadableCount: 0, receiveMethod: 'email_forward', status: 'not_receiving', daysWithoutReceipt: 7 },
  { id: 'manual', code: 'manual', name: '電話・LINE・店頭', todayCount: 4, lastReceivedAt: at(0, 17, 30), unreadableCount: 0, receiveMethod: 'manual', status: 'receiving', daysWithoutReceipt: 0 },
]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
  role.value = verifiedStaffRole('owner')
  fixture.snapshot.mockResolvedValue({ data: snapshotOf() })
  fixture.inventoryDay.mockResolvedValue({ data: days, allocation: { version: 3, standard: { otaCapacity: 8, lineCapacity: 6, walkInCapacity: 6 }, day: null, hoursStatus: 'open' } })
  fixture.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours, version: 4, updatedBy: 'mem-2', updatedAt: at(0, 14, 2) } })
  fixture.saveOpeningHours.mockResolvedValue({ success: true, data: { version: 5 } })
  fixture.servicePeriodBoundary.mockResolvedValue({ success: true, data: { storeId: 'store-1', dinnerFromMinute: null, defaultDinnerFromMinute: 900, revision: 0 } })
  fixture.saveServicePeriodBoundary.mockImplementation(async (_account: string, body: { dinnerFromMinute: number | null }) => ({ success: true, data: { storeId: 'store-1', dinnerFromMinute: body.dinnerFromMinute, defaultDinnerFromMinute: 900, revision: 1 } }))
  fixture.saveScopedInventoryAllocation.mockResolvedValue({ success: true, data: { version: 4 } })
  fixture.updateInventory.mockResolvedValue({ success: true })
  fixture.listIntakeAddresses.mockResolvedValue({ data: [{ id: 'ia', storeId: 'store-1', localPart: 'r', address: 'r-1@in.example.jp', status: 'active', createdAt: '', revokedAt: null }] })
  fetchApi.mockImplementation(async (path: string) => (path.includes('/channels')
    ? { success: true, data: channels }
    : { success: true, data: [{ id: 'mail-1', storeId: 'store-1', receivedAt: at(0, 18, 20), status: 'quarantined', reason: 'unprocessed:guest_count_invalid', mediaCode: 'tabelog', mediaName: '食べログ' }], total: 1 }))
})
afterEach(() => { delete document.documentElement.dataset.theme; cleanup(); vi.useRealTimers(); vi.clearAllMocks(); window.history.replaceState(null, '', '/') })


/** 営業時間のカードの「ディナーの始まり」（店ごとのランチ／ディナーの境目）。 */
describe('ディナーの始まり', () => {
  async function pick(label: string) {
    fireEvent.click(await screen.findByRole('button', { name: /^ディナーの始まり(?!の説明|を保存)/ }))
    fireEvent.click(within(await screen.findByRole('option', { name: label })).getByRole('button'))
  }
  it('保存が無い店は「決めない（15:00）」。17:30 を選ぶと下の帯から保存し、読んだ版を送る', async () => {
    render(<InventoryPage />)
    const field = await screen.findByRole('button', { name: /^ディナーの始まり(?!の説明|を保存)/ })
    expect(field.textContent).toContain('決めない（15:00）')
    expect(screen.queryByRole('button', { name: 'ディナーの始まりを保存' })).toBeNull()
    await pick('17:30')
    fireEvent.click(await screen.findByRole('button', { name: 'ディナーの始まりを保存' }))
    await waitFor(() => expect(fixture.saveServicePeriodBoundary).toHaveBeenCalledWith('account-1', { storeId: 'store-1', dinnerFromMinute: 1050, expectedRevision: 0 }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'ディナーの始まりを保存' })).toBeNull())
    expect(fixture.saveOpeningHours).not.toHaveBeenCalled()
  })
  it('保存してある時刻を読み戻し、「決めない」を選ぶと既定へ戻す（null を送る）', async () => {
    fixture.servicePeriodBoundary.mockResolvedValue({ success: true, data: { storeId: 'store-1', dinnerFromMinute: 1020, defaultDinnerFromMinute: 900, revision: 3 } })
    render(<InventoryPage />)
    expect((await screen.findByRole('button', { name: /^ディナーの始まり(?!の説明|を保存)/ })).textContent).toContain('17:00')
    await pick('決めない（15:00）')
    fireEvent.click(await screen.findByRole('button', { name: 'ディナーの始まりを保存' }))
    await waitFor(() => expect(fixture.saveServicePeriodBoundary).toHaveBeenCalledWith('account-1', { storeId: 'store-1', dinnerFromMinute: null, expectedRevision: 3 }))
  })
  it('キャンセルで選ぶ前に戻す', async () => {
    render(<InventoryPage />)
    await pick('18:00')
    fireEvent.click(await screen.findByRole('button', { name: 'キャンセル' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^ディナーの始まり(?!の説明|を保存)/ }).textContent).toContain('決めない（15:00）'))
    expect(fixture.saveServicePeriodBoundary).not.toHaveBeenCalled()
  })
  it('「？」に出し分けの説明がある', async () => {
    render(<InventoryPage />)
    await screen.findByRole('button', { name: /^ディナーの始まり(?!の説明|を保存)/ })
    fireEvent.click(screen.getByRole('button', { name: 'ディナーの始まりの説明' }))
    expect(await screen.findByText(/この時刻より前に始まる営業の部をランチ、以降をディナーとして、ランチ・ディナー専用のコースを出し分けます/)).toBeTruthy()
  })
  it.each([['staff', []], ['staff', ['/restaurant-test/inventory']], ['viewer', []]] as const)('%s（鍵 %j）は押せない灰色で理由の吹き出しを出し、保存を始めない', async (value, keys) => {
    role.value = verifiedStaffRole(value, [...keys])
    render(<InventoryPage />)
    const field = await screen.findByRole('button', { name: /^ディナーの始まり(?!の説明|を保存)/ })
    expect(field.getAttribute('aria-disabled') === 'true' || (field as HTMLButtonElement).disabled).toBe(true)
    const description = field.getAttribute('aria-describedby')
    const reason = value === 'viewer' ? PERMISSION_LOCK_REASON.viewer : PERMISSION_LOCK_REASON.manager
    expect(description && description.split(' ').map(id => document.getElementById(id)?.textContent ?? '').join(' ')).toContain(reason)
    fireEvent.click(field)
    expect(screen.queryByRole('option', { name: '17:30' })).toBeNull()
    expect(fixture.saveServicePeriodBoundary).not.toHaveBeenCalled()
  })
  it('既定時刻が欠けている場合でも NaN を出さず「決めない（15:00）」にそろえる', async () => {
    fixture.servicePeriodBoundary.mockResolvedValue({
      success: true,
      data: { storeId: 'store-1', dinnerFromMinute: null, defaultDinnerFromMinute: undefined as unknown as number, revision: 0 },
    })
    render(<InventoryPage />)
    const field = await screen.findByRole('button', { name: /^ディナーの始まり(?!の説明|を保存)/ })
    expect(field.textContent).toContain('決めない（15:00）')
    expect(field.textContent).not.toContain('NaN')
  })
  it('返事の形が合わない場合は欄を出さず、版なしの保存や NaN 表示を防ぐ', async () => {
    fixture.servicePeriodBoundary.mockResolvedValue({
      success: true,
      data: { items: [], total: 0 } as unknown as { storeId: string; dinnerFromMinute: number | null; defaultDinnerFromMinute: number; revision: number },
    })
    render(<InventoryPage />)
    await screen.findByText('営業日の基本配分')
    expect(screen.queryByRole('button', { name: /^ディナーの始まり(?!の説明|を保存)/ })).toBeNull()
    expect(document.body.textContent).not.toContain('NaN')
  })
})
