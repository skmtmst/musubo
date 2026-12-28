/** ログインでつないだ AI の見本。引数の無いつなぐ依頼は、本物と同じく受け付けない。 */
const CONNECTIONS = [{ id: 'aic-1', name: 'Claude', accounts: [{ id: 'acc-1', name: '見本 アカウント' }], expiresAt: '2027-01-15T00:00:00.000Z', lastUsedAt: '2026-10-15T13:45:00.000Z', status: 'active', version: 1, ready: true }]
const LOGS = [{ id: 'aio-1', at: '2026-10-15T13:41:00.000Z', connectionId: 'aic-1', connectionName: 'Claude', kind: 'prepare', result: 'ok', summary: '座席を6つ', savedAt: '2026-10-15T13:45:00.000Z' }]

export function aiConnectMock(method, pathname, query) {
  if (method !== 'GET') return null
  const ok = (data) => ({ status: 200, body: { success: true, data } })
  if (pathname === '/api/ai-connect/connections') return ok(CONNECTIONS)
  if (pathname === '/api/ai-connect/logs') return ok({ items: LOGS, total: LOGS.length })
  if (pathname !== '/api/ai-connect/request') return null
  return query.get('client_id') ? ok({ app: 'Claude', host: 'claude.ai', denyUrl: 'https://claude.ai/' })
    : { status: 400, body: { success: false, error: 'つなぐ依頼を確かめられませんでした' } }
}
