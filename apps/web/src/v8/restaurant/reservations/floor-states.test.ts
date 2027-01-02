import { describe, expect, it } from 'vitest'
import { seatBoardEntry } from '@line-crm/shared'
import type { RestaurantReservation, RestaurantTable } from '@/lib/restaurant-test-api'
import { INACTIVE_STATUSES } from './format'
import { coversInstant, ledgerFloorStates, occupiesDay } from './floor-states'

const jst = (text: string) => new Date(`${text}:00+09:00`).toISOString()
const DAY = new Date('2026-10-10T00:00:00+09:00')
const NOW = Date.parse('2026-10-10T12:00:00+09:00')
const table = (id: string, floor: string, over = {}) => ({ id, code: id, label: id, store_id: 's', max_capacity: 4, is_active: 1, floor_id: floor, join_group: null, ...over }) as unknown as RestaurantTable
/** 1階に6卓（A・Bは連結、Fは停止中）、2階に3卓。 */
const tables = [table('A', '1', { join_group: 'g' }), table('B', '1', { join_group: 'g' }), table('C', '1'), table('D', '1'), table('E', '1'), table('F', '1', { is_active: 0 }), table('G', '2'), table('H', '2'), table('I', '2')]
const row = (id: string, tableIds: string[], from: string, to: string, over = {}) => ({ id, store_id: 's', customer_name: `見本 ${id}`, guest_count: 2, status: 'confirmed', starts_at: jst(from), ends_at: jst(to), table_id: tableIds[0], table_ids_json: JSON.stringify(tableIds), departed_at: null, ...over }) as unknown as RestaurantReservation
const all = [
  row('連結で在席', ['A', 'B'], '2026-10-10T11:30', '2026-10-10T13:30', { status: 'visited' }),
  row('夜の予約', ['C'], '2026-10-10T18:00', '2026-10-10T20:00'),
  row('取り消し', ['D'], '2026-10-10T18:00', '2026-10-10T20:00', { status: 'cancelled' }),
  row('来なかった', ['D'], '2026-10-10T11:00', '2026-10-10T13:00', { status: 'no_show' }),
  row('退店済み', ['E'], '2026-10-10T10:00', '2026-10-10T11:30', { status: 'visited', departed_at: jst('2026-10-10T11:20') }),
  row('前の日から', ['G'], '2026-10-09T23:00', '2026-10-10T14:00', { status: 'seated' }),
  row('次の日へ', ['H'], '2026-10-10T22:00', '2026-10-11T02:00'),
]
const live = all.filter((item) => !INACTIVE_STATUSES.includes(item.status))
const states = (day = DAY, now = NOW, rows = live) => ledgerFloorStates(rows, tables, [], day, now)

describe('座席表の数', () => {
  it('複数の階・連結・停止中・取り消し・来なかった・日またぎを合わせて、盤・予約・卓の一覧と一致する', () => {
    const shown = states()
    const ids = (status: string) => Object.keys(shown).filter((id) => shown[id].status === status)
    // 盤に帯が出て、まだ終わっていない予約の卓
    const onBoard = live.filter((item) => occupiesDay(item, DAY) && !item.departed_at).flatMap((item) => seatBoardEntry(item as unknown as Record<string, unknown>).resourceIds)
    expect(Object.keys(shown).sort()).toEqual([...new Set(onBoard)].sort())
    const counts = { 在席: ids('active').length, 予約あり: ids('reserved').length, 空き: tables.filter((t) => t.is_active && !shown[t.id]).length, 停止中: tables.filter((t) => !t.is_active).length, 連結: tables.filter((t) => t.join_group).length }
    expect(counts).toEqual({ 在席: 3, 予約あり: 2, 空き: 3, 停止中: 1, 連結: 2 })
    expect(counts.在席 + counts.予約あり + counts.空き + counts.停止中).toBe(tables.length)
    expect(ids('active').sort()).toEqual(['A', 'B', 'G'])
  })
  it('前の日から続く予約は、予定の終わりを過ぎたら今日の予約に席を譲る', () => {
    const rows = [...live, row('今日の夜', ['G'], '2026-10-10T19:00', '2026-10-10T21:00')]
    expect(states(DAY, NOW, rows).G).toMatchObject({ status: 'active' })
    expect(states(DAY, Date.parse('2026-10-10T15:00:00+09:00'), rows).G).toMatchObject({ status: 'reserved', timeLabel: '19:00' })
  })
  it('次の日を開くと、明け方まで続く予約の卓を空きにせず、その日の予約があればそちらを先に見せる', () => {
    const next = new Date('2026-10-11T00:00:00+09:00')
    expect(states(next).H).toMatchObject({ status: 'reserved', timeLabel: '〜02:00' })
    const rows = [...live, row('次の日の昼', ['H'], '2026-10-11T12:00', '2026-10-11T14:00')]
    expect(states(next, NOW, rows).H).toMatchObject({ timeLabel: '12:00' })
  })
  it('0時をまたぐ予約も、その瞬間に席を使うかを日時で比べる', () => {
    expect(coversInstant(live.at(-1)!, Date.parse('2026-10-11T01:00:00+09:00'))).toBe(true)
    expect(coversInstant(live.at(-1)!, Date.parse('2026-10-11T02:00:00+09:00'))).toBe(false)
  })
})
