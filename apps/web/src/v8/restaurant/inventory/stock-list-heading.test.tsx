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

it.each([[1099, true], [1099.5, false], [1100, false]] as const)('型の外の幅%sでもCSSと同じ境界で案内する', (width, collapsed) => {
  const original = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-page-template')) return { width, height: 800, top: 0, left: 0, right: width, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    return original.call(this)
  })
  render(<div data-page-template="restaurant"><StockListHeading date="2026-12-21" busy={false} onChange={vi.fn()} /></div>)
  const narrow = /「この時間帯の卓を見る」で空席の状況を確認できます/
  const wide = /行を押すと右に空席の状況が出ます/
  expect(screen.getByText(collapsed ? narrow : wide)).toBeTruthy()
  expect(screen.queryByText(collapsed ? wide : narrow)).toBeNull()
})

it('INV-3 DetailColumnsの畳み境界（max-width: 1099px）と同じ判定を使い、1099pxは畳み案内、1099.5pxと1100pxは右欄の案内になる', async () => {
  const { DetailColumns } = await import('@/components/templates/detail-columns')
  let currentWidth = 1099.5
  // HappyDOMにはcontainer queryの描画がないため、CSSで変わる開く口の表示を再現する。
  const originalComputedStyle = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = originalComputedStyle(element, pseudo)
    if (!element.firstElementChild?.matches('button[aria-controls]')) return style
    return new Proxy(style, {
      get(target, key) { return key === 'display' ? currentWidth > 0 && currentWidth <= 1099 ? 'block' : 'none' : Reflect.get(target, key) },
    })
  })
  let resizeCallback: (() => void) | null = null
  const OriginalResizeObserver = globalThis.ResizeObserver
  class MockResizeObserver {
    constructor(cb: ResizeObserverCallback) {
      resizeCallback = () => cb([], this as unknown as ResizeObserver)
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver

  try {
    const original = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-page-template')) {
        return { width: currentWidth, height: 800, top: 0, left: 0, right: currentWidth, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
      }
      return original.call(this)
    })

    const { act } = await import('@testing-library/react')
    render(
      <div data-page-template="restaurant">
        <DetailColumns variant="restaurant-inventory" asideLabel="この時間帯の卓を見る" expanded={false} onExpandedChange={vi.fn()} aside={<div>空席</div>}>
          <StockListHeading date="2026-12-21" busy={false} onChange={vi.fn()} />
        </DetailColumns>
      </div>,
    )

    // 1099.5px では CSS @container v8-page (max-width: 1099px) が成立しないため、右パネルの案内を出す
    expect(screen.getByText(/行を押すと右に空席の状況が出ます/)).toBeTruthy()
    expect(screen.queryByText(/「この時間帯の卓を見る」で空席の状況を確認できます/)).toBeNull()

    // 1099px に縮むと畳み案内に切り替わる
    currentWidth = 1099
    act(() => { resizeCallback?.() })
    expect(screen.getByText(/「この時間帯の卓を見る」で空席の状況を確認できます/)).toBeTruthy()

    // 1100px に広がると右パネルの案内に戻る
    currentWidth = 1100
    act(() => { resizeCallback?.() })
    expect(screen.getByText(/行を押すと右に空席の状況が出ます/)).toBeTruthy()
  } finally {
    globalThis.ResizeObserver = OriginalResizeObserver
  }
})
