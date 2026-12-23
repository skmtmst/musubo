// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RestaurantReservation } from '@/lib/restaurant-test-api'

const calls = vi.hoisted(() => ({ openingHours: vi.fn(), reservationsDay: vi.fn() }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: calls }))
import { hasBookingPastMidnight, opensPastMidnight, overnightEntries, useOvernightRows } from './overnight-entries'

const row = (id: string, from: string, to: string, extra: Partial<RestaurantReservation> = {}) => ({
  id, store_id: 's', source: 'phone', customer_name: id, guest_count: 2, starts_at: `${from}:00+09:00`, ends_at: `${to}:00+09:00`,
  table_id: 't1', status: 'confirmed', customer_version: 1, ...extra,
}) as unknown as RestaurantReservation
const week = (opensAt: string, closesAt: string) => [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, periods: [{ opensAt, closesAt }] }))
const hours = (opensAt: string, closesAt: string) => ({ data: { hours: week(opensAt, closesAt) } })

beforeEach(() => { calls.openingHours.mockReset(); calls.reservationsDay.mockReset() })
afterEach(() => cleanup())

describe('0時をまたぐ営業の判定', () => {
  it.each([['17:00', '05:00', true], ['17:00', '23:00', false], ['17:00', '00:00', false], ['00:00', '00:00', true]])('%s〜%s は %s', (from, to, expected) => {
    expect(opensPastMidnight(week(from, to), '2026-10-31')).toBe(expected)
  })
  it('その曜日だけを見て、休みと未登録は「またがない」にする', () => {
    // 渡す日は土曜（weekday 6）
    expect(opensPastMidnight([{ weekday: 5, periods: [{ opensAt: '17:00', closesAt: '03:00' }] }, { weekday: 6, periods: [] }], '2026-10-31')).toBe(false)
    expect(opensPastMidnight(null, '2026-10-31')).toBe(false)
  })
  it('前の日から続く予約と取消の予約だけでは、夜通しの日と見なさない', () => {
    expect(hasBookingPastMidnight([row('a', '2026-10-31T23:00', '2026-11-01T01:00')], '2026-10-31')).toBe(true)
    expect(hasBookingPastMidnight([row('a', '2026-10-30T23:00', '2026-10-31T01:00')], '2026-10-31')).toBe(false)
    expect(hasBookingPastMidnight([row('a', '2026-10-31T23:00', '2026-11-01T01:00', { status: 'cancelled' })], '2026-10-31')).toBe(false)
  })
})

it('翌日の6時より前に始まる有効な予約だけを続ける', () => {
  const rows = [row('前夜', '2026-10-31T23:00', '2026-11-01T01:00'), row('0時', '2026-11-01T00:00', '2026-11-01T02:00'), row('5時半', '2026-11-01T05:30', '2026-11-01T06:30'),
    row('6時', '2026-11-01T06:00', '2026-11-01T07:00'), row('取消', '2026-11-01T01:00', '2026-11-01T02:00', { status: 'cancelled' })]
  expect(overnightEntries(rows, '2026-10-31').map((entry) => entry.id)).toEqual(['0時', '5時半'])
})

describe('翌日の予約の読み方', () => {
  const props = { accountId: 'a', storeId: 's', date: '2026-10-31', rows: [] as RestaurantReservation[], refreshKey: 1 }
  it('夜通し営業の日は、0時をまたぐ予約が無くても翌日を読む。月末でも翌月1日を読む', async () => {
    calls.openingHours.mockResolvedValue(hours('17:00', '05:00'))
    calls.reservationsDay.mockResolvedValue({ data: { reservations: [row('0時', '2026-11-01T00:30', '2026-11-01T02:00')] } })
    const { result, rerender } = renderHook((value) => useOvernightRows(value), { initialProps: props })
    await waitFor(() => expect(result.current.rows.map((item) => item.id)).toEqual(['0時']))
    expect(calls.reservationsDay).toHaveBeenCalledWith('a', 's', '2026-11-01')
    rerender({ ...props, refreshKey: 2 })
    await waitFor(() => expect(calls.reservationsDay).toHaveBeenCalledTimes(2))
    rerender({ ...props, date: '2026-11-05' })
    expect(result.current.rows).toEqual([])
  })
  it('0時までに閉まる店では翌日を読まない', async () => {
    calls.openingHours.mockResolvedValue(hours('17:00', '23:00'))
    const { result } = renderHook(() => useOvernightRows(props))
    await waitFor(() => expect(calls.openingHours).toHaveBeenCalled())
    await Promise.resolve()
    expect(calls.reservationsDay).not.toHaveBeenCalled()
    expect(result.current.rows).toEqual([])
  })
  it('営業時間が読めなくても、0時をまたぐ予約があれば翌日を読む', async () => {
    calls.openingHours.mockRejectedValue(new Error('x'))
    calls.reservationsDay.mockResolvedValue({ data: { reservations: [row('0時', '2026-11-01T00:30', '2026-11-01T02:00')] } })
    const rows = [row('夜', '2026-10-31T23:00', '2026-11-01T01:00')]
    const { result } = renderHook(() => useOvernightRows({ ...props, rows }))
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
  })
  it('翌日が読めない時は失敗を伝え、読み直して出せる', async () => {
    calls.openingHours.mockResolvedValue(hours('17:00', '05:00'))
    calls.reservationsDay.mockRejectedValueOnce(new Error('x')).mockResolvedValue({ data: { reservations: [row('0時', '2026-11-01T00:30', '2026-11-01T02:00')] } })
    const { result } = renderHook(() => useOvernightRows(props))
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect(result.current.rows).toEqual([])
    act(() => result.current.retry())
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    expect(result.current.failed).toBe(false)
  })
  it('営業時間は、読めるまで当日の読み直しに合わせて読み直す', async () => {
    calls.openingHours.mockRejectedValueOnce(new Error('x')).mockResolvedValue(hours('17:00', '05:00'))
    calls.reservationsDay.mockResolvedValue({ data: { reservations: [row('0時', '2026-11-01T00:30', '2026-11-01T02:00')] } })
    const { result, rerender } = renderHook((value) => useOvernightRows(value), { initialProps: props })
    await waitFor(() => expect(calls.openingHours).toHaveBeenCalledTimes(1))
    rerender({ ...props, refreshKey: 2 })
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    rerender({ ...props, refreshKey: 3 })
    expect(calls.openingHours).toHaveBeenCalledTimes(2)
  })
})
