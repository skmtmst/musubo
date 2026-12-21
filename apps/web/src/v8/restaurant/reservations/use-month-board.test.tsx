// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ReservationBoardEntry } from '@line-crm/shared'
import { useMonthBoard } from './use-month-board'
import { allBoardPages } from '@/lib/api/helpers/reservation-board'
vi.mock('@/lib/api/helpers/reservation-board', () => ({ allBoardPages: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks() })
const entries: ReservationBoardEntry[] = []
const props = { enabled: true, revision: 0, accountId: 'account', storeId: 'store', from: '2026-11-30T15:00:00Z', to: '2026-12-31T15:00:00Z', entries }

it('月の取得が途中なら全ページがそろうまで件数を出さず、同じ店舗と月で読む', async () => {
  let finish!: (rows: ReservationBoardEntry[]) => void
  vi.mocked(allBoardPages).mockReturnValue(new Promise(resolve => { finish = resolve }))
  const { result } = renderHook(() => useMonthBoard(props))
  expect(result.current.ready).toBe(false)
  const rows = Array.from({ length: 501 }, (_, i) => ({ id: String(i) } as ReservationBoardEntry))
  await act(async () => finish(rows))
  expect(result.current.entries).toHaveLength(501)
  expect(result.current.ready).toBe(true)
  expect(allBoardPages).toHaveBeenCalledWith('seats', 'account', props.from, props.to, 'store')
})

it('取得失敗は0件と扱わず、読み直して回復する', async () => {
  vi.mocked(allBoardPages).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([])
  const { result } = renderHook(() => useMonthBoard(props))
  await waitFor(() => expect(result.current.error).toBeInstanceOf(Error))
  expect(result.current.ready).toBe(false)
  act(() => result.current.reload())
  await waitFor(() => expect(result.current.ready).toBe(true))
  expect(result.current.error).toBeNull()
})

it('店舗・アカウント・月を変えたとき、先に頼んだ古い応答を引き継がない', async () => {
  const pending: Array<(rows: ReservationBoardEntry[]) => void> = []
  vi.mocked(allBoardPages).mockImplementation(() => new Promise(resolve => { pending.push(resolve) }))
  const { result, rerender } = renderHook(next => useMonthBoard(next), { initialProps: props })
  rerender({ ...props, accountId: 'other', storeId: 'other-store', from: '2027-01-01T00:00:00Z' })
  await act(async () => pending[0]([{ id: 'old' } as ReservationBoardEntry]))
  expect(result.current.ready).toBe(false)
  await act(async () => pending[1]([{ id: 'new' } as ReservationBoardEntry]))
  expect(result.current.entries[0].id).toBe('new')
})

it('一覧表示では月の追加取得をしない', () => {
  renderHook(() => useMonthBoard({ ...props, enabled: false }))
  expect(allBoardPages).not.toHaveBeenCalled()
})

it('保存の更新番号で取り直す間は古い件数を使わず、現在の応答だけを採用する', async () => {
  const pending: Array<(rows: ReservationBoardEntry[]) => void> = []
  vi.mocked(allBoardPages).mockImplementation(() => new Promise(resolve => { pending.push(resolve) }))
  const { result, rerender } = renderHook(next => useMonthBoard(next), { initialProps: props })
  await act(async () => pending[0]([{ id: 'old' } as ReservationBoardEntry]))
  expect(result.current.ready).toBe(true)
  rerender({ ...props, revision: 1, entries: [...entries] })
  expect(result.current.ready).toBe(false)
  expect(result.current.entries).toEqual([])
  await act(async () => pending[1]([{ id: 'current' } as ReservationBoardEntry]))
  expect(result.current.entries[0].id).toBe('current')
})

it('同じ月を繰り返し再描画しても全件の取得は1回に保つ', async () => {
  vi.mocked(allBoardPages).mockResolvedValue([])
  const { result, rerender } = renderHook(next => useMonthBoard(next), { initialProps: props })
  await waitFor(() => expect(result.current.ready).toBe(true))
  for (let i = 0; i < 5; i++) {
    await act(async () => rerender({ ...props, entries: [] }))
  }
  expect(allBoardPages).toHaveBeenCalledTimes(1)
})
