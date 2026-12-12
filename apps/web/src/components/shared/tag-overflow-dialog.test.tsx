// @vitest-environment happy-dom
import { Profiler } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setTestReducedMotion } from '@/test-utils/reduced-motion'
import TagOverflow from './tag-overflow'
import TagPill from './tag-pill'

beforeEach(() => setTestReducedMotion(false))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.documentElement.removeAttribute('data-theme')
})

it('閉じている初期描画では全件表示の窓による追加コミットを起こさない', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { width: this.tagName === 'BUTTON' ? 40 : 80, height: 20, top: 0, bottom: 20 } as DOMRect
  })
  const commits = vi.fn()
  render(
    <Profiler id="tag-row" onRender={commits}>
      <TagOverflow maxVisible={1}><span>VIP</span><span>会員</span></TagOverflow>
    </Profiler>,
  )
  await act(async () => { await Promise.resolve() })
  expect(commits).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('+Nから全件の窓を開き、閉じる動きを終えたあとも再び開ける', () => {
  vi.useFakeTimers()
  document.documentElement.dataset.theme = 'v8'
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  render(<TagOverflow maxVisible={0}><TagPill name="VIP" /><TagPill name="常連" /></TagOverflow>)
  const trigger = screen.getByRole('button', { name: 'すべてのタグ（ほか2件）' })
  fireEvent.click(trigger)
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText('VIP')).toBeTruthy()
  expect(within(dialog).getByText('常連')).toBeTruthy()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByRole('dialog').getAttribute('data-closing')).toBe('true')
  act(() => { vi.advanceTimersByTime(300) })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(trigger)
  expect(within(screen.getByRole('dialog')).getByText('VIP')).toBeTruthy()
})
