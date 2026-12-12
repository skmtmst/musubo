import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accountEmailInboxMock } from './account-email-inbox-mock.mjs'
import { inboxChannelsMock } from './inbox-channels-mock.mjs'
const query = new URLSearchParams({lineAccountId:'store-a',channel:'all'})
test('3経路の見本は明示した店と経路別の取得先を返す', () => {
  const result = inboxChannelsMock('GET','/api/chats',query,true)
  assert.deepEqual(result.data.map(row => row.channel),['line','instagram','email'])
  assert.ok(result.data.every(row => row.lineAccountId === 'store-a'))
  assert.equal(result.data[1].instagramId,'170000000000001')
  assert.equal(result.data[2].emailSource,'account')
  assert.equal(result.data[2].canReply,false)
})
test('件数と一覧は同じ経路を対象にする', () => {
  const q = new URLSearchParams({channel:'instagram'})
  const list = inboxChannelsMock('GET','/api/chats',q,true)
  const counts = inboxChannelsMock('GET','/api/chats/quick-counts',q,true)
  assert.equal(counts.data.all,list.data.length)
  assert.equal(counts.data.email.all,0)
  assert.equal(counts.data.line.all,0)
})
test('指定なしでは既存の撮影を変えない', () => {
  assert.equal(inboxChannelsMock('GET','/api/chats',query,false),null)
})

test('混在一覧の店メールを同じ世代の本文モックで開ける', () => {
  const row = inboxChannelsMock('GET', '/api/chats', query, true).data.find(row => row.channel === 'email')
  const connection = accountEmailInboxMock('GET', '/api/account-email/store-a/connection', query, 'connected').body.data
  const thread = accountEmailInboxMock('GET', `/api/account-email/store-a/threads/${row.threadId}`, query, 'connected')
  assert.equal(row.connectionId, connection.connectionId)
  assert.equal(thread.status, 200)
  assert.equal(thread.body.data.thread.id, row.threadId)
})

test('accountIdの別名でも一覧と本文が同じ店の接続を指す', () => {
  const q = new URLSearchParams({ accountId: 'store-alias', channel: 'email' })
  const row = inboxChannelsMock('GET', '/api/chats', q, true).data[0]
  const thread = accountEmailInboxMock('GET', `/api/account-email/store-alias/threads/${row.threadId}`, q, 'connected')
  assert.equal(row.lineAccountId, 'store-alias')
  assert.equal(thread.status, 200)
  assert.equal(thread.body.data.connectionId, row.connectionId)
})
