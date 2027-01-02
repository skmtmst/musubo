// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest'
import { formatStopRange } from '@/v8/emergency/control'
import { conflictTime } from '@/v8/booking-menus/menu-form'
import { formatTime } from '@/app/broadcasts/detail/broadcast-recipients'
import { dateTime, shortDateTime } from '@/v8/ops/application-detail'
import OpsApplications from '@/v8/ops/applications'

const instant = '2026-12-11T15:30:00Z'
const originalZone = process.env.TZ
const state = vi.hoisted(() => ({ createdAt: '2026-12-11T15:30:00Z' }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  api: { ops: { applications: { list: async () => ({ success: true, data: [{
    id: 'sample', company_name: '見本の会社', contact_name: '見本', email: 'sample@example.invalid',
    phone: '', referral_source: '見本', status: 'pending', created_at: state.createdAt,
  }] }) } } },
}))
afterEach(cleanup)
afterAll(() => { if (originalZone === undefined) delete process.env.TZ; else process.env.TZ = originalZone })

describe.each(['Asia/Bangkok', 'UTC', 'America/Los_Angeles', 'Asia/Tokyo'])('端末 %s の日時表示', (zone) => {
  test('前提：端末の時間帯が切り替わっている', () => {
    process.env.TZ = zone
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone)
    if (zone === 'Asia/Bangkok') expect(new Date(instant).getHours()).toBe(22)
  })
  test('緊急停止の期間を日本時間の日付で区切る', () => {
    process.env.TZ = zone
    expect(formatStopRange(instant, '2026-12-11T16:00:00Z')).toBe('12/12 00:30〜01:00')
    expect(formatStopRange('2026-12-11T14:30:00Z', instant)).toBe('12/11 23:30〜12/12 00:30')
    expect(formatStopRange('2026-12-31T14:30:00Z', '2026-12-31T15:30:00Z')).toBe('12/31 23:30〜1/1 00:30')
    expect(formatStopRange(instant, null)).toBe('12/12 00:30')
  })
  test('予約メニューの保存競合の時刻を日本時間で出す', () => {
    process.env.TZ = zone
    expect(conflictTime(instant)).toBe('00:30')
  })
  test('一斉配信の送信時刻を日本時間で出す', () => {
    process.env.TZ = zone
    expect(formatTime(instant)).toBe('00:30')
  })
  test('運営の申込詳細・対応履歴を日本時間で出す', () => {
    process.env.TZ = zone
    expect(dateTime(instant)).toBe('2026/12/12 00:30')
    expect(shortDateTime(instant)).toBe('12/12 00:30')
    expect(dateTime('2026-12-31T15:30:00Z')).toBe('2027/01/01 00:30')
  })
  test('管理画面の時間帯なしの保存値は保存元の時間帯で読む', () => {
    process.env.TZ = zone
    expect(conflictTime('2026-12-12T00:30:00.000')).toBe('00:30')
    expect(conflictTime('2026-12-12 00:30:00')).toBe('00:30')
    expect(formatTime('2026-12-11T15:30:00')).toBe('00:30')
    expect(dateTime('2026-12-11 15:30:00')).toBe('2026/12/12 00:30')
    expect(shortDateTime('2026-12-11 15:30:00')).toBe('12/12 00:30')
    expect(formatStopRange('2026-12-11 15:30:00', '2026-12-11 16:00:00')).toBe('12/12 00:30〜01:00')
    expect(conflictTime(null)).toBe('')
    expect(conflictTime('invalid')).toBe('')
    expect(formatTime('invalid')).toBe('—')
    expect(formatStopRange(null, null)).toBe('日時不明')
    expect(formatStopRange(instant, 'invalid')).toBe('12/12 00:30')
  })
  test('運営の申込一覧の受付日は日本の日付を出す', async () => {
    process.env.TZ = zone
    state.createdAt = instant
    render(<OpsApplications />)
    const row = (await screen.findByRole('link', { name: '見本の会社' })).closest('tr')!
    expect(row.lastElementChild?.textContent).toBe('12/12')
  })
})
