// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-21T12:00:00+09:00'))
})

const fixture = vi.hoisted(() => ({
  snapshot: vi.fn(),
  inventoryDay: vi.fn(),
  openingHours: vi.fn(),
  saveOpeningHours: vi.fn(),
  saveScopedInventoryAllocation: vi.fn(),
  updateInventory: vi.fn(),
  generateInventory: vi.fn(),
  listIntakeAddresses: vi.fn(),
  issueIntakeAddress: vi.fn(),
}))
const fetchApi = vi.hoisted(() => vi.fn())
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))

vi.mock('@/lib/api/helpers/reservation-board', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/api/helpers/reservation-board')>()
  return {
    ...original,
    reservationBoardApi: { ...original.reservationBoardApi, floors: vi.fn(async () => ({ success: true, data: [] })) },
  }
})
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
  usePathname: () => '/restaurant-test/inventory',
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', accounts: [] }) }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => role.value, canManageRole: () => true }))
vi.mock('@/lib/api', async (load) => ({ ...(await load<typeof import('@/lib/api')>()), fetchApi }))

import InventoryPage from './inventory'
import { snapshotOf } from '../booking-kit/test-data'

const shedTables = [
  { id: 'tb-1', store_id: 'store-1', code: '1', label: 'テーブル1', seat_type: 'table', min_capacity: 1, max_capacity: 2, floor_x: 0, floor_y: 0, join_group: null, is_active: 1 },
  { id: 'tb-2', store_id: 'store-1', code: '2', label: 'テーブル2', seat_type: 'table', min_capacity: 1, max_capacity: 2, floor_x: 1, floor_y: 0, join_group: null, is_active: 1 },
  { id: 'tb-3', store_id: 'store-1', code: '3', label: 'テーブル3', seat_type: 'table', min_capacity: 2, max_capacity: 5, floor_x: 2, floor_y: 0, join_group: null, is_active: 1 },
  { id: 'tb-4', store_id: 'store-1', code: '4', label: 'テーブル4', seat_type: 'table', min_capacity: 2, max_capacity: 4, floor_x: 0, floor_y: 1, join_group: null, is_active: 1 },
  { id: 'tb-5', store_id: 'store-1', code: '5', label: 'テーブル5', seat_type: 'table', min_capacity: 1, max_capacity: 2, floor_x: 1, floor_y: 1, join_group: null, is_active: 1 },
  { id: 'tb-6', store_id: 'store-1', code: '6', label: 'テーブル6', seat_type: 'table', min_capacity: 1, max_capacity: 2, floor_x: 2, floor_y: 1, join_group: null, is_active: 1 },
  { id: 'tb-7', store_id: 'store-1', code: '7', label: 'テーブル7', seat_type: 'table', min_capacity: 1, max_capacity: 2, floor_x: 0, floor_y: 2, join_group: null, is_active: 1 },
  { id: 'tb-8', store_id: 'store-1', code: '8', label: 'テーブル8', seat_type: 'table', min_capacity: 1, max_capacity: 1, floor_x: 1, floor_y: 2, join_group: null, is_active: 1 },
  { id: 'tb-10', store_id: 'store-1', code: '10', label: 'テラス10', seat_type: 'terrace', min_capacity: 1, max_capacity: 2, floor_x: 2, floor_y: 2, join_group: null, is_active: 1 },
  { id: 'tb-11', store_id: 'store-1', code: '11', label: 'テラス11', seat_type: 'terrace', min_capacity: 1, max_capacity: 2, floor_x: 0, floor_y: 3, join_group: null, is_active: 1 },
  { id: 'tb-12', store_id: 'store-1', code: '12', label: 'テラス12', seat_type: 'terrace', min_capacity: 1, max_capacity: 1, floor_x: 1, floor_y: 3, join_group: null, is_active: 1 },
  { id: 'tb-13', store_id: 'store-1', code: '13', label: 'テラス13', seat_type: 'terrace', min_capacity: 1, max_capacity: 1, floor_x: 2, floor_y: 3, join_group: null, is_active: 1 },
  { id: 'tb-14', store_id: 'store-1', code: '14', label: 'カウンター14', seat_type: 'counter', min_capacity: 1, max_capacity: 1, floor_x: 0, floor_y: 4, join_group: null, is_active: 1 },
  { id: 'tb-16', store_id: 'store-1', code: '16', label: 'カウンター16', seat_type: 'counter', min_capacity: 1, max_capacity: 1, floor_x: 1, floor_y: 4, join_group: null, is_active: 1 },
  { id: 'tb-17', store_id: 'store-1', code: '17', label: 'カウンター17', seat_type: 'counter', min_capacity: 1, max_capacity: 1, floor_x: 2, floor_y: 4, join_group: null, is_active: 1 },
  { id: 'tb-18', store_id: 'store-1', code: '18', label: 'カウンター18', seat_type: 'counter', min_capacity: 1, max_capacity: 1, floor_x: 0, floor_y: 5, join_group: null, is_active: 1 },
  { id: 'tb-stop', store_id: 'store-1', code: '9912091', label: '停止卓', seat_type: 'table', min_capacity: 1, max_capacity: 2, floor_x: 1, floor_y: 5, join_group: null, is_active: 0 },
]

const hours = Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '11:00', closesAt: '22:00' }] }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-21T12:00:00+09:00'))
  role.value = verifiedStaffRole('owner')
  fixture.snapshot.mockResolvedValue({ data: snapshotOf({ tables: shedTables }) })
  fixture.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours, version: 1 } })
  fetchApi.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  verifiedStaffRole(null)
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('#5 時間帯の右パネル：空き卓数と合計定員の集計', () => {
  it('複数の卓が空いている時間帯は1卓（テーブル3 5名）だけにせず、受付中の空き卓数と合計定員を表示し、一部貸切で閉じた卓も差し引く', async () => {
    fixture.inventoryDay.mockResolvedValue({
      data: [
        {
          id: 's1100',
          store_id: 'store-1',
          starts_at: '2026-12-21T11:00:00+09:00',
          slot_minutes: 30,
          total_capacity: 30,
          ota_capacity: 0,
          line_capacity: 10,
          walk_in_capacity: 0,
          reserved_count: 0,
          occupied_seats: 0,
          occupiedTableIds: [],
          closedTableIds: [],
          freeSeats: 30,
          version: 1,
          allocationSource: 'standard',
        },
        {
          id: 's1800',
          store_id: 'store-1',
          starts_at: '2026-12-21T18:00:00+09:00',
          slot_minutes: 30,
          total_capacity: 30,
          ota_capacity: 0,
          line_capacity: 10,
          walk_in_capacity: 0,
          reserved_count: 5,
          occupied_seats: 5,
          occupiedTableIds: ['tb-3'],
          closedTableIds: ['tb-4'],
          freeSeats: 21,
          version: 1,
          allocationSource: 'standard',
        },
        {
          id: 's2030',
          store_id: 'store-1',
          starts_at: '2026-12-21T20:30:00+09:00',
          slot_minutes: 30,
          total_capacity: 30,
          ota_capacity: 0,
          line_capacity: 10,
          walk_in_capacity: 0,
          reserved_count: 25,
          occupied_seats: 25,
          occupiedTableIds: shedTables.filter((t) => t.is_active && t.id !== 'tb-3').map((t) => t.id),
          closedTableIds: [],
          freeSeats: 5,
          version: 1,
          allocationSource: 'standard',
        },
      ],
      allocation: { version: 1, standard: { otaCapacity: 0, lineCapacity: 10, walkInCapacity: 0 }, day: null, hoursStatus: 'open' },
    })

    render(<InventoryPage />)
    // 初期選択はいちばん混む 20:30（空きが1卓 tb-3 5名だけ）
    await screen.findByText('20:30 の卓')
    const aside = screen.getByLabelText('この時間帯の卓を見る')
    expect(within(aside).getByText('空き：3（テーブル3 5名）')).toBeTruthy()
    expect(within(aside).getByText('20:30 に空いている卓の定員は 5名です')).toBeTruthy()

    // 11:00（予約0件・全16卓30名空き）を選ぶと、16卓・計30名になる
    fireEvent.click(screen.getByRole('button', { name: '11:00' }))
    await screen.findByText('11:00 の卓')
    expect(within(aside).getByText('空き：16卓・計30名')).toBeTruthy()
    expect(within(aside).getByText('11:00 に空いている卓の定員は 計30名です')).toBeTruthy()
    expect(within(aside).queryByText('空き：3（テーブル3 5名）')).toBeNull()

    // 18:00（tb-3=5名が予約、tb-4=4名が貸切閉鎖）を選ぶと、残り14卓・計21名になる
    fireEvent.click(screen.getByRole('button', { name: '18:00' }))
    await screen.findByText('18:00 の卓')
    expect(within(aside).getByText('空き：14卓・計21名')).toBeTruthy()
    expect(within(aside).getByText('18:00 に空いている卓の定員は 計21名です')).toBeTruthy()
  })

  it('INV-2 空きが1卓だけでも未配席の予約があるときは左の在庫表と同じ定義で残席を出し、5名そのまま空いているようには案内しない', async () => {
    fixture.inventoryDay.mockResolvedValue({
      data: [
        {
          id: 's2030-unassigned',
          store_id: 'store-1',
          starts_at: '2026-12-21T20:30:00+09:00',
          slot_minutes: 30,
          total_capacity: 30,
          ota_capacity: 0,
          line_capacity: 10,
          walk_in_capacity: 0,
          reserved_count: 27,
          occupied_seats: 25,
          unassigned_guests: 2,
          occupiedTableIds: shedTables.filter((t) => t.is_active && t.id !== 'tb-3').map((t) => t.id),
          closedTableIds: [],
          freeSeats: 3,
          version: 1,
          allocationSource: 'standard',
        },
      ],
      allocation: { version: 1, standard: { otaCapacity: 0, lineCapacity: 10, walkInCapacity: 0 }, day: null, hoursStatus: 'open' },
    })

    render(<InventoryPage />)
    await screen.findByText('20:30 の卓')

    // 左の在庫表は 3席
    const row = screen.getByRole('button', { name: '20:30' }).closest('tr') as HTMLElement
    expect(within(row).getByText('3席')).toBeTruthy()

    // 右パネルも未配席2名を差し引いた残り3名を明示し、「定員は 5名です」だけで終わらせない
    const aside = screen.getByLabelText('この時間帯の卓を見る')
    expect(within(aside).getByText('空き：3（テーブル3 5名）・残り3名')).toBeTruthy()
    expect(within(aside).getByText('20:30 に空いている卓の定員は 5名（未配席を除くと残り 3名）です')).toBeTruthy()
    expect(within(aside).queryByText('20:30 に空いている卓の定員は 5名です')).toBeNull()
  })
})
