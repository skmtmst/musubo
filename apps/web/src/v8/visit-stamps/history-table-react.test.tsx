// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import HistoryTable from './history-table'
import type { HistoryRow } from './display'

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => '/visit-stamps', useRouter: () => ({ replace: vi.fn() }) }))
afterEach(cleanup)
const entry: HistoryRow = { id: 'redeem-1', friendId: 'friend&1', at: '2026-10-14T10:00:00Z', count: '−10 個（特典）', why: 'デザート1品を使った', actor: '店員：見本 30（暗証番号）', reversible: true, reversed: false }

it('記録の全文を省略部品のtitleに保ち、再読込の値で更新する', () => {
  const props = { rows: [entry], friendName: () => 'お客さまの名前', canManage: true, canViewFriends: true, onOpenFriend: vi.fn(), onReverse: vi.fn() }
  const view = render(<HistoryTable {...props} />)
  const table = screen.getByRole('table', { name: 'スタンプ履歴' })
  expect(table.parentElement?.hasAttribute('data-mobile-scroll')).toBe(true)
  expect(table.parentElement?.style.getPropertyValue('--table-mobile-min-width')).toBe('42rem')
  expect([...table.querySelectorAll('thead th')].map(cell => cell.textContent)).toEqual(['いつ', '誰に', '何個', '何で', '誰が', '操作'])
  for (const value of [entry.actor, entry.why, entry.count, 'お客さまの名前']) expect(screen.getByText(value).title).toBe(value)
  const actor = 'とても長い担当者の名前（承認）'
  view.rerender(<HistoryTable {...props} rows={[{ ...entry, actor }]} />)
  expect(screen.getByText(actor).title).toBe(actor)
  expect(screen.queryByText(entry.actor)).toBeNull()
})

it.each([true, false])('行の友だちへの移動を保ち、取り消す権限=%sを守る', async canManage => {
  const onOpenFriend = vi.fn(), onReverse = vi.fn()
  render(<HistoryTable canViewFriends rows={[entry]} friendName={() => 'お客さま'} canManage={canManage} onOpenFriend={onOpenFriend} onReverse={onReverse} />)
  fireEvent.click(screen.getByRole('button', { name: /の記録のその他操作/ }))
  const friend = await screen.findByRole('menuitem', { name: /友だちの詳細を開く/ })
  expect(friend.getAttribute('href')).toContain('friend%261')
  // 行き先のある項目は共通メニューがリンクで移動する。onSelectは発火しない。
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: /の記録のその他操作/ }))
  const reverse = screen.queryByRole('menuitem', { name: /この記録を取り消す/ })
  if (canManage) { expect(reverse).toBeTruthy(); fireEvent.click(reverse!); expect(onReverse).toHaveBeenCalledWith(entry.id) }
  else { expect(reverse).toBeNull(); expect(onReverse).not.toHaveBeenCalled() }
})

it('取り消し済みの記録は再度取り消す入口を出さない', () => {
  render(<HistoryTable canViewFriends rows={[{ ...entry, reversible: false, reversed: true }]} friendName={() => 'お客さま'} canManage onOpenFriend={vi.fn()} onReverse={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /の記録のその他操作/ }))
  expect(screen.queryByRole('menuitem', { name: /この記録を取り消す/ })).toBeNull()
})

it('友だち詳細へ移動する名前リンクと、文字表示の担当者・自動', () => {
  render(<HistoryTable rows={[entry, { ...entry, id: 'auto', actor: '自動' }]} friendName={() => '見本 1'} canViewFriends canManage={false} onOpenFriend={vi.fn()} onReverse={vi.fn()} />)
  for (const link of screen.getAllByRole('link', { name: '見本 1' })) {
    expect(link.getAttribute('href')).toBe('/friends/detail?id=friend%261')
    expect(link.hasAttribute('data-row-link')).toBe(true)
    expect(link.title).toBe('見本 1')
  }
  expect(screen.getByText(entry.actor).closest('a')).toBeNull()
  expect(screen.getByText('自動').closest('a')).toBeNull()
})

it.each([
  { id: entry.friendId, name: undefined, allowed: true, label: '消えた友だち' },
  { id: '', name: '見本 1', allowed: true, label: 'IDなし' },
  { id: entry.friendId, name: '見本 1', allowed: false, label: '閲覧権限なし' },
])('$labelは名前とメニューのどちらにも詳細への入口を出さない', ({ id, name, allowed }) => {
  render(<HistoryTable rows={[{ ...entry, friendId: id }]} friendName={() => name} canViewFriends={allowed} canManage onOpenFriend={vi.fn()} onReverse={vi.fn()} />)
  expect(screen.getByText(name ?? '友だち').closest('a')).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /の記録のその他操作/ }))
  expect(screen.queryByRole('menuitem', { name: '友だちの詳細を開く' })).toBeNull()
  expect(screen.getByRole('menuitem', { name: 'この記録を取り消す' })).toBeTruthy()
})
