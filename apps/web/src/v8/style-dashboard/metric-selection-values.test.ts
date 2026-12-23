import { expect, it } from 'vitest'
import type { StyleSnapshot } from '@line-crm/shared'
import { metricOptions, selectedKpis } from './metric-selection'
import { kpisFor } from './adapter'
const snapshot: StyleSnapshot = { style: 'salon', from: '2026-10-20T15:00:00Z', to: '2026-10-21T15:00:00Z', timeZone: 'Asia/Tokyo', asOf: '2026-10-21T05:00:00Z', dateBasis: 'visit', range: 'today', metrics: { bookings: { value: 4, status: 'available', unit: '件', formula: '実予約' }, visits: { value: 0, status: 'available', unit: '人', formula: '来店の印' }, noShowRate: { value: null, status: 'insufficient_sample', unit: '%', formula: '無断/予約', denominator: 0 } }, previous: {}, items: [], newBookings: [], resultId: 'real' }
it('明示された順序と空配列を保ち、0・欠測・標本不足を混ぜない', () => {
  const chosen = selectedKpis('salon', snapshot, 'today', ['visits', 'pendingCount', 'noShowRate', 'bookings'])
  expect(chosen.map(kpi => [kpi.metricId, kpi.value])).toEqual([['visits', 0], ['pendingCount', null], ['noShowRate', null], ['bookings', 4]])
  expect(chosen[0]).toMatchObject({ unit: '人', help: '来店の印' })
  expect(chosen[1].detail).toBe('まだ取得できていません')
  expect(chosen[2].detail).toBe('数が少ないため出せません')
  expect(selectedKpis('salon', snapshot, 'today', [])).toEqual([])
})
it('既存カタログだけを候補にし、APIにない指名率を作らない', () => {
  const choices = metricOptions(kpisFor('salon', snapshot, 'today'), 'salon')
  expect(choices.some(item => item.id === 'designationRate')).toBe(false)
  expect(choices.find(item => item.id === 'visits')?.label).toBe('来店数')
  expect(metricOptions([], 'consult').find(item => item.id === 'visits')?.label).toBe('実施数')
})
it('飲食の数の帯の新着予約は期間に入った件数で、未取得・欠測を未確認の行の数で埋めない', () => {
  const restaurant: StyleSnapshot = { ...snapshot, style: 'restaurant', metrics: { ...snapshot.metrics, newBookings: { value: 9, status: 'available', unit: '件', formula: '予約が入った日が期間内の予約' } }, unconfirmedNewBookingsCount: 0 }
  const newKpi = (s: StyleSnapshot) => kpisFor('restaurant', s, 'today').find(kpi => kpi.id === 'new')
  expect(newKpi(restaurant)).toMatchObject({ value: 9, unit: '件', detail: '今日入った予約' })
  expect(newKpi({ ...restaurant, metrics: { ...restaurant.metrics, newBookings: { value: null, status: 'unconfigured', unit: '件', formula: '予約が入った日が期間内の予約' } } })).toMatchObject({ value: null, detail: '未設定です' })
  expect(newKpi({ ...restaurant, metrics: snapshot.metrics })).toMatchObject({ value: null, detail: '口から返っていません' })
})
