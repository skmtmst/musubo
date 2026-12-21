// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
})

const fixture = vi.hoisted(() => ({
  snapshot: vi.fn(),
  createTable: vi.fn(),
  deleteTable: vi.fn(),
  updateTable: vi.fn(),
  updateReservation: vi.fn(),
  stopTable: vi.fn(),
  saveTableLayout: vi.fn(),
}))
const floorApi = vi.hoisted(() => ({ floors: vi.fn(), createFloor: vi.fn() }))
const assignmentApi = vi.hoisted(() => ({
  getTables: vi.fn(),
  saveTables: vi.fn(),
  getTableAutomation: vi.fn(),
  saveTableAutomation: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, back() {} }),
  usePathname: () => '/restaurant-test/tables',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/lib/api/helpers/booking-assignment', () => ({ bookingAssignmentApi: assignmentApi }))
vi.mock('@/lib/api/helpers/reservation-board', () => ({ reservationBoardApi: floorApi }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-1', accounts: [{ id: 'account-1', name: '本店LINE' }] }),
}))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => 'owner',
  canManageRole: (r: string | null) => r === 'owner' || r === 'admin',
}))

import TablesPage from './tables'
import { at, reservation, snapshotOf as rawSnapshotOf } from '../booking-kit/test-data'

function snapshotOf(over: Record<string, unknown> = {}) {
  const snapshot = rawSnapshotOf(over)
  return {
    ...snapshot,
    tables: snapshot.tables.map((t) => ({ confirmation_revision: 1, ...t })),
    reservations: (snapshot.reservations as Array<Record<string, unknown>>).map((r) => ({ confirmation_revision: 1, ...r })),
  }
}

const upcoming = [
  reservation('r1', { customer_name: '見本 143', guest_count: 4, starts_at: at(1, 19), ends_at: at(1, 21), table_id: 't3' }),
]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
  assignmentApi.getTableAutomation.mockResolvedValue({ success: true, data: { enabled: true, version: 4 } })
  assignmentApi.saveTableAutomation.mockResolvedValue({ success: true, data: { enabled: false, version: 5 } })
  assignmentApi.getTables.mockResolvedValue({
    success: true,
    data: { method: 'balanced', balancePeriod: 'day', resources: [], version: 4, storageReady: true, effectiveMethod: 'balanced' },
  })
  floorApi.floors.mockResolvedValue({
    success: true,
    data: [{ id: 'floor-store-1', storeId: 'store-1', name: '1階', width: 500, height: 500, version: 1, outline: [], fixtures: [], tables: [] }],
  })
  fixture.snapshot.mockResolvedValue({ data: snapshotOf({ reservations: upcoming }) })
  for (const fn of [fixture.createTable, fixture.deleteTable, fixture.updateTable, fixture.updateReservation, fixture.stopTable, fixture.saveTableLayout]) {
    fn.mockReset().mockResolvedValue({ success: true })
  }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('座席・卓管理と席割り当て移動の二度押し防止・処理中スピナー', () => {
  it('卓停止の「予約を移して止める」（席の割り当て移動＋卓停止）を二度押ししても二重に記録されず、スピナー表示と失敗復帰が働く', async () => {
    let rejectStop!: (reason?: unknown) => void
    fixture.stopTable.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectStop = reject }),
    )

    render(<TablesPage />)
    await screen.findByText('T3 · 窓側4人卓')
    fireEvent.click(screen.getByRole('button', { name: 'T3・窓側4人卓のその他操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '停止' }))

    const dialog = screen.getByRole('dialog')
    const stopBtn = within(dialog).getByRole('button', { name: '予約を移して止める' })

    fireEvent.click(stopBtn)
    fireEvent.click(stopBtn)

    expect(fixture.stopTable).toHaveBeenCalledTimes(1)
    expect(fixture.stopTable).toHaveBeenCalledWith(
      'account-1',
      't3',
      expect.objectContaining({
        reservations: [{ id: 'r1', targetTableId: 't4', expectedRevision: 1 }],
      }),
    )
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: /予約を移して止める|処理中|処理しています/ }).getAttribute('aria-busy')).toBe('true')
    })

    await act(async () => {
      rejectStop(new Error('network'))
    })
    await waitFor(() => {
      const recovered = within(dialog).getByRole('button', { name: '予約を移して止める' }) as HTMLButtonElement
      const cancelBtn = within(dialog).getByRole('button', { name: 'キャンセル' }) as HTMLButtonElement
      expect(recovered.getAttribute('aria-busy')).not.toBe('true')
      expect(cancelBtn.disabled).toBe(false)
    })
  })

  it('自動配席の設定「変更を保存」と卓作成「卓を作る」を二度押ししても1回しか記録されず、処理中にスピナーが出る', async () => {
    let resolveAuto!: (value: unknown) => void
    assignmentApi.saveTableAutomation.mockImplementationOnce(
      () => new Promise((resolve) => { resolveAuto = resolve }),
    )

    render(<TablesPage />)
    fireEvent.click(await screen.findByRole('button', { name: '自動配席の設定' }))
    const autoDialog = screen.getByRole('dialog', { name: '自動配席の設定' })
    const toggle = await within(autoDialog).findByRole('switch', { name: '予約の卓を自動で決める' })
    fireEvent.click(toggle)

    const saveAutoBtn = within(autoDialog).getByRole('button', { name: '変更を保存' })
    fireEvent.click(saveAutoBtn)
    fireEvent.click(saveAutoBtn)

    expect(assignmentApi.saveTableAutomation).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(within(autoDialog).getByRole('button', { name: /変更を保存|保存しています/ }).getAttribute('aria-busy')).toBe('true')
    })

    await act(async () => {
      resolveAuto({ success: true, data: { enabled: false, version: 5 } })
    })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '自動配席の設定' })).toBeNull())

    let resolveCreate!: (value: unknown) => void
    fixture.createTable.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCreate = resolve }),
    )

    fireEvent.click(screen.getByRole('button', { name: '卓を作る' }))
    const createDialog = screen.getByRole('dialog', { name: '卓を作る' })
    fireEvent.change(within(createDialog).getByLabelText('卓番'), { target: { value: 'T9' } })
    fireEvent.change(within(createDialog).getByLabelText('表示名'), { target: { value: '新規卓' } })

    const createBtn = within(createDialog).getByRole('button', { name: '卓を作る' })
    fireEvent.click(createBtn)
    fireEvent.click(createBtn)

    expect(fixture.createTable).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(within(createDialog).getByRole('button', { name: /卓を作る|保存しています/ }).getAttribute('aria-busy')).toBe('true')
    })

    await act(async () => {
      resolveCreate({ success: true })
    })
  })
})
