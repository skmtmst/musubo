import { afterEach, describe, expect, it, vi } from 'vitest'
import { Hono } from '../../../../../worker/node_modules/hono'
import { inputJsonBoundary, validatedInputBody } from '../../../../../worker/src/lib/input-errors'
import { fetchApi } from './request'
import { chatsMethods } from '../features/chats'
import { broadcastsMethods } from '../features/broadcasts'

afterEach(() => vi.unstubAllGlobals())

function capture() {
  const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    Response.json({ success: true }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('本文のない更新をJSONで送る', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'post'])('%s の未指定・undefined・nullを空オブジェクトにする', async method => {
    const fetch = capture()
    for (const options of [{ method }, { method, body: undefined }, { method, body: null }]) {
      await fetchApi('/api/example', options)
    }
    for (const [, init] of fetch.mock.calls) {
      expect(init?.body).toBe('{}')
      expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json')
      expect(init?.credentials).toBe('include')
    }
  })

  it.each(['GET', 'HEAD'])('%sには本文とJSONヘッダーを付けない', async method => {
    const fetch = capture()
    await fetchApi('/api/example', { method })
    expect(fetch.mock.calls[0][1]?.body).toBeUndefined()
    expect(new Headers(fetch.mock.calls[0][1]?.headers).has('Content-Type')).toBe(false)
  })

  it('メソッド省略もGETとして扱う', async () => {
    const fetch = capture()
    await fetchApi('/api/example')
    expect(fetch.mock.calls[0][1]?.body).toBeUndefined()
    expect(new Headers(fetch.mock.calls[0][1]?.headers).has('Content-Type')).toBe(false)
  })

  it('既存の本文を差し替えず、FormDataやBlobの形式はfetchに任せる', async () => {
    const fetch = capture()
    const form = new FormData()
    form.set('file', new Blob(['upload']), 'file.txt')
    for (const body of [form, new Blob(['binary']), new URLSearchParams({ name: 'value' }), new Uint8Array([1, 2]), '', '{"name":"value"}']) {
      await fetchApi('/api/example', { method: 'POST', body })
      const init = fetch.mock.calls.at(-1)![1]!
      expect(init.body).toBe(body)
      if (typeof body !== 'string') expect(new Headers(init.headers).has('Content-Type')).toBe(false)
    }
  })

  it.each([
    { 'content-type': 'text/plain', 'Idempotency-Key': 'key' },
    new Headers({ 'content-type': 'text/plain', 'Idempotency-Key': 'key' }),
    [['content-type', 'text/plain'], ['Idempotency-Key', 'key']] as [string, string][],
  ])('空JSONの形式を揃え、他の指定ヘッダーを残す', async headers => {
    const fetch = capture()
    await fetchApi('/api/example', { method: 'POST', headers })
    const sent = new Headers(fetch.mock.calls[0][1]?.headers)
    expect(sent.get('Content-Type')).toBe('application/json')
    expect(sent.get('Idempotency-Key')).toBe('key')
  })

  it('既存の文字列・Blobの本文と指定した形式を保つ', async () => {
    const fetch = capture()
    for (const body of ['text', new Blob(['binary'])]) {
      await fetchApi('/api/example', { method: 'PUT', body, headers: new Headers({ 'Content-Type': 'text/plain' }) })
      expect(fetch.mock.calls.at(-1)![1]?.body).toBe(body)
      expect(new Headers(fetch.mock.calls.at(-1)![1]?.headers).get('Content-Type')).toBe('text/plain')
    }
  })
})

// 業務処理や認証を偽装せず、実物のWorker入力検査までを照合する。
const operations = [
  ['/api/chats/chat-1/read', () => chatsMethods.chats.markRead('chat-1'), {}],
  ['/api/broadcasts/broadcast-1/test-send', () => broadcastsMethods.broadcasts.testSend('broadcast-1', ['friend-1']), { recipientIds: ['friend-1'] }],
  ['/api/broadcasts/broadcast-1/approval-cancel', () => broadcastsMethods.broadcasts.approval.cancel('broadcast-1'), {}],
  ['/api/coupons/coupon-1/stop', () => broadcastsMethods.coupons.stop('coupon-1'), {}],
] as const

it.each(operations)('%s の実ヘルパーがWorkerのJSON検査を通る', async (path, operation, sent) => {
  const app = new Hono()
  app.post(path, inputJsonBoundary(), c => c.json({ success: true, validated: validatedInputBody(c) ?? null }))
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => app.request(String(url), init))
  vi.stubGlobal('fetch', fetch)
  await expect(operation()).resolves.toMatchObject({ success: true, validated: sent })
  expect(fetch.mock.calls[0][1]?.body).toBe(JSON.stringify(sent))
  // JSONを名乗る空文字列・壊れたJSONを断る守りは変えない。
  for (const body of ['', '{broken']) {
    const response = await app.request(path, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_JSON' })
  }
})

it('Workerはストリーム自体がないPOSTを検査対象外にする（全経路が400とは限らない）', async () => {
  const app = new Hono()
  app.post('/api/example', inputJsonBoundary(), c => c.json({ validated: validatedInputBody(c) ?? null }))
  const response = await app.request('/api/example', { method: 'POST', headers: { 'Content-Type': 'application/json' } })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ validated: null })
})
