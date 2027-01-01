import { describe, expect, it } from 'vitest'
import { STYLE_CONFIG, rangeFromParam, tabFromParam, viewFromParam } from './config'
import { rowMenuItems } from './parts'
import { restaurantRow } from './restaurant-today'
import { analyticsWindow, kpisFor, metricDelta, metricValue } from './adapter'
import type { RestaurantReservation } from '@/lib/restaurant-test-api'
import type { StyleSnapshot } from '@line-crm/shared'

const noop = { open: () => {}, visit: () => {}, line: () => {}, pay: () => {}, copy: () => {}, roster: () => {} }

describe('業種ダッシュボード（XBkC2）', () => {
  it('題はどの業種でもダッシュボード、1枚目のタブは業種ごとの名前', () => {
    expect(STYLE_CONFIG.restaurant.title).toBe('ダッシュボード')
    expect(STYLE_CONFIG.salon.title).toBe('ダッシュボード')
    expect(STYLE_CONFIG.consult.title).toBe('ダッシュボード')
    expect(STYLE_CONFIG.lesson.title).toBe('ダッシュボード')
    expect(Object.values(STYLE_CONFIG.restaurant.tabs)).toEqual(['席', '予約', '予約済みのお客さま', '分析'])
    expect(Object.values(STYLE_CONFIG.salon.tabs)).toEqual(['台帳', '予約', 'お客さま', '分析'])
    expect(Object.values(STYLE_CONFIG.consult.tabs)).toEqual(['面談', '結果待ち', '相談者', '分析'])
    expect(Object.values(STYLE_CONFIG.lesson.tabs)).toEqual(['クラス', '会員', '体験', '分析'])
  })

  it('URL の ?tab= ?view= ?range= は知らない値なら初期に戻す', () => {
    expect(tabFromParam('analytics')).toBe('analytics')
    expect(tabFromParam('なにか')).toBe('main')
    expect(viewFromParam('salon', 'floor')).toBe('board')
    expect(viewFromParam('restaurant', 'floor')).toBe('floor')
    expect(viewFromParam('restaurant', 'list')).toBe('list')
    expect(viewFromParam('restaurant', null)).toBe('board')
    expect(viewFromParam('restaurant', 'なにか')).toBe('board')
    expect(rangeFromParam('month')).toBe('month')
    expect(rangeFromParam('year')).toBe('today')
  })

  it('表示の指定も端末に覚えた表示も無いときの初期は、飲食・サロンは盤、面談・教室は一覧', () => {
    expect(STYLE_CONFIG.restaurant.defaultView).toBe('board')
    expect(STYLE_CONFIG.salon.defaultView).toBe('board')
    expect(STYLE_CONFIG.consult.defaultView).toBe('list')
    expect(STYLE_CONFIG.lesson.defaultView).toBe('list')
  })

  it('閲覧のみの行の「…」は「詳細を開く」だけ（押せない操作を置かない）', () => {
    for (const style of ['restaurant', 'salon', 'consult'] as const) {
      expect(rowMenuItems(style, { id: 'r', time: '10:00', name: 'A' }, false, noop).map((i) => i.id)).toEqual(['detail'])
    }
  })

  it('決済の操作は押せる形で置き、押すと決済の案内へ渡す（押せないボタンを置かない）', () => {
    let paid = ''
    const items = rowMenuItems('restaurant', { id: 'r', time: '10:00', name: 'A' }, true, { ...noop, pay: (row) => { paid = row.id } })
    const pay = items.find((i) => i.id === 'pay-link')
    expect(pay?.disabled).toBeFalsy()
    pay?.onSelect?.()
    expect(paid).toBe('r')
    expect(items.at(-1)?.tone).toBe('danger')
  })

  it('飲食の口が無いときの行：来店できる予約は［来店］、来店中は［退店］', () => {
    const base = { id: 'x', store_id: 's', store_name: '店', source: 'line', external_id: null, customer_name: '佐藤', customer_phone: null, line_uid: null, guest_count: 2, starts_at: '2026-10-15T09:00:00.000Z', ends_at: '2026-10-15T10:30:00.000Z', table_id: null, table_label: 'T3', course_id: null, course_name: null, status: 'confirmed', allergy_note: null, note: null, sync_direction: 'inbound_only' } as RestaurantReservation
    expect(restaurantRow(base)).toMatchObject({ reservationId: 'x', seat: 'T3', course: '席のみ', action: 'visit' })
    expect(restaurantRow({ ...base, status: 'visited' }).action).toBe('depart')
  })

  it('口の数：率は %、取れない数は「—」と理由（0 にしない）、無断率は下がると緑', () => {
    expect(metricValue({ value: 0.384, numerator: 46, denominator: 120, status: 'available', formula: '', unit: '' })).toMatchObject({ value: 38.4, unit: '%' })
    expect(metricValue({ value: null, status: 'insufficient_sample', formula: '', unit: '' })).toMatchObject({ value: null, reason: '数が少ないため出せません' })
    expect(metricValue({ value: 0, status: 'available', formula: '', unit: '件' })).toMatchObject({ value: 0 })
    const now = { value: 0.012, numerator: 3, denominator: 246, status: 'available' as const, formula: '', unit: '' }
    const prev = { ...now, value: 0.018 }
    expect(metricDelta(now, prev, true)).toEqual({ text: '−0.6pt', tone: 'up' })
    expect(metricDelta(now, { ...prev, value: null, status: 'unconfigured' })).toBeNull()
  })

  it('分析の 30日は選んだ日を最後の日にした [from, to)', () => {
    expect(analyticsWindow('2026-10-15', 30)).toEqual({ from: '2026-09-16', to: '2026-10-16' })
  })

  it('サロンは既存の5枠へ予約・対応待ち・次回予約率・呼び戻し待ち・無断率をつなぐ', () => {
    const snapshot: StyleSnapshot = {
      style: 'salon', asOf: '2026-10-21T01:00:00Z', timeZone: 'Asia/Tokyo',
      from: '2026-10-21T00:00:00+09:00', to: '2026-10-22T00:00:00+09:00', dateBasis: 'visit', range: 'today',
      metrics: {
        bookings: { value: 12, unit: '件', status: 'available', formula: '取消を除く予約' },
        estimatedRevenue: { value: 96800, unit: '円', status: 'available', formula: '料金×確定数' },
        recall: { value: 4, unit: '人', status: 'available', formula: '来店間隔を過ぎ次の予約がない人' },
        noShowRate: { value: 0.02, unit: '', numerator: 2, denominator: 100, status: 'available', formula: '過去30日の無断／対象予約' },
      }, previous: {}, items: [], newBookings: [], resultId: 'test',
    }
    const kpis = kpisFor('salon', snapshot, 'today')
    expect(kpis.map((item) => item.id)).toEqual(['today', 'waiting', 'rebook', 'recall', 'noshow'])
    expect(kpis[0].detail).toContain('96,800')
    expect(kpis[3]).toMatchObject({ value: 4, unit: '人', detail: '次の予約がない人' })
    expect(kpis[3].help).toContain(snapshot.metrics.recall.formula)
    expect(kpis[4]).toMatchObject({ value: 2, unit: '%' })
    expect(kpis[4].help).toContain(snapshot.metrics.noShowRate.formula)

    const unavailable = { ...snapshot, metrics: { ...snapshot.metrics, recall: { ...snapshot.metrics.recall, value: null, status: 'unconfigured' as const }, noShowRate: { ...snapshot.metrics.noShowRate, value: null, denominator: 0, status: 'insufficient_sample' as const } } }
    expect(kpisFor('salon', unavailable, 'today')[3]).toMatchObject({ value: null, detail: '未設定です' })
    expect(kpisFor('salon', unavailable, 'today')[4]).toMatchObject({ value: null, unit: '%', detail: '数が少ないため出せません' })
  })

  it('B28: サロンの対応待ちの補足は1152のマス（121px・9字）に切れずに入る', () => {
    const snapshot: StyleSnapshot = {
      style: 'salon', asOf: '2026-10-21T01:00:00Z', timeZone: 'Asia/Tokyo',
      from: '2026-10-21T00:00:00+09:00', to: '2026-10-22T00:00:00+09:00', dateBasis: 'visit', range: 'today',
      metrics: { attention: { value: 2, unit: '件', status: 'available', formula: '対応が必要な数' } },
      previous: {}, items: [], newBookings: [], resultId: 'test',
    }
    expect(kpisFor('salon', snapshot, 'today')[1]).toMatchObject({ id: 'waiting', detail: '承認待ち・来店未記録' })
  })
})
