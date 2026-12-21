import { accountEmailFixtures } from '../../packages/shared/dist/account-email-fixtures.js'

/** 店メール専用の撮影口。本物の転送・送信・保存は行わない。 */
export function accountEmailInboxMock(method, pathname, query, mode = process.env.VISUAL_QA_ACCOUNT_EMAIL) {
  const match = /^\/api\/account-email\/([^/]+)\/(.+)$/.exec(pathname)
  if (!match || method === 'OPTIONS') return null
  // 通常の画面巡回も接続状態を読む。状態指定なしでは未接続の読み取りだけ返す。
  if (!mode && !(method === 'GET' && match[2] === 'connection')) return null
  mode ||= 'disconnected'
  const accountId = decodeURIComponent(match[1])
  const path = match[2]
  const fixture = accountEmailFixtures(accountId)
  const result = data => ({ status: 200, body: { success: true, data } })
  const fail = (status, error) => ({ status, body: { success: false, error } })
  if (mode === 'error') return fail(503, 'メールを取得できませんでした')
  if (method === 'GET' && path === 'connection') return result(fixture[mode] ?? fixture.connected)
  if (method === 'POST' && path === 'connection') return result(fixture.setup)
  if (method === 'DELETE' && path === 'connection') return result(fixture.revoked)
  if (method === 'POST' && path === 'connection/verify') return result(fixture.pending)
  const connected = ['connected', 'staff', 'automated', 'empty'].includes(mode)
  if (!connected) return fail(404, 'この接続のメールはまだ読めません')
  if (method === 'GET' && path === 'inbox') return result(mode === 'empty' || Number(query.get('offset') || 0) > 0 ? fixture.empty : fixture.inbox)
  if (method === 'GET' && path === `threads/${fixture.thread.thread.id}`) return result(fixture.thread)
  if (method === 'POST' && path.endsWith('/read')) return result({ isUnread: false })
  if (method === 'GET' && path.startsWith('attachments/')) return fail(403, '添付の保存には本人確認が必要です')
  return fail(404, 'メールが見つかりません')
}
