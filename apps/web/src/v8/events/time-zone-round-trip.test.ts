import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { generateBulkSlots } from '@/components/events/bulk-slot-generator'
import { formatSlotJp, jstHHMMToUtcIso, utcIsoToJstDate, utcIsoToJstHHMM } from '@/components/events/jst'
import { formatShortDateTimeLabel, parseDateTime } from '@/components/shared/date-time-field'
import { isoToLocalInput, localInputToIso } from './change-review-model'
import { formatJpDateTime, formatJpSlotRange } from './edit-format'
import { jstDay, jstShort, jstTime, jstToUtcIso } from './shared'

/*
 * 管理画面のイベントは、日時を日本時間で入れ、世界時で保存し、編集で日本時間へ戻す。
 * 端末の時間帯（ここではタイ・UTC+7）に左右されないことを、日をまたぐ 00:30 の回で見張る。
 * process.env.TZ の書き換えが効かない実行方式では、前提の試験が落ちて見逃しにならない。
 */
const DEVICE_TIME_ZONE = 'Asia/Bangkok'
const originalTimeZone = process.env.TZ
beforeAll(() => { process.env.TZ = DEVICE_TIME_ZONE })
afterAll(() => {
  if (originalTimeZone === undefined) delete process.env.TZ
  else process.env.TZ = originalTimeZone
})
// 年を出すかどうかが今日に左右されないよう、時計を 2026-12-11（日本時間）に止める。
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-11T03:00:00.000Z')) })
afterEach(() => { vi.useRealTimers() })

// 日本時間 2026-12-12（土）00:30〜01:30。世界時では前日 15:30〜16:30、タイでは前日 22:30〜23:30。
const STARTS_AT = '2026-12-11T15:30:00.000Z'
const ENDS_AT = '2026-12-11T16:30:00.000Z'

test('前提：端末はタイ（UTC+7）で動き、端末の時計で読むと日本の 00:30 が前日 22:30 になる', () => {
  expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(DEVICE_TIME_ZONE)
  expect(new Date(STARTS_AT).getTimezoneOffset()).toBe(-420)
  expect(new Date(STARTS_AT).getHours()).toBe(22)
})

describe('作る・枠を足す：日本時間の入力を世界時で保存する', () => {
  test('作成の日付と時刻（12/12 00:30〜01:30）は、前日 15:30〜16:30 の世界時で保存する', () => {
    expect(jstToUtcIso('2026-12-12', '00:30')).toBe(STARTS_AT)
    expect(jstToUtcIso('2026-12-12', '01:30')).toBe(ENDS_AT)
    expect(jstHHMMToUtcIso('2026-12-12', '00:30')).toBe(STARTS_AT)
  })

  test('まとめて作る枠も、選んだ曜日（土）の日本時間で作る', () => {
    const slots = generateBulkSlots({
      start_date: '2026-12-12', end_date: '2026-12-13', weekdays: [6],
      time_patterns: [{ start: '00:30', end: '01:30' }], capacity: 10,
    })
    expect(slots).toEqual([{ starts_at: STARTS_AT, ends_at: ENDS_AT, capacity: 10 }])
  })
})

describe('編集：保存値を日本時間の入力へ戻し、そのまま保存しても動かさない', () => {
  test('枠の編集窓は 12/12 と 00:30・01:30 に戻し、保存し直しても同じ世界時になる', () => {
    expect(utcIsoToJstDate(STARTS_AT)).toBe('2026-12-12')
    expect(utcIsoToJstHHMM(STARTS_AT)).toBe('00:30')
    expect(utcIsoToJstHHMM(ENDS_AT)).toBe('01:30')
    expect(jstHHMMToUtcIso(utcIsoToJstDate(STARTS_AT), utcIsoToJstHHMM(STARTS_AT))).toBe(STARTS_AT)
  })

  test('公開後の日時の入れ直しは 2026-12-12T00:30 に戻し、保存し直しても同じ世界時になる', () => {
    expect(isoToLocalInput(STARTS_AT)).toBe('2026-12-12T00:30')
    expect(localInputToIso('2026-12-12T00:30')).toBe(STARTS_AT)
    expect(localInputToIso(isoToLocalInput(ENDS_AT))).toBe(ENDS_AT)
  })

  test('日時の欄の見出しも、入れた日本時間の日付と曜日のまま出す', () => {
    const parsed = parseDateTime(isoToLocalInput(STARTS_AT))
    expect(parsed).not.toBeNull()
    expect(formatShortDateTimeLabel(parsed!)).toBe('12/12（土）00:30')
  })
})

describe('一覧・編集・申込者・プレビューの表示', () => {
  test('日本時間の 12/12（土）00:30 で出し、端末の前日 22:30 にしない', () => {
    expect(jstDay(STARTS_AT)).toBe('12/12（土）')
    expect(jstTime(STARTS_AT)).toBe('00:30')
    expect(jstShort(STARTS_AT)).toBe('12/12 00:30')
    expect(formatSlotJp(STARTS_AT, ENDS_AT)).toBe('12月12日(土) 00:30〜01:30')
    expect(formatJpDateTime(STARTS_AT)).toBe('12月12日 00:30')
    expect(formatJpSlotRange(STARTS_AT, ENDS_AT)).toBe('12月12日 00:30 〜 01:30')
  })
})
