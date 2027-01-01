// @vitest-environment happy-dom
import React, { useRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CORNER_GUIDE_ROOM, useCornerGuideRoom } from './use-corner-guide-room'

let height = 0
beforeEach(() => {
  window.innerHeight = 900
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 60 } as DOMRect)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    // 余白を付けた一覧は、その分だけ高くなる。
    return height + (this.closest('[data-corner-guide="reserved"]') ? CORNER_GUIDE_ROOM : 0)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
function Board({ active = true }: { active?: boolean }) {
  const ref = useRef<HTMLElement>(null)
  useCornerGuideRoom(ref, active)
  return <main ref={ref}><div data-design-shell=""><div data-page-template="list" data-height-mode="content" /></div></main>
}
const mark = () => document.querySelector('main')!.getAttribute('data-corner-guide')

it('案内役に届く長さの一覧だけ余白を持ち、付けた余白で判断が揺れない', () => {
  height = 400
  render(<Board />)
  expect(mark()).toBe('clear')
  cleanup()
  height = 770
  render(<Board />)
  expect(mark()).toBe('reserved')
  window.dispatchEvent(new Event('resize'))
  expect(mark()).toBe('reserved')
  height = 750
  window.dispatchEvent(new Event('resize'))
  expect(mark()).toBe('clear')
})

it('案内役の出ない画面では余白を頼まず、出なくなったら印を外す', () => {
  height = 900
  const view = render(<Board />)
  expect(mark()).toBe('reserved')
  view.rerender(<Board active={false} />)
  expect(mark()).toBeNull()
})

it('大きさの見張りの中では高さを変えず、次の描画で変える（ResizeObserver のエラーを出さない）', () => {
  let observed = () => {}
  vi.stubGlobal('ResizeObserver', class { constructor(run: () => void) { observed = run } observe() {} disconnect() {} })
  const frames: FrameRequestCallback[] = []
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((run) => frames.push(run))
  height = 400
  render(<Board />)
  height = 900
  observed()
  expect(mark()).toBe('clear')
  frames.at(-1)!(0)
  expect(mark()).toBe('reserved')
  vi.unstubAllGlobals()
})

it('余白の要る・要らないが同じでも、内容の高さが変わったら案内役に測り直してもらう印を変える', async () => {
  let observed = () => {}
  vi.stubGlobal('ResizeObserver', class { constructor(run: () => void) { observed = run } observe() {} disconnect() {} })
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((run) => { run(0); return 1 })
  height = 400
  const view = render(<Board />)
  observed()
  const changed = vi.fn()
  // 案内役（v8/musubot/surroundings.ts）が見張っている印の1つ。
  const watcher = new MutationObserver(changed)
  watcher.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-state'] })
  height = 448
  observed()
  await Promise.resolve()
  expect(mark()).toBe('clear')
  expect(changed).toHaveBeenCalledTimes(1)
  watcher.disconnect()
  view.rerender(<Board active={false} />)
  expect(document.querySelector('main')!.hasAttribute('data-state')).toBe(false)
  vi.unstubAllGlobals()
})

it('板の高さが同じままでも、表の行の高さが決まり直したら案内役に測り直してもらう', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((run) => { run(0); return 1 })
  height = 828
  render(<Board />)
  const before = document.querySelector('main')!.getAttribute('data-state')
  // 一覧の行の高さは、読み込みの後に use-list-row-density がこの印で決める。
  document.querySelector<HTMLElement>('[data-page-template]')!.dataset.listContentLines = '2'
  await vi.waitFor(() => expect(document.querySelector('main')!.getAttribute('data-state')).not.toBe(before))
  vi.unstubAllGlobals()
})
