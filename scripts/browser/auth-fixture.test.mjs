import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from '@playwright/test'
import { fulfillAuthFixture } from './auth-fixture.mjs'

async function withServer(handler, run) {
  const server = createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const browser = await chromium.launch()
  try { await run(await browser.newPage(), port) } finally {
    await browser.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

test('通知の取得は転送先の接続切断で失敗せず、共通の偽APIの応答を返す', async () => {
  await withServer((request) => request.socket.resetAndDestroy(), async (page, port) => {
    let transportError
    await page.route('**/api/**', async route => {
      try { await fulfillAuthFixture(route, port) } catch (error) {
        transportError = error.message
        await route.fulfill({ status: 503, json: { success: false } })
      }
    })
    const response = await page.goto(`http://127.0.0.1:${port}/api/notifications/center?lineAccountId=visual-qa-account&limit=1`)
    assert.equal(response.status(), 200, transportError)
    assert.equal((await response.json()).success, true)
  })
})

test('書き込みは本文を保ち、転送先へ1回だけ送る', async () => {
  let writes = 0, body = ''
  await withServer((request, response) => {
    if (request.url === '/') { response.end('<html></html>'); return }
    writes++
    request.on('data', chunk => { body += chunk })
    request.on('end', () => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{"success":true}') })
  }, async (page, port) => {
    await page.route('**/api/**', route => fulfillAuthFixture(route, port))
    await page.goto(`http://127.0.0.1:${port}/`)
    const result = await page.evaluate(async () => (await fetch('/api/auth/test', { method: 'POST', body: '{"value":"kept"}' })).json())
    assert.equal(result.success, true)
    assert.equal(writes, 1)
    assert.equal(body, '{"value":"kept"}')
  })
})

test('別のオリジンの認証情報付き取得でもログイン情報を読める', async () => {
  await withServer((request, response) => {
    if (request.url === '/') response.end('<html></html>')
    else request.socket.resetAndDestroy()
  }, async (page, port) => {
    await page.route('**/api/**', route => fulfillAuthFixture(route, port))
    await page.goto(`http://localhost:${port}/`)
    const data = await page.evaluate(async port => {
      const response = await fetch(`http://127.0.0.1:${port}/api/auth/session`, { credentials: 'include' })
      return response.json()
    }, port)
    assert.equal(data.success, true)
    assert.equal(data.data.platformAdmin, true)
  })
})
