import { afterEach, expect, test, vi } from 'vitest'
import { LineHarness } from '../src/client.js'
afterEach(() => vi.unstubAllGlobals())
test('個別送信は受付キーを付け、呼出者が再送キーを指定できる', async () => {
  const keys: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    const key = new Headers(init.headers).get('Idempotency-Key') ?? ''
    keys.push(key)
    return Response.json({ success: true, data: { messageId: 'm' } }, { status: key ? 200 : 400 })
  }))
  const client = new LineHarness({ apiUrl: 'https://test.invalid', apiKey: 'key' })
  await client.friends.sendMessage('f', 'hello')
  await client.friends.sendMessage('f', 'hello', 'text', undefined, { idempotencyKey: '11111111-1111-4111-8111-111111111111' })
  await client.sendTextToFriend('f', 'hello', { idempotencyKey: '11111111-1111-4111-8111-111111111111' })
  await client.sendFlexToFriend('f', '{}', { idempotencyKey: '22222222-2222-4222-8222-222222222222' })
  expect(keys).toEqual([expect.stringMatching(/.+/), '11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'])
})

test('空の受付キーは生成し、不正形式は送信前に拒否する', async () => {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ success: true, data: { messageId: 'm' } }))
  vi.stubGlobal('fetch', fetcher)
  const client = new LineHarness({ apiUrl: 'https://test.invalid', apiKey: 'key' })
  for (const idempotencyKey of ['', '   ']) {
    await client.friends.sendMessage('f', 'hi', 'text', undefined, { idempotencyKey })
    expect(new Headers(fetcher.mock.calls.at(-1)![1].headers).get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/)
  }
  await expect(client.friends.sendMessage('f', 'hi', 'text', undefined, { idempotencyKey: 'invalid' })).rejects.toThrow('UUID')
  expect(fetcher).toHaveBeenCalledTimes(2)
})
