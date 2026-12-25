import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const code = readFileSync(resolve(__dirname, '../../public/reopen-on-missing-part.js'), 'utf8')
const layout = readFileSync(resolve(__dirname, 'layout.tsx'), 'utf8')

/** 本物の窓の代わり。登録された見張りをそのまま呼べるようにする。 */
function open(storage: Map<string, string> | null) {
  const listeners = new Map<string, Array<(event: unknown) => void>>()
  const reload = vi.fn()
  const windowLike = { addEventListener: (name: string, fn: (event: unknown) => void) => listeners.set(name, [...(listeners.get(name) ?? []), fn]) }
  const sessionStorage = {
    getItem: (key: string) => { if (!storage) throw new Error('使えません'); return storage.get(key) ?? null },
    setItem: (key: string, value: string) => { if (!storage) throw new Error('使えません'); storage.set(key, value) },
  }
  new Function('window', 'location', 'sessionStorage', code)(windowLike, { origin: 'https://admin.example', reload }, sessionStorage)
  const emit = (name: string, event: unknown = {}) => listeners.get(name)?.forEach((fn) => fn(event))
  return { reload, emit, missing: (src = 'https://admin.example/_next/static/chunks/a.js') => emit('error', { target: { tagName: 'SCRIPT', src } }) }
}

describe('画面の部品を読めなかった時の開き直し', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('触る前に部品を読めなければ、少し待って1回だけ開き直す', () => {
    const page = open(new Map())
    page.missing(); page.missing()
    vi.advanceTimersByTime(1_999)
    expect(page.reload).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(page.reload).toHaveBeenCalledTimes(1)
  })

  it('3回開き直しても読めなければ、それ以上は開き直さない', () => {
    const storage = new Map<string, string>()
    for (const count of [1, 1, 1, 0]) {
      const page = open(storage)
      page.missing()
      vi.advanceTimersByTime(20_000)
      expect(page.reload).toHaveBeenCalledTimes(count)
    }
  })

  it.each(['pointerdown', 'keydown', 'input'])('%s の後は、入力を守るため開き直さない', (name) => {
    const before = open(new Map())
    before.emit(name); before.missing()
    const waiting = open(new Map())
    waiting.missing(); waiting.emit(name)
    vi.advanceTimersByTime(20_000)
    expect(before.reload).not.toHaveBeenCalled()
    expect(waiting.reload).not.toHaveBeenCalled()
  })

  it('画面の部品ではない読み込みの失敗と、ふつうのエラーでは何もしない', () => {
    const page = open(new Map())
    page.missing('https://static.line-scdn.net/liff.js')
    page.emit('error', { target: { tagName: 'IMG', src: 'https://admin.example/_next/static/media/a.png' } })
    page.emit('error', { target: {} })
    vi.advanceTimersByTime(20_000)
    expect(page.reload).not.toHaveBeenCalled()
  })

  it('回数を覚えられない端末では開き直さない', () => {
    const page = open(null)
    page.missing()
    vi.advanceTimersByTime(20_000)
    expect(page.reload).not.toHaveBeenCalled()
  })

  it('ほかの部品より先に、すべての画面で読む', () => {
    expect(layout).toContain('<script src="/reopen-on-missing-part.js" />')
  })
})
