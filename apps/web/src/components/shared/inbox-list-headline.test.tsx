// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PageTitle } from '@/components/templates/page-frame'
import HelpTip from './help-tip'
import { InboxListHeadline } from './inbox-list'

afterEach(cleanup)

it('題と説明を同じまとまりに置き、絞り込みの操作を分けて使える', () => {
  const filter = vi.fn()
  render(<InboxListHeadline
    title={<PageTitle>受信箱</PageTitle>}
    help={<HelpTip label="件数の説明">未読と未対応は別の集計です。</HelpTip>}
  ><button onClick={filter}>絞り込み</button></InboxListHeadline>)
  const titleGroup = screen.getByRole('heading', { name: '受信箱' }).parentElement!
  expect(titleGroup.contains(screen.getByRole('button', { name: '件数の説明' }))).toBe(true)
  expect(titleGroup.contains(screen.getByRole('button', { name: '絞り込み' }))).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '件数の説明' }))
  expect(screen.getByRole('note').textContent).toBe('未読と未対応は別の集計です。')
  fireEvent.click(screen.getByRole('button', { name: '絞り込み' }))
  expect(filter).toHaveBeenCalledOnce()
})

it('説明がない既存の入口も題を表示する', () => {
  render(<InboxListHeadline><PageTitle>共有メール</PageTitle></InboxListHeadline>)
  expect(screen.getByRole('heading', { name: '共有メール' })).toBeTruthy()
})
