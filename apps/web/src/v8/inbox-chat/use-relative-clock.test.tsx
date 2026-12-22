// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import { useRelativeClock } from './use-relative-clock'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })
test('終了時に時計と復帰の監視を解除する', () => {
  vi.useFakeTimers()
  const remove = vi.spyOn(document, 'removeEventListener')
  const { unmount } = renderHook(useRelativeClock)
  expect(vi.getTimerCount()).toBe(1)
  unmount()
  expect(vi.getTimerCount()).toBe(0)
  expect(remove).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
})
test('毎分の更新より先に再描画しても現在時刻を返す', () => {
  let now = 1000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const { result, rerender } = renderHook(useRelativeClock)
  expect(result.current).toBe(1000)
  now = 2000
  act(() => rerender())
  expect(result.current).toBe(2000)
})
