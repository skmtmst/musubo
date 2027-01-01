import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { formatDate, formatFriendCreatedAt, upcomingBookingHref } from './friend-info-model'

/*
 * 受信箱の顧客欄の日時は、見る人の端末の時間帯ではなく日本時間で出す。
 * 端末をタイ（UTC+7）にして、日本の 12月12日 00:30 が前日 22:30 に化けないことを確かめる。
 * process.env.TZ の書き換えが効かない実行方式では、前提の試験が落ちて見逃しにならない。
 */
const DEVICE_TIME_ZONE = 'Asia/Bangkok'
const originalTimeZone = process.env.TZ
beforeAll(() => { process.env.TZ = DEVICE_TIME_ZONE })
afterAll(() => {
  if (originalTimeZone === undefined) delete process.env.TZ
  else process.env.TZ = originalTimeZone
})

test('前提：端末はタイ（UTC+7）で動き、端末の時計で読むと日本の 00:30 が前日 22:30 になる', () => {
  expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(DEVICE_TIME_ZONE)
  expect(new Date('2026-12-11T15:30:00.000Z').getTimezoneOffset()).toBe(-420)
  expect(new Date('2026-12-11T15:30:00.000Z').getHours()).toBe(22)
})

describe('次回予約・次の自動配信・フォーム回答の日時', () => {
  test.each([
    ['イベント・予約・個別相談の開始（世界時）', '2026-12-11T15:30:00.000Z'],
    ['自動配信の予定（日本時間のオフセット付き）', '2026-12-12T00:30:00.000+09:00'],
    ['古いフォーム回答（SQLite の世界時・オフセットなし）', '2026-12-11 15:30:00'],
  ])('%sを日本時間の 2026/12/12 00:30 で出す', (_label, value) => {
    expect(formatDate(value)).toBe('2026/12/12 00:30')
  })

  test('日本時間で年が変わる時刻は、新しい年の日付で出す', () => {
    expect(formatDate('2026-12-31T15:30:00.000Z')).toBe('2027/01/01 00:30')
  })

  test('値が無い・読めないときは「-」にし、NaN を出さない', () => {
    expect(formatDate(null)).toBe('-')
    expect(formatDate('')).toBe('-')
    expect(formatDate('not-a-date')).toBe('-')
  })
})

describe('友だちの追加日', () => {
  test('古い値（友だちの表の既定値＝オフセットの無い日本時間）は、日本の端末で直す前に出ていた時刻のまま出す', () => {
    expect(formatFriendCreatedAt('2026-12-12T00:30:00.156')).toBe('2026/12/12 00:30')
    expect(formatFriendCreatedAt('2026-12-12 00:30:00')).toBe('2026/12/12 00:30')
  })

  test('新しい値（日本時間のオフセット付き・世界時）は同じ瞬間として日本時間で出す', () => {
    expect(formatFriendCreatedAt('2026-12-12T00:30:00.156+09:00')).toBe('2026/12/12 00:30')
    expect(formatFriendCreatedAt('2026-12-11T15:30:00.156Z')).toBe('2026/12/12 00:30')
  })

  test('値が無い・読めないときは「-」', () => {
    expect(formatFriendCreatedAt(null)).toBe('-')
    expect(formatFriendCreatedAt('not-a-date')).toBe('-')
  })
})

describe('次回予約の行き先', () => {
  const next = (kind: 'booking' | 'event_booking' | 'meet_consultation' | 'restaurant_reservation') => ({
    kind, id: 'next-1', title: '予定', startsAt: '2026-12-11T15:30:00.000Z', status: 'confirmed',
  })

  test('飲食店の席の予約は、日本時間でその日の予約台帳を開いて1件を出す', () => {
    expect(upcomingBookingHref(next('restaurant_reservation'), 'friend-1')).toBe('/restaurant-test/reservations?date=2026-12-12&id=next-1')
  })

  test('ほかの予定の行き先は変えない', () => {
    expect(upcomingBookingHref(next('booking'), 'friend-1')).toBe('/booking/bookings/detail?id=next-1')
    expect(upcomingBookingHref(next('event_booking'), 'friend-1')).toBe('/events/bookings?id=next-1')
    expect(upcomingBookingHref(next('meet_consultation'), 'friend-1')).toBe('/friends/detail?id=friend-1')
  })
})
