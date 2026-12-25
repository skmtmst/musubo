import { describe, expect, it } from 'vitest'
import type { ReservationBoardEntry, RestaurantClosure } from '@line-crm/shared'
import {
  assignPaperLanes,
  collectResourcePaperBoxes,
  computePaperTimelinePlan,
  paperHourLabel,
  type PaperOpeningDay,
} from './reservation-board-paper'

const DAY = '2026-10-01' // 木曜 (weekday = 4)
const PREV = '2026-09-30'
const NEXT = '2026-10-02'

const at = (day: string, hm: string) => new Date(`${day}T${hm}:00+09:00`).toISOString()

const weekHours = (periods: Array<{ opensAt: string; closesAt: string }>): PaperOpeningDay[] =>
  Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods }))

const booking = (
  id: string,
  startsAt: string,
  endsAt: string,
  extra: Partial<ReservationBoardEntry> = {},
): ReservationBoardEntry =>
  ({
    id,
    kind: 'seats',
    version: 1,
    scopeId: 'store-1',
    startsAt,
    endsAt,
    status: 'confirmed',
    customerName: id,
    guestCount: 2,
    resourceIds: ['t1'],
    resourceLabel: 'T1',
    source: 'line',
    courseName: 'おまかせコース',
    note: null,
    dining: null,
    holdExpiresAt: null,
    ...extra,
  }) as ReservationBoardEntry

const closure = (
  id: string,
  extra: Partial<RestaurantClosure> = {},
): RestaurantClosure => ({
  id,
  storeId: 'store-1',
  name: '休み',
  startDate: DAY,
  endDate: DAY,
  allDay: false,
  startTime: '14:00',
  endTime: '16:00',
  kind: 'maintenance',
  memo: '空調点検',
  tableIds: ['t1'],
  notifyMedia: false,
  createdBy: null,
  createdByName: null,
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-01T00:00:00Z',
  version: 1,
  ...extra,
})

describe('予約の盤の紙で省略する時間帯の計算', () => {
  it('前夜から続く予約と夜通し予約がある日は、間の空き時間を1本の省略帯にまとめ、前日・翌の時刻表記を使う', () => {
    const plan = computePaperTimelinePlan({
      date: DAY,
      openingHours: weekHours([{ opensAt: '17:00', closesAt: '24:00' }]),
      entries: [
        booking('carried', at(PREV, '23:00'), at(DAY, '01:00')),
        booking('dinner', at(DAY, '18:30'), at(DAY, '20:30')),
        booking('overnight', at(DAY, '22:00'), at(NEXT, '01:30')),
        booking('dawn', at(NEXT, '01:00'), at(NEXT, '03:00')),
      ],
    })
    expect(plan.segments.map((s) => [paperHourLabel(s.from), paperHourLabel(s.to)])).toEqual([
      ['前日23:00', '1:00'],
      ['17:00', '翌3:00'],
    ])
    expect(plan.omitted.map((o) => o.label)).toEqual(['1:00〜17:00'])
    expect(plan.omittedSummary).toBe('1:00〜17:00 は予約がないため省略')
  })

  it('前夜に終わった前日分や翌日の明け方に離れた予約がある時は、省略帯の時刻にも前日・翌を付ける', () => {
    const plan = computePaperTimelinePlan({
      date: DAY,
      openingHours: weekHours([{ opensAt: '17:00', closesAt: '24:00' }]),
      entries: [
        booking('prev-only', at(PREV, '21:00'), at(PREV, '23:00')),
        booking('dawn-late', at(NEXT, '01:00'), at(NEXT, '03:00')),
      ],
    })
    expect(plan.omitted.map((o) => o.label)).toEqual(['前日23:00〜17:00', '翌0:00〜翌1:00'])
    expect(plan.omittedSummary).toBe('前日23:00〜17:00・翌0:00〜翌1:00 は予約がないため省略')
  })

  it('営業時間が日をまたぐ店は、深夜に予約が無くても閉店時刻まで省かず残す', () => {
    const plan = computePaperTimelinePlan({
      date: DAY,
      openingHours: weekHours([{ opensAt: '18:00', closesAt: '03:00' }]),
      entries: [booking('early', at(DAY, '18:30'), at(DAY, '20:00'))],
    })
    expect(plan.segments.map((s) => [paperHourLabel(s.from), paperHourLabel(s.to)])).toEqual([
      ['18:00', '翌3:00'],
    ])
    expect(plan.omitted).toEqual([])
    expect(plan.omittedSummary).toBeNull()
  })

  it('営業時間が昼と夜に分かれる店は、昼と夜を両方残し、予約が無い中休みだけを省略する', () => {
    const idleEmpty = computePaperTimelinePlan({
      date: DAY,
      openingHours: weekHours([
        { opensAt: '11:30', closesAt: '14:30' },
        { opensAt: '17:30', closesAt: '22:00' },
      ]),
      entries: [booking('dinner', at(DAY, '19:00'), at(DAY, '21:00'))],
    })
    expect(idleEmpty.segments.map((s) => [paperHourLabel(s.from), paperHourLabel(s.to)])).toEqual([
      ['11:00', '15:00'],
      ['17:00', '22:00'],
    ])
    expect(idleEmpty.omitted.map((o) => o.label)).toEqual(['15:00〜17:00'])

    const idleUsed = computePaperTimelinePlan({
      date: DAY,
      openingHours: weekHours([
        { opensAt: '11:30', closesAt: '14:30' },
        { opensAt: '17:30', closesAt: '22:00' },
      ]),
      entries: [
        booking('hold-idle', at(DAY, '15:00'), at(DAY, '16:30'), {
          status: 'pending',
          holdExpiresAt: '2099-01-01T00:00:00Z',
        }),
      ],
    })
    expect(idleUsed.omitted).toEqual([])
    expect(idleUsed.segments.map((s) => [paperHourLabel(s.from), paperHourLabel(s.to)])).toEqual([
      ['11:00', '22:00'],
    ])
  })

  it('営業時間が読めない時は、空き時間があっても一切省略しない', () => {
    const entries = [
      booking('carried', at(PREV, '23:00'), at(DAY, '01:00')),
      booking('dinner', at(DAY, '19:00'), at(DAY, '21:00')),
    ]
    for (const unreadable of [
      undefined,
      null,
      [],
      { hours: null, hoursStatus: 'unconfigured' as const },
      { hours: weekHours([{ opensAt: '17:00', closesAt: '23:00' }]), hoursStatus: 'unavailable' as const },
      { hours: weekHours([{ opensAt: '17:00', closesAt: '23:00' }]), googleStatus: 'expired' as const },
      weekHours([{ opensAt: 'invalid', closesAt: '23:00' }]),
    ]) {
      const plan = computePaperTimelinePlan({ date: DAY, openingHours: unreadable, entries })
      expect(plan.omitted).toEqual([])
      expect(plan.omittedSummary).toBeNull()
      expect(plan.segments).toHaveLength(1)
      expect([paperHourLabel(plan.from), paperHourLabel(plan.to)]).toEqual(['前日23:00', '23:00'])
    }
  })

  it('30分単位でない予約も前後の時間目盛りまで切り上げて残し、区間内の正確な位置を返す', () => {
    const plan = computePaperTimelinePlan({
      date: DAY,
      openingHours: weekHours([{ opensAt: '17:00', closesAt: '23:00' }]),
      entries: [booking('odd', at(DAY, '10:10'), at(DAY, '11:25'))],
    })
    expect(plan.segments.map((s) => [paperHourLabel(s.from), paperHourLabel(s.to)])).toEqual([
      ['10:00', '12:00'],
      ['17:00', '23:00'],
    ])
    expect(plan.omitted.map((o) => o.label)).toEqual(['12:00〜17:00'])
    const startPct = plan.positionPct(10 * 60 + 10)
    const endPct = plan.positionPct(11 * 60 + 25)
    expect(startPct).toBeGreaterThan(plan.segments[0].startPct)
    expect(endPct).toBeLessThan(plan.segments[0].endPct)
    expect(endPct).toBeGreaterThan(startPct)
  })

  it('営業時間の外で取消だけの時間帯は省略し、営業時間の中の取消は紙に残す', () => {
    const resource = { id: 't1', label: 'T1', active: true, capacity: 4 }
    const entries = [
      booking('carried', at(PREV, '23:00'), at(DAY, '01:00')),
      booking('off-cancelled', at(DAY, '12:00'), at(DAY, '14:00'), { status: 'cancelled' }),
      booking('in-cancelled', at(DAY, '18:00'), at(DAY, '20:00'), { status: 'cancelled' }),
    ]
    const plan = computePaperTimelinePlan({
      date: DAY,
      openingHours: weekHours([{ opensAt: '17:00', closesAt: '23:00' }]),
      entries,
    })
    expect(plan.omitted.map((o) => o.label)).toEqual(['1:00〜17:00'])
    const boxes = collectResourcePaperBoxes({
      date: DAY,
      kind: 'seats',
      resource,
      allResourceIds: ['t1'],
      rows: entries,
      plan,
      nowMs: Date.parse(`${DAY}T12:00:00+09:00`),
      warningOf: () => '',
    })
    expect(boxes.items.map((b) => [b.title, b.state])).toEqual([
      ['carried', 'confirmed'],
      ['in-cancelled', 'cancelled'],
    ])
  })

  it('営業時間の外でも休み（時間帯指定の休業・休憩・休み枠）がある時間は必ず残す', () => {
    const byClosure = computePaperTimelinePlan({
      date: DAY,
      openingHours: weekHours([{ opensAt: '17:00', closesAt: '23:00' }]),
      entries: [booking('morning', at(DAY, '09:00'), at(DAY, '10:00'))],
      closures: [closure('maint', { startTime: '14:00', endTime: '15:30' })],
    })
    expect(byClosure.segments.map((s) => [paperHourLabel(s.from), paperHourLabel(s.to)])).toEqual([
      ['9:00', '10:00'],
      ['14:00', '16:00'],
      ['17:00', '23:00'],
    ])
    expect(byClosure.omitted.map((o) => o.label)).toEqual(['10:00〜14:00', '16:00〜17:00'])

    const byBreak = computePaperTimelinePlan({
      date: DAY,
      openingHours: weekHours([{ opensAt: '17:00', closesAt: '23:00' }]),
      entries: [],
      breaks: { s1: [{ weekday: 4, start_time: '13:00', end_time: '14:00' }] },
    })
    expect(byBreak.segments.map((s) => [paperHourLabel(s.from), paperHourLabel(s.to)])).toEqual([
      ['13:00', '14:00'],
      ['17:00', '23:00'],
    ])
    expect(byBreak.omitted.map((o) => o.label)).toEqual(['14:00〜17:00'])

    const closedRow = booking('closed-slot', at(DAY, '12:00'), at(DAY, '13:00'), { status: 'closed' })
    const byClosedEntry = computePaperTimelinePlan({
      date: DAY,
      openingHours: weekHours([{ opensAt: '17:00', closesAt: '23:00' }]),
      entries: [closedRow],
    })
    expect(byClosedEntry.segments.map((s) => [paperHourLabel(s.from), paperHourLabel(s.to)])).toEqual([
      ['12:00', '13:00'],
      ['17:00', '23:00'],
    ])
    const closedBoxes = collectResourcePaperBoxes({
      date: DAY,
      kind: 'seats',
      resource: { id: 't1', label: 'T1', active: true, capacity: 4 },
      allResourceIds: ['t1'],
      rows: [closedRow],
      plan: byClosedEntry,
      nowMs: Date.parse(`${DAY}T12:00:00+09:00`),
      warningOf: () => '',
    })
    expect(closedBoxes.items.map((b) => [b.state, b.statusLabel])).toEqual([['closed', '休み']])
  })

  it('予約が0件の日でも営業時間は省かず、連続営業なら省略なし・二部営業なら中休みだけを省略する', () => {
    const single = computePaperTimelinePlan({
      date: DAY,
      openingHours: weekHours([{ opensAt: '17:00', closesAt: '23:00' }]),
      entries: [],
    })
    expect(single.omitted).toEqual([])
    expect(single.omittedSummary).toBeNull()
    expect(single.segments.map((s) => [paperHourLabel(s.from), paperHourLabel(s.to)])).toEqual([
      ['17:00', '23:00'],
    ])

    const split = computePaperTimelinePlan({
      date: DAY,
      openingHours: weekHours([
        { opensAt: '11:00', closesAt: '14:00' },
        { opensAt: '17:00', closesAt: '22:00' },
      ]),
      entries: [],
    })
    expect(split.omitted.map((o) => o.label)).toEqual(['14:00〜17:00'])
    expect(split.segments.map((s) => [paperHourLabel(s.from), paperHourLabel(s.to)])).toEqual([
      ['11:00', '14:00'],
      ['17:00', '22:00'],
    ])

    const closedDay = computePaperTimelinePlan({
      date: DAY,
      openingHours: weekHours([]),
      entries: [],
    })
    expect(closedDay.omitted).toEqual([])
    expect(closedDay.segments.map((s) => [paperHourLabel(s.from), paperHourLabel(s.to)])).toEqual([
      ['17:00', '23:00'],
    ])
  })

  it('同じ卓で重なる箱は別の段に分け、連続するだけの箱は1段に収める', () => {
    const packed = assignPaperLanes([
      { id: 'a', start: 18 * 60, end: 20 * 60 },
      { id: 'b', start: 19 * 60, end: 21 * 60 },
      { id: 'c', start: 20 * 60, end: 22 * 60 },
    ])
    expect(packed.laneCount).toBe(2)
    expect(packed.items.map((item) => [item.id, item.lane])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 0],
    ])
  })
})
