// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readBrowserDraft } from './use-browser-draft'

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
})

describe('ブラウザ下書きの破損データ', () => {
  it('readBrowserDraft は savedAt が 0 以下や非有限、配列などの破損データを無視する', () => {
    localStorage.setItem('k-zero', JSON.stringify({ savedAt: 0, value: { a: 1 } }))
    localStorage.setItem('k-neg', JSON.stringify({ savedAt: -100, value: { a: 1 } }))
    localStorage.setItem('k-arr', JSON.stringify([1, 2, 3]))
    expect(readBrowserDraft('k-zero')).toBeNull()
    expect(readBrowserDraft('k-neg')).toBeNull()
    expect(readBrowserDraft('k-arr')).toBeNull()
  })
})
