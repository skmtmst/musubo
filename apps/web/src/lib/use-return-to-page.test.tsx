// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useReturnToPage } from './use-return-to-page'

afterEach(() => { cleanup(); vi.useRealTimers() })

it('戻る合図が2つ続けて来ても1回だけ呼び、次に戻った時はまた呼ぶ', () => {
  vi.useFakeTimers()
  const callback = vi.fn()
  const { unmount } = renderHook(() => useReturnToPage(callback))
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
  expect(callback).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(1_000)
  window.dispatchEvent(new Event('focus'))
  expect(callback).toHaveBeenCalledTimes(2)
  unmount()
  vi.advanceTimersByTime(1_000)
  window.dispatchEvent(new Event('focus'))
  expect(callback).toHaveBeenCalledTimes(2)
})
