// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GuideMenuPicker } from './guide-menu-picker'

afterEach(cleanup)
it('６枚目から空のメニューを作り、下の操作には置かない', () => {
  const onCreate = vi.fn()
  render(<GuideMenuPicker accountId="a" version={1} step={2} total={8} onCreate={onCreate} onLater={vi.fn()} onClose={vi.fn()} onSaved={vi.fn()} onReload={vi.fn()} />)
  const group = screen.getByRole('group', { name: 'リッチメニューの型' })
  const cards = within(group).getAllByRole('article')
  expect(cards).toHaveLength(6)
  expect(cards[5].getAttribute('aria-label')).toBe('0から自分で作る')
  fireEvent.click(within(cards[5]).getByRole('button', { name: '自分で作る' }))
  expect(onCreate).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('button', { name: 'あとで' }).closest('[data-dialog-actions]')?.textContent).not.toContain('0から自分で作る')
})

it.each([
  ['close', 'onClose'],
  ['escape', 'onClose'],
  ['later', 'onLater'],
] as const)('%s は %s を呼ぶ（［あとで］は次の手順へ、×・Esc は一時停止）', (method, expected) => {
  const onLater = vi.fn()
  const onClose = vi.fn()
  render(<GuideMenuPicker accountId="a" version={1} step={2} total={8} onCreate={vi.fn()} onLater={onLater} onClose={onClose} onSaved={vi.fn()} onReload={vi.fn()} />)
  if (method === 'close') fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
  else if (method === 'escape') fireEvent.keyDown(document, { key: 'Escape' })
  else fireEvent.click(screen.getByRole('button', { name: 'あとで' }))
  expect(expected === 'onLater' ? onLater : onClose).toHaveBeenCalledOnce()
  expect(expected === 'onLater' ? onClose : onLater).not.toHaveBeenCalled()
})

it('画面を作る人向けのパレット統一のメモを出さない', () => {
  render(<GuideMenuPicker accountId="a" version={1} step={2} total={8} onCreate={vi.fn()} onLater={vi.fn()} onClose={vi.fn()} onSaved={vi.fn()} onReload={vi.fn()} />)
  expect(screen.queryByText(/パレット内で統一/)).toBeNull()
})
