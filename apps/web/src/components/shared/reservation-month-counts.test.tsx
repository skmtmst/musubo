// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReservationBoardEntry } from '@line-crm/shared'
import ReservationMonth from './reservation-month'

const row = (id: string, over: Partial<ReservationBoardEntry> = {}): ReservationBoardEntry => ({
  id, kind: 'seats', version: 1, scopeId: 'store', startsAt: '2026-12-05T09:00:00Z', endsAt: '2026-12-05T11:00:00Z',
  status: 'confirmed', customerName: id, guestCount: 2, resourceIds: ['t1'], resourceLabel: 'テーブル1',
  source: 'phone', courseName: null, note: null, dining: null, holdExpiresAt: null, ...over,
})
afterEach(cleanup)

it('承認待ちを含め、仮押さえ・取消・無断取消を除いた件数と人数を同じ日に出す', () => {
  const entries = [row('確定のお客さま'), row('承認待ちのお客さま', { status: 'pending', guestCount: 4 }),
    row('仮押さえ', { status: 'pending', holdExpiresAt: '2026-12-05T12:00:00Z' }),
    row('取消', { status: 'cancelled' }), row('無断取消', { status: 'no_show' })]
  render(<ReservationMonth month="2026-12" entries={entries} onOpen={vi.fn()} onDayLedger={vi.fn()} />)
  const date = screen.getByRole('button', { name: '2026-12-05・予約2件' })
  expect(within(date).getByText('2件')).toBeTruthy()
  fireEvent.click(date)
  const drawer = screen.getByRole('dialog', { name: '12月5日（土）の予約' })
  const summary = drawer.querySelector('dl')!
  expect(summary.textContent).toBe('予約2 件人数6 名キャンセル2 件')
  expect(within(drawer).getByText('確定のお客さま')).toBeTruthy()
  expect(within(drawer).getByText('承認待ちのお客さま')).toBeTruthy()
  expect(within(drawer).queryByText('仮押さえ')).toBeNull()
})

it('0件の日は札を出さず、空の内訳から同じ日の台帳へ進める', () => {
  const ledger = vi.fn(), open = vi.fn()
  render(<ReservationMonth month="2026-12" entries={[]} onOpen={open} onDayLedger={ledger} />)
  const day = screen.getByRole('button', { name: '2026-12-06・予約0件' })
  expect(within(day).queryByText('0件')).toBeNull()
  fireEvent.click(day)
  const drawer = screen.getByRole('dialog')
  expect(within(drawer).getByText('この日の予約はありません。')).toBeTruthy()
  fireEvent.click(within(drawer).getByRole('button', { name: 'この日の台帳を開く' }))
  expect(ledger).toHaveBeenCalledWith('2026-12-06')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(open).not.toHaveBeenCalled()
})

it('JSTの月境界と時刻順を守り、再読込で日別の内訳も更新する', () => {
  const props = { month: '2026-12', onOpen: vi.fn(), onDayLedger: vi.fn() }
  const early = row('早い予約', { startsAt: '2026-11-30T15:30:00Z' })
  const late = row('遅い予約', { startsAt: '2026-12-01T03:00:00Z' })
  const { rerender } = render(<ReservationMonth {...props} entries={[late, early, row('月外', { startsAt: '2026-12-31T15:00:00Z' })]} />)
  fireEvent.click(screen.getByRole('button', { name: '2026-12-01・予約2件' }))
  const names = [...screen.getByRole('dialog').querySelectorAll('tbody tr')].map(tr => tr.textContent)
  expect(names[0]).toContain('早い予約')
  expect(names[1]).toContain('遅い予約')
  expect(screen.queryByText('月外')).toBeNull()
  rerender(<ReservationMonth {...props} entries={[early]} />)
  expect(screen.getByRole('dialog').querySelector('dl')!.textContent).toContain('予約1 件')
  expect(screen.queryByText('遅い予約')).toBeNull()
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '閉じる' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('結合した予約は1件と数え、日別には割り当てた卓をすべて出す', () => {
  render(<ReservationMonth month="2026-12" entries={[row('結合予約', { resourceIds: ['t1', 't2'] })]}
    resources={[{ id: 't1', label: 'T1', active: true, capacity: 2 }, { id: 't2', label: 'T2', active: true, capacity: 4 }]}
    onOpen={vi.fn()} onDayLedger={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '2026-12-05・予約1件' }))
  expect(within(screen.getByRole('dialog')).getByText('2名・T1＋T2')).toBeTruthy()
})
