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
  await client.friends.sendMessage('f', 'hello', 'text', undefined, { idempotencyKey: 'retry-key' })
  await client.sendTextToFriend('f', 'hello', { idempotencyKey: 'retry-key' })
  await client.sendFlexToFriend('f', '{}', { idempotencyKey: 'flex-key' })
  expect(keys).toEqual([expect.stringMatching(/.+/), 'retry-key', 'retry-key', 'flex-key'])
})
