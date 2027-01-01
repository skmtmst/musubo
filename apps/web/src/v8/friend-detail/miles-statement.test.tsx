// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ mileage: vi.fn(), role: 'owner' }))
vi.mock('@/lib/api', () => ({ api: { friends: { mileage: fixture.mileage } } }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => fixture.role, canManageRole: (role: string) => role === 'owner' || role === 'admin' }))
import MilesStatement from './miles-statement'

const item = (id: number) => ({ id: `e${id}`, entryType: 'grant', status: 'available', amount: id, reason: `できごと${id}`, source: 'line', occurredAt: '2026-12-01T01:00:00.000Z' })
const reply = (available: number, count = 1, summary = {}) => ({ success: true, data: { summary: { programName: '見本マイル', available, pending: 30, lifetimeEarned: 4000, spent: 500, ...summary }, history: Array.from({ length: count }, (_, i) => item(i + 1)) } })
beforeEach(() => { fixture.role = 'owner'; fixture.mileage.mockReset() })
afterEach(cleanup)

it('画面を移らずに、残高・確定待ちと履歴を読める', async () => {
  fixture.mileage.mockResolvedValue(reply(2450, 12))
  render(<MilesStatement friendId="one" accountId="a" />)
  await screen.findByText('できごと1')
  expect(document.body.textContent).toContain('2,450')
  expect(document.body.textContent).toContain('確定待ち')
  expect(fixture.mileage).toHaveBeenCalledWith('one', { limit: 100, accountId: 'a' })
  // 10件ずつ。次のページも同じ場所で読める。
  expect(screen.queryByText('できごと11')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '2ページ目へ' }))
  expect(screen.getByText('できごと11')).toBeTruthy()
})

it('増やす・減らすの入口は、変更できる人にだけ出す', async () => {
  fixture.mileage.mockResolvedValue(reply(1))
  const view = render(<MilesStatement friendId="one" accountId="a" />)
  expect((await screen.findByRole('link', { name: '増やす・減らす' })).getAttribute('href')).toBe('/mileage/friends/detail?id=one&adjust=1')
  view.unmount()
  fixture.role = 'staff'
  render(<MilesStatement friendId="one" accountId="a" />)
  await screen.findByText('できごと1')
  expect(screen.queryByRole('link', { name: '増やす・減らす' })).toBeNull()
  expect(screen.getByRole('link', { name: 'マイルの画面で開く' })).toBeTruthy()
})

it('ECと同期する店では、確かめられない確定待ちを出さず、増減の入口も出さない', async () => {
  fixture.mileage.mockResolvedValue(reply(900, 0, { balanceSource: 'ec', ecRank: 'ゴールド' }))
  render(<MilesStatement friendId="one" accountId="a" />)
  await screen.findByText(/ECと同期・会員ランク ゴールド/)
  expect(screen.queryByText('確定待ち')).toBeNull()
  expect(screen.queryByRole('link', { name: '増やす・減らす' })).toBeNull()
})

it('失敗したら読み直せて、人を切り替えた後に前の人の残高を出さない', async () => {
  let late!: (value: unknown) => void
  fixture.mileage.mockResolvedValueOnce({ success: false }).mockReturnValueOnce(new Promise((resolve) => { late = resolve })).mockResolvedValueOnce(reply(77))
  const view = render(<MilesStatement friendId="one" accountId="a" />)
  await screen.findByText('マイルを読み込めませんでした')
  fireEvent.click(screen.getByRole('button', { name: /もう一度/ }))
  view.rerender(<MilesStatement friendId="two" accountId="a" />)
  await screen.findByText('できごと1')
  await act(async () => late(reply(8888)))
  expect(document.body.textContent).not.toContain('8,888')
  expect(document.body.textContent).toContain('77')
})
