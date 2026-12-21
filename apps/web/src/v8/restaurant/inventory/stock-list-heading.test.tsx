// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import StockListHeading from './stock-list-heading'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('飲食の在庫は広い幅で右の空席の状況を案内する', () => {
  render(
    <div data-page-template="restaurant">
      <StockListHeading date="2026-11-03" busy={false} onChange={vi.fn()} />
    </div>,
  )
  expect(screen.getByText(/行を押すと右に空席の状況が出ます/)).toBeTruthy()
  expect(screen.queryByText(/埋まりぐあい/)).toBeNull()
})

it('#29 白い板が1100px未満（画面幅1152pxなど右パネルが畳まれる幅）では「右に」を出さず「この時間帯の卓を見る」で案内する', () => {
  const original = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-page-template')) {
      return { width: 912, height: 800, top: 0, left: 0, right: 912, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    }
    return original.call(this)
  })

  render(
    <div data-page-template="restaurant">
      <StockListHeading date="2026-12-21" busy={false} onChange={vi.fn()} />
    </div>,
  )
  expect(screen.getByText(/「この時間帯の卓を見る」で空席の状況を確認できます/)).toBeTruthy()
  expect(screen.queryByText(/右に空席の状況が出ます/)).toBeNull()
})
