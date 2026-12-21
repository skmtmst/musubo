/*
 * V8 ガードの撮影準備（browser-env.mjs）の契約試験。ブラウザは要らない。
 *
 * 友だち詳細の右上が時々違うのは、Webフォントの来る前と来た後で
 * 文字の濃さが変わるため。撮る前に `document.fonts.ready` を待つ。
 */
import { describe, expect, it } from 'vitest'

// @ts-expect-error 画面確認用のスクリプトは素のJS。型定義は持たない。
import { openPage } from '../../apps/web/scripts/v8-guard/browser-env.mjs'

/* 本物のブラウザの代わりの stub。 */
function stubBrowser(options: { fontsReady?: boolean } = {}) {
  const { fontsReady = true } = options
  const calls: string[] = []
  let initFn: ((arg: unknown) => void) | null = null
  let initArg: unknown = null
  let fixedAt: unknown = null
  const routes: Array<{ matcher: unknown; handler: unknown }> = []
  const page = {
    route: async (matcher: unknown, handler: unknown) => {
      calls.push('route')
      routes.push({ matcher, handler })
    },
    close: async () => {
      calls.push('close')
    },
    clock: {
      setFixedTime: async (when: unknown) => {
        calls.push('setFixedTime')
        fixedAt = when
      },
    },
    addInitScript: async (fn: (arg: unknown) => void, arg: unknown) => {
      calls.push('addInitScript')
      initFn = fn
      initArg = arg
    },
    goto: async (url: string) => {
      calls.push(`goto:${url}`)
      return { status: () => 200 }
    },
    addStyleTag: async () => {},
    waitForTimeout: async () => {
      calls.push('waitForTimeout')
    },
    evaluate: async (fn: unknown) => {
      const source = typeof fn === 'function' ? Function.prototype.toString.call(fn) : String(fn)
      calls.push(`evaluate:${source.includes('fonts') ? 'fonts' : 'other'}`)
      if (!fontsReady) throw new Error('no fonts')
      return true
    },
  }
  return {
    calls,
    routes,
    fixedTime() {
      return fixedAt instanceof Date ? fixedAt.toISOString() : fixedAt
    },
    runInit(store: Record<string, string>, iframe = false) {
      if (!initFn) throw new Error('合言葉が置かれていない')
      const g = globalThis as Record<string, unknown>
      const prevWindow = g['window']
      const browserWindow: { top?: unknown } = {}
      browserWindow.top = iframe ? {} : browserWindow
      g['window'] = browserWindow
      const prev = g['localStorage']
      g['localStorage'] = { setItem: (k: string, v: string) => { store[k] = v } }
      try {
        initFn(initArg)
      } finally {
        g['localStorage'] = prev
        if (prevWindow === undefined) delete g['window']
        else g['window'] = prevWindow
      }
    },
    browser: {
      newPage: async () => page,
    },
  }
}

describe('ガードの撮影準備', () => {
  it('フォントが来るのを待ってから渡す', async () => {
    const stub = stubBrowser()
    const page = await openPage(stub.browser, { baseUrl: 'http://127.0.0.1:4310', route: '/friends/detail?id=f-1', width: 1440, stable: true })
    expect(page).toBeTruthy()
    expect(stub.calls).toContain('evaluate:fonts')
    const fontsAt = stub.calls.indexOf('evaluate:fonts')
    const waitedAt = stub.calls.indexOf('waitForTimeout')
    expect(fontsAt).toBeGreaterThan(waitedAt)
  })

  it('偽ログインと選択中アカウントだけを置き、旧テーマの値は書かない', async () => {
    const stub = stubBrowser()
    await openPage(stub.browser, { baseUrl: 'http://127.0.0.1:4310', route: '/friends', width: 1152, stable: true })
    const store: Record<string, string> = {}
    stub.runInit(store)
    expect(store).not.toHaveProperty('lh-admin-theme')
    expect(store['lh_selected_account']).toBe('visual-qa-account')
    expect(store['lh_csrf']).toBe('visual-qa-csrf')
  })

  it('見本のiframeには偽ログインと選択中アカウントを置かない', async () => {
    const stub = stubBrowser()
    await openPage(stub.browser, { baseUrl: 'http://127.0.0.1:4310', route: '/settings/customer-look', width: 1440 })
    const store: Record<string, string> = {}
    stub.runInit(store, true)
    expect(store).toEqual({})
  })

  it('フォントなし環境でも落とさない', async () => {
    const stub = stubBrowser({ fontsReady: false })
    const page = await openPage(stub.browser, { baseUrl: 'http://127.0.0.1:4310', route: '/friends', width: 1152, stable: true })
    expect(page).toBeTruthy()
  })

  it('時刻を決まった日時に固定する', async () => {
    const stub = stubBrowser()
    await openPage(stub.browser, { baseUrl: 'http://127.0.0.1:4310', route: '/friends/detail?id=f-1', width: 1440, stable: true })
    expect(stub.calls).toContain('setFixedTime')
    expect(stub.fixedTime()).toBe('2026-10-01T05:00:00.000Z')
  })

  it('安定化なしでは時計を触らない', async () => {
    const stub = stubBrowser()
    await openPage(stub.browser, { baseUrl: 'http://127.0.0.1:4310', route: '/friends', width: 1152 })
    expect(stub.calls).not.toContain('setFixedTime')
    expect(stub.calls).toContain('evaluate:fonts')
  })

  it('店のスタイルの読みを差し替える口を、画面を開く前に置く', async () => {
    const stub = stubBrowser()
    await openPage(stub.browser, { baseUrl: 'http://127.0.0.1:4310', route: '/ec-commerce', width: 1440 })
    expect(stub.routes).toHaveLength(1)
    const matcher = stub.routes[0].matcher as (url: URL) => boolean
    expect(matcher(new URL('http://127.0.0.1:8788/api/dashboard/style?accountId=a'))).toBe(true)
    expect(matcher(new URL('http://127.0.0.1:8788/api/friends'))).toBe(false)
    const routeAt = stub.calls.indexOf('route')
    const gotoAt = stub.calls.findIndex(call => call.startsWith('goto:'))
    expect(routeAt).toBeGreaterThanOrEqual(0)
    expect(routeAt).toBeLessThan(gotoAt)
  })

  it('開く途中で失敗したらページを閉じて失敗を返す', async () => {
    const stub = stubBrowser()
    const page = await stub.browser.newPage() as Record<string, unknown>
    page.goto = async () => { throw new Error('goto failed') }
    await expect(openPage(stub.browser, { baseUrl: 'http://127.0.0.1:4310', route: '/friends', width: 1152 })).rejects.toThrow('goto failed')
    expect(stub.calls).toContain('close')
  })
})
