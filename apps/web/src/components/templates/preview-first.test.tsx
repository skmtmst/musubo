// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
import { DetailColumns } from './detail-columns'
afterEach(cleanup)
it('右欄を開いてもスマホの見本を設定と操作より先に読む', () => {
  const { container, rerender } = render(<DetailColumns asideLabel="見本と設定" expanded={false} onExpandedChange={vi.fn()} preview={<p>スマホの見本</p>} aside={<p>設定内容</p>}>宛先</DetailColumns>)
  const check = () => {
    const aside = container.querySelector('aside')!
    expect(aside.textContent).toBe('スマホの見本設定内容')
  }
  check()
  const expand = vi.fn()
  rerender(<DetailColumns asideLabel="見本と設定" expanded={false} onExpandedChange={expand} preview={<p>スマホの見本</p>} aside={<p>設定内容</p>}>宛先</DetailColumns>)
  fireEvent.click(screen.getByRole('button', { name: '見本と設定' }))
  expect(expand).toHaveBeenCalledWith(true)
  rerender(<DetailColumns asideLabel="見本と設定" expanded onExpandedChange={expand} preview={<p>スマホの見本</p>} aside={<p>設定内容</p>}>宛先</DetailColumns>)
  check()
})

it('補助情報がなく見本だけの場合も、右欄と狭幅の開閉入口を出す', () => {
  const expand = vi.fn()
  const { container } = render(<DetailColumns asideLabel="見本を見る" expanded={false} onExpandedChange={expand} preview={<p>見本だけ</p>} aside={null}>本文</DetailColumns>)
  expect(container.querySelector('aside')?.textContent).toBe('見本だけ')
  fireEvent.click(screen.getByRole('button', { name: '見本を見る' }))
  expect(expand).toHaveBeenCalledWith(true)
})

it('狭幅の入口を利用者が開いた後に、見本の位置へ合わせる（asideに直接渡す場合も同じ）', () => {
  vi.useFakeTimers()
  vi.stubGlobal('innerHeight', 720)
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 800, top: 800, bottom: 1210, left: 0, right: 330, width: 330, height: 410, toJSON: () => ({}) }))
  const content = <div data-line-preview-part="device-frame">見本</div>
  const { rerender } = render(<DetailColumns asideLabel="見本" expanded={false} onExpandedChange={vi.fn()} aside={content}>宛先</DetailColumns>)
  fireEvent.click(screen.getByRole('button', { name: '見本' }))
  rerender(<DetailColumns asideLabel="見本" expanded onExpandedChange={vi.fn()} aside={content}>宛先</DetailColumns>)
  act(() => vi.advanceTimersByTime(50))
  expect(scroll).toHaveBeenCalledWith({ block: 'start', behavior: 'instant' })
  scroll.mockClear()
  rerender(<DetailColumns asideLabel="見本" expanded onExpandedChange={vi.fn()} preview={content} aside={null}>宛先</DetailColumns>)
  act(() => vi.advanceTimersByTime(50))
  expect(scroll).not.toHaveBeenCalled()
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers()
})

it('広幅で入口が隠れている場合は、expandedが変わってもページを動かさない', () => {
  vi.useFakeTimers()
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
  const content = <div data-line-preview-part="device-frame">見本</div>
  const { rerender } = render(<DetailColumns asideLabel="見本" expanded={false} onExpandedChange={vi.fn()} aside={content}>本文</DetailColumns>)
  const button = screen.getByRole('button', { name: '見本' })
  button.parentElement!.style.display = 'none'
  fireEvent.click(button)
  rerender(<DetailColumns asideLabel="見本" expanded onExpandedChange={vi.fn()} aside={content}>本文</DetailColumns>)
  act(() => vi.advanceTimersByTime(50))
  expect(scroll).not.toHaveBeenCalled()
  vi.restoreAllMocks(); vi.useRealTimers()
})
