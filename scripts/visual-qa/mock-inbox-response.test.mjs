import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { writeInboxMockResponse } from './mock-inbox-response.mjs'

for (const status of [200, 503]) {
  test(`受信箱の見本のHTTP状態${status}と本文を保持する`, async () => {
    const body = { success: status === 200, data: { channel: 'email' } }
    const server = createServer((_req, res) => writeInboxMockResponse(res, { status, body }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const result = await fetch(`http://127.0.0.1:${server.address().port}`)
      assert.equal(result.status, status)
      assert.equal(result.headers.get('content-type'), 'application/json')
      assert.deepEqual(await result.json(), body)
    } finally { await new Promise(resolve => server.close(resolve)) }
  })
}
test('対象外の見本では既存の応答へ進む', () => {
  assert.equal(writeInboxMockResponse({}, null), false)
})
