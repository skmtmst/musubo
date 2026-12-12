import { afterEach, beforeAll, expect, it, vi } from 'vitest'
let api: typeof import('../index').api
beforeAll(async () => { process.env.NEXT_PUBLIC_API_URL = 'https://worker.example.org'; ({ api } = await import('../index')) })
afterEach(() => vi.unstubAllGlobals())

it('店と接続を明示して解除し、失敗しても共有メールへ切り替えない', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response(JSON.stringify({ success: false, error: '接続が変わりました' }), { status: 409, headers: { 'content-type': 'application/json' } })
  }))
  await expect(api.accountEmail.disconnect('shop/a', 'old-connection')).rejects.toThrow()
  expect(calls).toHaveLength(1)
  expect(calls[0].url).toBe('https://worker.example.org/api/account-email/shop%2Fa/connection')
  expect(calls[0].init.method).toBe('DELETE')
  expect(new Headers(calls[0].init.headers).get('If-Match')).toBe('"old-connection"')
})

it('添付の本人確認トークンをダウンロード要求へ渡す', async () => {
  let received: RequestInit | undefined
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    received = init
    return new Response(JSON.stringify({ success: false, error: '見本の取得失敗' }), { status: 404, headers: { 'content-type': 'application/json' } })
  }))
  await expect(api.accountEmail.downloadAttachment('shop', 'file', 'memo.txt', { stepUpToken: 'sample-grant' })).rejects.toThrow()
  expect(new Headers(received?.headers).get('X-Step-Up-Token')).toBe('sample-grant')
})

it('店メールの既読保存は店と会話のパスへ空オブジェクト本文でPOSTする', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response(JSON.stringify({ success: true, data: { isUnread: false } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
  const res = await api.accountEmail.markRead('shop/a', 'thread/1')
  expect(res.success).toBe(true)
  expect(calls).toHaveLength(1)
  expect(calls[0].url).toBe('https://worker.example.org/api/account-email/shop%2Fa/threads/thread%2F1/read')
  expect(calls[0].init.method).toBe('POST')
  expect(calls[0].init.body).toBe('{}')
})
