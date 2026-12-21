// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DataTable, TableHeadRow, Td, Th, Tr } from './table'

let nextFrame = 0
let frames = new Map<number, FrameRequestCallback>()
let resizeCallbacks: ((entries: ResizeObserverEntry[]) => void)[] = []

async function flushFrames() {
  while (frames.size > 0) {
    const batch = [...frames.values()]
    frames.clear()
    await act(async () => {
      for (const callback of batch) callback(0)
    })
  }
}

beforeEach(() => {
  nextFrame = 0
  frames = new Map()
  resizeCallbacks = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = ++nextFrame
    frames.set(id, callback)
    return id
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    frames.delete(id)
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: (entries: ResizeObserverEntry[]) => void) {
        resizeCallbacks.push(callback)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('DataTable 見出しの補足「？」の最低列幅確保', () => {
  it('狭い幅で auto 列の見出しと「？」が列幅からはみ出すとき、余裕のある隣列から不足分だけを融通し、広がったら元の列幅へ戻す', async () => {
    let tableWidth = 663
    const baseWidthsFor = (total: number) => {
      const fixed = [82, Math.round(total * 0.17 * 10) / 10, Math.round(total * 0.12 * 10) / 10, Math.round(total * 0.12 * 10) / 10, 134, 70, 0, 72]
      const used = fixed.reduce((sum, value) => sum + value, 0)
      fixed[6] = Math.max(0, Math.round((total - used) * 10) / 10)
      return fixed
    }

    const rect = (width: number, height = 32): DOMRect => ({
      width,
      height,
      top: 0,
      left: 0,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      const text = this.toString().trim()
      return rect(text.length * 11, 14)
    })
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      const box = this.getBoundingClientRect()
      return (box.width > 0 ? [box] : []) as unknown as DOMRectList
    })

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('data-shared-part') === 'list-table' || this.tagName === 'TABLE' || this.tagName === 'TR') {
        return rect(tableWidth, 40)
      }
      if (this.tagName === 'TH' || this.tagName === 'TD') {
        const row = this.parentElement
        const table = this.closest('table')
        const index = row ? [...row.children].indexOf(this) : -1
        const headCell = table?.querySelectorAll('thead > tr > th')[index] as HTMLElement | undefined
        const explicit = headCell?.style.width ? parseFloat(headCell.style.width) : NaN
        const width = Number.isFinite(explicit) ? explicit : (baseWidthsFor(tableWidth)[index] ?? 60)
        return rect(width, 35)
      }
      if (this.querySelector(':scope > button > span > svg[data-help-mark], :scope > button svg[data-help-mark]')) {
        return rect(16, 16)
      }
      if (this.tagName === 'BUTTON') {
        return rect(this.getAttribute('data-part') === 'row-name' ? 36 : 28, 28)
      }
      return rect(0, 0)
    })

    const originalGetComputedStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element, pseudo?: string | null) => {
      const style = originalGetComputedStyle(element, pseudo ?? undefined)
      if (element instanceof HTMLElement && (element.tagName === 'TH' || element.tagName === 'TD')) {
        const row = element.parentElement
        const index = row ? [...row.children].indexOf(element) : -1
        const paddingLeft = index === 0 ? '16px' : '0px'
        const paddingRight = index === 2 || index === 7 ? '32px' : '14px'
        return new Proxy(style, {
          get(target, prop, receiver) {
            if (prop === 'paddingLeft') return paddingLeft
            if (prop === 'paddingRight') return paddingRight
            if (prop === 'borderLeftWidth' || prop === 'borderRightWidth') return '0px'
            const value = Reflect.get(target, prop, receiver)
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
      }
      if (
        element instanceof HTMLElement &&
        element.parentElement?.tagName === 'TH' &&
        element.querySelector('svg[data-help-mark]')
      ) {
        return new Proxy(style, {
          get(target, prop, receiver) {
            if (prop === 'marginLeft' || prop === 'marginInlineStart') return '8px'
            if (prop === 'marginRight' || prop === 'marginInlineEnd') return '0px'
            const value = Reflect.get(target, prop, receiver)
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
      }
      return style
    })

    const { container } = render(
      <DataTable presentation="inventory">
        <thead>
          <TableHeadRow>
            <Th truncate>時間</Th>
            <Th>LINE</Th>
            <Th>予約サイト</Th>
            <Th>当日</Th>
            <Th truncate>利用状況</Th>
            <Th truncate align="right">席数</Th>
            <Th help="埋まっている卓を表示します。">卓</Th>
            <Th truncate align="right">空き</Th>
          </TableHeadRow>
        </thead>
        <tbody>
          <Tr>
            <Td><button type="button" data-part="row-name">11:00</button></Td>
            <Td><span>10席</span></Td>
            <Td><span>0席</span></Td>
            <Td><span>0席</span></Td>
            <Td><svg width="120" height="8" /></Td>
            <Td align="right">0席</Td>
            <Td>—</Td>
            <Td align="right">30席</Td>
          </Tr>
        </tbody>
      </DataTable>,
    )

    await flushFrames()

    const headCells = [...container.querySelectorAll<HTMLTableCellElement>('thead > tr > th')]
    expect(headCells).toHaveLength(8)
    // 「卓」(11px) + 間隔(8px) + 「？」(16px) + 右余白(14px) = 49px 以上が確保される
    const narrowWidths = headCells.map((cell) => cell.getBoundingClientRect().width)
    expect(narrowWidths[6]).toBeGreaterThanOrEqual(49)
    // 隣列から不足分だけを融通し、表全体の幅（663px）を超えない（横はみ出し0）
    expect(Math.round(narrowWidths.reduce((sum, value) => sum + value, 0))).toBe(663)

    // 1440px 相当（表幅 744px、元の auto 列が 81px >= 49px）へ広がったら上書きを解除して元の CSS 幅に戻す
    tableWidth = 744
    for (const notify of resizeCallbacks) notify([])
    await flushFrames()

    expect(headCells.every((cell) => cell.style.width === '')).toBe(true)
    expect(headCells[6].getBoundingClientRect().width).toBeGreaterThanOrEqual(80)
  })

  it('隣列のインライン要素（配分札付きセルや利用状況バー）の実寸下限を割り込まずに融通する', async () => {
    const tableWidth = 663
    const baseWidths = [82, 112.7, 79.6, 79.6, 134, 70, 33.1, 72]
    const rect = (width: number, height = 32): DOMRect => ({
      width,
      height,
      top: 0,
      left: 0,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      const text = this.toString().trim()
      return rect(text.length * 11, 14)
    })

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('data-shared-part') === 'list-table' || this.tagName === 'TABLE' || this.tagName === 'TR') {
        return rect(tableWidth, 40)
      }
      if (this.tagName === 'TH' || this.tagName === 'TD') {
        const row = this.parentElement
        const table = this.closest('table')
        const index = row ? [...row.children].indexOf(this) : -1
        const headCell = table?.querySelectorAll('thead > tr > th')[index] as HTMLElement | undefined
        const explicit = headCell?.style.width ? parseFloat(headCell.style.width) : NaN
        return rect(Number.isFinite(explicit) ? explicit : (baseWidths[index] ?? 60), 35)
      }
      if (this.getAttribute('data-allocation-badge') === 'line') return rect(96, 20)
      if (this.querySelector(':scope > button svg[data-help-mark]')) return rect(16, 16)
      if (this.tagName === 'BUTTON') return rect(this.getAttribute('data-part') === 'row-name' ? 36 : 28, 28)
      return rect(0, 0)
    })
    vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: SVGElement) {
      return this.hasAttribute('data-use-bar') ? rect(120, 8) : rect(16, 16)
    })

    const originalGetComputedStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element, pseudo?: string | null) => {
      const style = originalGetComputedStyle(element, pseudo ?? undefined)
      if (element instanceof HTMLElement && (element.tagName === 'TH' || element.tagName === 'TD')) {
        const row = element.parentElement
        const index = row ? [...row.children].indexOf(element) : -1
        const paddingLeft = index === 0 ? '16px' : '0px'
        const paddingRight = index === 2 || index === 7 ? '32px' : '14px'
        return new Proxy(style, {
          get(target, prop, receiver) {
            if (prop === 'paddingLeft') return paddingLeft
            if (prop === 'paddingRight') return paddingRight
            if (prop === 'borderLeftWidth' || prop === 'borderRightWidth') return '0px'
            const value = Reflect.get(target, prop, receiver)
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
      }
      if (element instanceof HTMLElement && element.hasAttribute('data-allocation-badge')) {
        return new Proxy(style, {
          get(target, prop, receiver) {
            if (prop === 'display') return 'inline-flex'
            const value = Reflect.get(target, prop, receiver)
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
      }
      if (element instanceof HTMLElement && element.parentElement?.tagName === 'TH' && element.querySelector('svg[data-help-mark]')) {
        return new Proxy(style, {
          get(target, prop, receiver) {
            if (prop === 'marginLeft' || prop === 'marginInlineStart') return '8px'
            if (prop === 'marginRight' || prop === 'marginInlineEnd') return '0px'
            const value = Reflect.get(target, prop, receiver)
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
      }
      return style
    })

    const { container } = render(
      <DataTable presentation="inventory">
        <thead>
          <TableHeadRow>
            <Th truncate>時間</Th>
            <Th>LINE</Th>
            <Th>予約サイト</Th>
            <Th>当日</Th>
            <Th truncate>利用状況</Th>
            <Th truncate align="right">席数</Th>
            <Th help="埋まっている卓を表示します。">卓</Th>
            <Th truncate align="right">空き</Th>
          </TableHeadRow>
        </thead>
        <tbody>
          <Tr>
            <Td><button type="button" data-part="row-name">19:00</button></Td>
            <Td><span data-allocation-badge="line">10席 調整</span></Td>
            <Td><span>0席</span></Td>
            <Td><span>0席</span></Td>
            <Td><svg data-use-bar="" width="120" height="8" /></Td>
            <Td align="right">14席</Td>
            <Td><span data-truncated-text="">個室A・T1〜T4</span></Td>
            <Td align="right">16席</Td>
          </Tr>
        </tbody>
      </DataTable>,
    )

    await flushFrames()

    const headCells = [...container.querySelectorAll<HTMLTableCellElement>('thead > tr > th')]
    const widths = headCells.map((cell) => cell.getBoundingClientRect().width)
    // LINE（96 + 14 = 110px）と利用状況（120 + 14 = 134px）を割り込まずに「卓 ?」（>=49px）を確保する
    expect(widths[1]).toBeGreaterThanOrEqual(110)
    expect(widths[4]).toBeGreaterThanOrEqual(134)
    expect(widths[6]).toBeGreaterThanOrEqual(49)
    expect(Math.round(widths.reduce((sum, value) => sum + value, 0))).toBe(663)
  })
})
