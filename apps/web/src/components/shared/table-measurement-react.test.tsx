// @vitest-environment happy-dom
import { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useListRowDensity } from './use-list-row-density'
import { useTableActionWidth } from './use-table-action-width'
import { listRowContentLines } from './list-row-density.mjs'

vi.mock('./list-row-density.mjs', () => ({
  listRowContentLines: vi.fn((row: HTMLElement) => row.querySelectorAll('[data-text-line]').length),
}))

let nextFrame: number
let frames: Map<number, FrameRequestCallback>
let notifyResize: (() => void)[]

beforeEach(() => {
  nextFrame = 0
  frames = new Map()
  notifyResize = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = ++nextFrame
    frames.set(id, callback)
    return id
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => { frames.delete(id) })
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notifyResize.push(callback) }
    observe() {}
    disconnect() {}
  })
  vi.mocked(listRowContentLines).mockImplementation((row) => row.querySelectorAll('[data-text-line]').length)
})

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function DensityTable({ lines = [1, 2, 3], dedicated = false }: { lines?: number[]; dedicated?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useListRowDensity(ref)
  return <section data-list-skeleton=""><div ref={ref} data-table-presentation={dedicated ? 'dashboard-inbox' : undefined}>
    <table><tbody>{lines.map((count, index) => <tr key={index} data-shared-part="list-row">
      <td>{Array.from({ length: count }, (_, line) => <span key={line} data-text-line="">本文</span>)}</td>
    </tr>)}</tbody></table>
  </div></section>
}

async function flushFrame() {
  const batch = [...frames.values()]
  frames.clear()
  await act(async () => { for (const callback of batch) callback(0) })
}

it('reads all rows before changing any height, so one row cannot force layout for the next', async () => {
  const observations: (string | undefined)[][] = []
  vi.mocked(listRowContentLines).mockImplementation((row) => {
    observations.push([...document.querySelectorAll<HTMLElement>('tr')].map((item) => item.dataset.listContentLines))
    return row.querySelectorAll('[data-text-line]').length
  })
  render(<DensityTable />)
  await flushFrame()
  expect(observations).toEqual(Array.from({ length: 3 }, () => [undefined, undefined, undefined]))
  expect([...document.querySelectorAll<HTMLElement>('tr')].map((row) => row.dataset.listContentLines)).toEqual(['1', '2', '3'])
})

it('coalesces repeated resize notifications and still updates after filtering or a dedicated presentation', async () => {
  const { rerender } = render(<DensityTable lines={[1]} />)
  for (let i = 0; i < 10; i++) notifyResize[0]()
  expect(frames.size).toBe(1)
  expect(window.cancelAnimationFrame).not.toHaveBeenCalled()
  await flushFrame()
  expect(document.querySelector<HTMLElement>('tr')?.dataset.listContentLines).toBe('1')
  rerender(<DensityTable lines={[2]} />)
  await act(async () => { await Promise.resolve() })
  await flushFrame()
  expect(document.querySelector<HTMLElement>('tr')?.dataset.listContentLines).toBe('2')
  rerender(<DensityTable lines={[2]} dedicated />)
  await act(async () => { await Promise.resolve() })
  await flushFrame()
  expect(document.querySelector<HTMLElement>('tr')?.hasAttribute('data-list-content-lines')).toBe(false)
})

function ActionTable() {
  const ref = useTableActionWidth<HTMLDivElement>()
  return <div ref={ref} data-testid="actions" />
}

it('does not write an unchanged action width and start another density measurement', async () => {
  const { getByTestId } = render(<ActionTable />)
  const table = getByTestId('actions')
  const writes = vi.spyOn(table.style, 'setProperty')
  await flushFrame()
  expect(table.style.getPropertyValue('--row-action-width')).toBe('0px')
  for (let i = 0; i < 10; i++) notifyResize[0]()
  await flushFrame()
  expect(writes.mock.calls.filter(([name]) => name === '--row-action-width')).toHaveLength(1)
})

function KeyedDensityTable({ rows, spacerHeight = 120 }: { rows: { id: string; count: number }[]; spacerHeight?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  useListRowDensity(ref)
  return (
    <section data-list-skeleton="">
      <div ref={ref}>
        <table>
          <tbody>
            <tr aria-hidden="true"><td colSpan={1} style={{ height: spacerHeight }} /></tr>
            {rows.map((row) => (
              <tr key={row.id} data-row-id={row.id} data-shared-part="list-row">
                <td>{Array.from({ length: row.count }, (_, line) => <span key={line} data-text-line="">本文</span>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

it('変更のない既存行や仮想スクロールの余白行では行密度を再走査せず、新規行だけを測る', async () => {
  const measuredIds: string[] = []
  vi.mocked(listRowContentLines).mockImplementation((row) => {
    measuredIds.push(row.dataset.rowId ?? '')
    return row.querySelectorAll('[data-text-line]').length
  })
  const { rerender } = render(<KeyedDensityTable rows={[{ id: 'r1', count: 1 }, { id: 'r2', count: 2 }]} spacerHeight={100} />)
  await flushFrame()
  expect(measuredIds).toEqual(['r1', 'r2'])
  measuredIds.length = 0

  rerender(<KeyedDensityTable rows={[{ id: 'r1', count: 1 }, { id: 'r2', count: 2 }]} spacerHeight={240} />)
  await act(async () => { await Promise.resolve() })
  await flushFrame()
  expect(measuredIds).toEqual([])

  rerender(<KeyedDensityTable rows={[{ id: 'r2', count: 2 }, { id: 'r3', count: 3 }]} spacerHeight={300} />)
  await act(async () => { await Promise.resolve() })
  await flushFrame()
  expect(measuredIds).toEqual(['r3'])
  expect(document.querySelector<HTMLElement>('[data-row-id="r3"]')?.dataset.listContentLines).toBe('3')
})

it('表全体の外幅が一定のまま列幅だけが変わったとき、内容の変わらない他行の行数判定も更新する', async () => {
  let firstColWidth = 180
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-table-wrap') || this.tagName === 'TABLE') {
      return { width: 420, height: 120, top: 0, left: 0, right: 420, bottom: 120, x: 0, y: 0, toJSON: () => ({}) }
    }
    if (this.tagName === 'TD') {
      const first = this === this.parentElement?.firstElementChild
      const width = first ? firstColWidth : 420 - firstColWidth
      return { width, height: 40, top: 0, left: 0, right: width, bottom: 40, x: 0, y: 0, toJSON: () => ({}) }
    }
    return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) }
  })
  vi.mocked(listRowContentLines).mockImplementation((row) => {
    const secondCell = row.children[1] as HTMLElement | undefined
    if (!secondCell) return 1
    const cellWidth = secondCell.getBoundingClientRect().width
    return row.dataset.rowId === 'r2' && cellWidth <= 120 ? 2 : 1
  })
  function ColumnWidthTable({ col }: { col: number }) {
    const ref = useRef<HTMLDivElement>(null)
    useListRowDensity(ref)
    return (
      <section data-list-skeleton="">
        <div ref={ref} data-table-wrap="" style={{ width: 420 }}>
          <table style={{ width: '100%', tableLayout: 'fixed' }}>
            <tbody>
              <tr data-row-id="r1"><td style={{ width: col }}>見本 一</td><td>見本 二</td></tr>
              <tr data-row-id="r2"><td>見本 三</td><td>見本 あいうえお</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    )
  }
  const { rerender } = render(<ColumnWidthTable col={180} />)
  await flushFrame()
  expect(document.querySelector<HTMLElement>('[data-row-id="r1"]')?.dataset.listContentLines).toBe('1')
  expect(document.querySelector<HTMLElement>('[data-row-id="r2"]')?.dataset.listContentLines).toBe('1')

  firstColWidth = 300
  rerender(<ColumnWidthTable col={300} />)
  await act(async () => { await Promise.resolve() })
  await flushFrame()
  expect(document.querySelector<HTMLElement>('[data-row-id="r2"]')?.dataset.listContentLines).toBe('2')
})
