// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

vi.mock('./entitlements', () => ({ default: () => <section aria-label="回数券・月謝">回数券</section> }))
const { default: BookingsTab, friendBookingsHref } = await import('./bookings-tab')
afterEach(() => cleanup())

describe('回数券・月謝のタブ', () => {
  it('作りかけを知らせる文を出さず、この人の名前で絞った予約の一覧へのリンク1行にする', () => {
    const { container } = render(<BookingsTab accountId="a" friendId="f" friendName="見本 太郎" canEdit />)
    expect(container.textContent).not.toMatch(/まだありません|準備中/)
    const link = screen.getByRole('link', { name: 'この人の予約を予約の一覧で見る' })
    expect(link.getAttribute('href')).toBe('/booking/bookings?q=%E8%A6%8B%E6%9C%AC%20%E5%A4%AA%E9%83%8E')
  })
  it('名前が無いときは予約の一覧へ', () => {
    expect(friendBookingsHref('  ')).toBe('/booking/bookings')
  })
})
