import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accountEmailInboxMock } from './account-email-inbox-mock.mjs'
const query = new URLSearchParams()
test('店の接続・一覧・本文は同じ店と接続世代で、受信専用を返す', () => {
  const connection = accountEmailInboxMock('GET', '/api/account-email/A/connection', query, 'connected').body.data
  const list = accountEmailInboxMock('GET', '/api/account-email/A/inbox', query, 'connected').body.data
  const thread = accountEmailInboxMock('GET', `/api/account-email/A/threads/${list.items[0].threadId}`, query, 'connected').body.data
  assert.equal(list.items[0].accountId, 'A'); assert.equal(thread.accountId, 'A')
  assert.equal(thread.connectionId, connection.connectionId); assert.equal(thread.canReply, false)
})
test('確認前・解除後は本文を返さず共有メール口に触らない', () => {
  for (const state of ['setup', 'pending', 'revoked', 'disconnected']) assert.equal(accountEmailInboxMock('GET', '/api/account-email/A/threads/any', query, state).status, 404)
  assert.equal(accountEmailInboxMock('GET', '/api/support/inbox', query, 'connected'), null)
})

test('ブラウザの事前確認は共通CORS処理へ渡す', () => { assert.equal(accountEmailInboxMock('OPTIONS', '/api/account-email/A/inbox', query, 'connected'), null) })

test('状態を指定しない通常巡回では未接続を返し、本文や更新の見本は有効にしない', () => {
  const response = accountEmailInboxMock('GET', '/api/account-email/A/connection', query, '')
  assert.equal(response.status, 200)
  assert.equal(response.body.data.status, 'disconnected')
  assert.equal(response.body.data.address, null)
  for (const [method, path] of [['GET', 'inbox'], ['GET', 'threads/any'], ['POST', 'connection'], ['DELETE', 'connection']]) {
    assert.equal(accountEmailInboxMock(method, `/api/account-email/A/${path}`, query, ''), null)
  }
})
