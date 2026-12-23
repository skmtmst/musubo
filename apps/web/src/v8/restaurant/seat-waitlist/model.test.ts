import { describe, expect, it } from 'vitest'
import type { SeatWaitlistEntry } from '@/lib/restaurant-test-api'
import { countSeatWaitlist, desiredTimeText, filterSeatWaitlist, ledgerDayHref, matchesSeatWaitlistSearch, describeSeatWaitlistStatus, seatWaitlistHref, sortSeatWaitlist } from './model'

const now = new Date('2026-10-01T05:00:00Z') // 日本時間 10/01 14:00
const entry = (id: string, status: SeatWaitlistEntry['status'], startsAt: string, extra: Partial<SeatWaitlistEntry> = {}): SeatWaitlistEntry => ({
  id, store_id: 'store-1', starts_at: startsAt, guest_count: 2, customer_name: `見本 ${id}`, status, hold_minutes: 30,
  table_id: null, invited_at: null, hold_expires_at: null, notified_at: null, created_at: '2026-10-01T00:00:00Z', confirmation_revision: 1, ...extra,
})

describe('キャンセル待ちの状態の札', () => {
  it('待っています・知らせた（返事の期限）・予約になった・期限切れを色の違う札にする', () => {
    expect(describeSeatWaitlistStatus(entry('a', 'waiting', '2026-10-01T10:00:00Z'))).toEqual({ label: '待っています', tone: 'neutral' })
    expect(describeSeatWaitlistStatus(entry('b', 'invited', '2026-10-01T10:30:00Z', { hold_expires_at: '2026-10-01T05:10:00Z' }))).toEqual({ label: '知らせた（14:10まで）', tone: 'info' })
    expect(describeSeatWaitlistStatus(entry('c', 'converted', '2026-09-30T09:00:00Z'))).toEqual({ label: '予約になった', tone: 'success' })
    expect(describeSeatWaitlistStatus(entry('d', 'finished', '2026-09-30T10:00:00Z'))).toEqual({ label: '期限切れ', tone: 'warning' })
  })

  it('知らせた待ちの期限が読めない時は、期限を作らずに「知らせた」だけにする', () => {
    expect(describeSeatWaitlistStatus(entry('b', 'invited', '2026-10-01T10:30:00Z', { hold_expires_at: null })).label).toBe('知らせた')
    expect(describeSeatWaitlistStatus(entry('b', 'invited', '2026-10-01T10:30:00Z', { hold_expires_at: 'not-a-date' })).label).toBe('知らせた')
  })
})

describe('希望の日時', () => {
  it('今日の待ちは時刻だけ、ほかの日は月日を付ける', () => {
    expect(desiredTimeText('2026-10-01T10:00:00Z', now)).toBe('19:00〜')
    expect(desiredTimeText('2026-10-02T10:00:00Z', now)).toBe('10/02 19:00〜')
  })

  it('読めない日時は「—」だけにし、「—〜」にしない', () => {
    expect(desiredTimeText('', now)).toBe('—')
    expect(desiredTimeText('broken', now)).toBe('—')
  })
})

describe('並べ方', () => {
  it('終わっていない待ちを希望の早い順（同じ時間は登録の早い順）に先へ、終わった待ちは新しい順で後ろへ', () => {
    const rows = [
      entry('old-done', 'converted', '2026-09-28T09:00:00Z'),
      entry('late', 'waiting', '2026-10-01T11:00:00Z'),
      entry('new-done', 'finished', '2026-09-30T09:00:00Z'),
      entry('second', 'waiting', '2026-10-01T10:00:00Z', { created_at: '2026-10-01T02:00:00Z' }),
      entry('first', 'invited', '2026-10-01T10:00:00Z', { created_at: '2026-10-01T01:00:00Z' }),
    ]
    expect(sortSeatWaitlist(rows).map((row) => row.id)).toEqual(['first', 'second', 'late', 'new-done', 'old-done'])
  })
})

describe('探す・絞る', () => {
  it('お客さまの名前を空白と全角・半角の違いを問わずに探し、電話番号をハイフンの有無を問わず数字で探す', () => {
    const row = entry('x', 'waiting', '2026-10-01T10:00:00Z', { customer_name: '見本 太郎', customer_phone: '090-1234-5678' })
    expect(matchesSeatWaitlistSearch(row, '見本太郎')).toBe(true)
    expect(matchesSeatWaitlistSearch(row, '０９０１２３４')).toBe(true)
    expect(matchesSeatWaitlistSearch(row, '1234-5678')).toBe(true)
    expect(matchesSeatWaitlistSearch(row, '別の人')).toBe(false)
    // 1桁の数字だけでは電話番号として探さない（ほとんどの行に当たるため）。
    expect(matchesSeatWaitlistSearch({ ...row, customer_name: '見本 花子' }, '9')).toBe(false)
  })

  it('「すべて」に取り消し済みの待ちを入れず、状態を選ぶとその状態だけにする', () => {
    const rows = [entry('w', 'waiting', '2026-10-01T10:00:00Z'), entry('c', 'cancelled', '2026-10-01T10:00:00Z'), entry('f', 'finished', '2026-09-30T10:00:00Z')]
    expect(filterSeatWaitlist(rows, 'all', '').map((row) => row.id)).toEqual(['w', 'f'])
    expect(filterSeatWaitlist(rows, 'finished', '').map((row) => row.id)).toEqual(['f'])
    expect(filterSeatWaitlist(rows, 'waiting', '見本 f')).toEqual([])
  })
})

describe('数の帯', () => {
  it('待っている・知らせたは今の人数、予約になった・期限切れは希望の日時が今月（日本時間）の待ちだけを数える', () => {
    const rows = [
      entry('w1', 'waiting', '2026-10-01T10:00:00Z'), entry('w2', 'waiting', '2026-10-02T10:00:00Z'),
      entry('i1', 'invited', '2026-10-01T10:30:00Z'),
      entry('c1', 'converted', '2026-09-30T16:00:00Z'), // 日本時間 10/01 01:00＝今月
      entry('c2', 'converted', '2026-09-30T14:00:00Z'), // 日本時間 9/30 23:00＝先月
      entry('f1', 'finished', '2026-10-01T01:00:00Z'),
      entry('x1', 'cancelled', '2026-10-01T10:00:00Z'),
    ]
    expect(countSeatWaitlist(rows, now)).toEqual({ waiting: 2, invited: 1, converted: 1, finished: 1 })
  })
})

describe('行き先', () => {
  it('その日の予約台帳と、同じ店のキャンセル待ちの一覧', () => {
    expect(ledgerDayHref('2026-10-01T16:00:00Z')).toBe('/restaurant-test/reservations?date=2026-10-02')
    expect(ledgerDayHref('broken')).toBe('/restaurant-test/reservations')
    expect(ledgerDayHref('2026-10-01T16:00:00Z', 'store B&1')).toBe('/restaurant-test/reservations?date=2026-10-02&store=store+B%261')
    expect(ledgerDayHref('broken', 'store-2')).toBe('/restaurant-test/reservations?store=store-2')
    expect(seatWaitlistHref('store 1')).toBe('/restaurant-test/reservations/waitlist?store=store%201')
    expect(seatWaitlistHref('')).toBe('/restaurant-test/reservations/waitlist')
  })
})
