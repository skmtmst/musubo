import { test } from 'node:test'
import assert from 'node:assert/strict'
import { instagramInboxMock } from './instagram-inbox-mock.mjs'
const query = new URLSearchParams({ lineAccountId: 'store-b', instagramId: 'business-b' })
test('IG見本は指定した店・受信先を返す', () => {
  const row = instagramInboxMock('GET', '/api/instagram/inbox', query, 'ready').body.data.conversations[0]
  assert.equal(row.lineAccountId, 'store-b')
  assert.equal(row.instagramId, 'business-b')
  assert.equal(row.channel, 'instagram')
})
test('結果不明では再送の操作を許可しない', () => {
  const pending = instagramInboxMock('GET', '/api/instagram/conversations/person', query, 'unknown').body.data.pendingReply
  assert.equal(pending.canResolveNotSent, false)
  assert.equal(instagramInboxMock('POST', '/api/instagram/messages/m/reply', query, 'unknown').status, 502)
  assert.equal(instagramInboxMock('POST', '/api/instagram/conversations/person/resolve', query, 'unknown').status, 409)
})
test('設定なしでは既存撮影へ干渉しない', () => {
  assert.equal(instagramInboxMock('GET', '/api/instagram/inbox-status', query, ''), null)
})
test('失敗見本でもプリフライトと接続設定を上書きしない', () => {
  assert.equal(instagramInboxMock('OPTIONS', '/api/instagram/inbox', query, 'error'), null)
  assert.equal(instagramInboxMock('GET', '/api/instagram/connections', query, 'error'), null)
})
