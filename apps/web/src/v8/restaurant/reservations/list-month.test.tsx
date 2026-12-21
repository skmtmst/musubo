// @vitest-environment happy-dom
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { seatBoardEntry } from '@line-crm/shared'
import ListView from './list'
import { reservation, tables } from '../booking-kit/test-data'
import { allBoardPages } from '@/lib/api/helpers/reservation-board'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account' }) }))
vi.mock('@/lib/api/helpers/reservation-board', () => ({
  reservationBoardApi: { floors: vi.fn().mockResolvedValue({ success: true, data: [] }) },
  allBoardPages: vi.fn(),
}))
afterEach(() => { cleanup(); verifiedStaffRole(null); vi.clearAllMocks() })
const rows = [reservation('one', { starts_at: '2026-12-05T09:00:00Z', ends_at: '2026-12-05T11:00:00Z' })]
const props = (): ComponentProps<typeof ListView> => ({
  view: 'month', rows: rows as never, total: 1, tables: tables as never, page: 1, period: 'all', status: 'all',
  busy: false, canWrite: false, canImport: false, day: new Date('2026-12-01T03:00:00Z'), storeId: 'store-1',
  onDay: vi.fn(), onView: vi.fn(), onPeriod: vi.fn(), onStatus: vi.fn(), onPage: vi.fn(), onImport: vi.fn(),
  onCreate: vi.fn(), onEdit: vi.fn(), onOpen: vi.fn(), onCancel: vi.fn(), onRestore: vi.fn(),
})
it('閲覧のみでも日別を読み、選んだ日の時間×卓へ移り、書込操作は呼ばない', async () => {
  verifiedStaffRole('viewer')
  vi.mocked(allBoardPages).mockResolvedValue(rows.map(row => seatBoardEntry(row)))
  const input = props()
  render(<ListView {...input} />)
  fireEvent.click(await screen.findByRole('button', { name: '2026-12-05・予約1件' }))
  const drawer = screen.getByRole('dialog')
  expect(within(drawer).getByText('見本 114')).toBeTruthy()
  fireEvent.click(within(drawer).getByRole('button', { name: 'この日の台帳を開く' }))
  expect(input.onDay).toHaveBeenCalledWith(new Date('2026-12-05T00:00:00+09:00'))
  expect(input.onView).toHaveBeenCalledWith('today')
  expect(input.onEdit).not.toHaveBeenCalled()
  expect(input.onCreate).not.toHaveBeenCalled()
  expect(input.onCancel).not.toHaveBeenCalled()
})
it('取得エラーは未取得として示し、再試行の成功時に日別を開ける', async () => {
  vi.mocked(allBoardPages).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(rows.map(row => seatBoardEntry(row)))
  render(<ListView {...props()} />)
  await screen.findByText('月の予約を読み込めませんでした')
  expect(screen.queryByRole('button', { name: /2026-12-05・予約/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /もう一度|読み直|再試行/ }))
  await screen.findByRole('button', { name: '2026-12-05・予約1件' })
  await waitFor(() => expect(screen.queryByText('月の予約を読み込めませんでした')).toBeNull())
})
