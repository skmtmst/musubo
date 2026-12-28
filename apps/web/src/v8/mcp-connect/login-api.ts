import { fetchApi } from '@/lib/api'
import { MCP_STEP_UP } from './api'

/** ログインでつないだ AI の口。鍵でつないだ AI（api.ts）とは別の表で、画面では1つの一覧に並べる。 */
type Result<T> = { success: true; data: T }
const e = encodeURIComponent

export interface LoginConnection {
  id: string
  name: string
  accounts: Array<{ id: string; name: string }>
  expiresAt: string
  lastUsedAt: string | null
  status: 'active' | 'stopped' | 'expired'
  version: number
  /** AI の方が鍵を受け取り終えて、使えるようになった。 */
  ready: boolean
}
export interface LoginLog {
  id: string
  at: string
  connectionId: string
  connectionName: string
  kind: string
  result: string
  summary: string
  /** 人が保存した時刻。まだなら null。 */
  savedAt: string | null
}
export interface ConnectRequest {
  app: string
  host: string
  /** パソコンの中のアプリへ戻る。どのアプリかは確かめられない。 */
  desktop: boolean
  denyUrl: string
}

export const loginApi = {
  list: (accountId: string) => fetchApi<Result<LoginConnection[]>>(`/api/ai-connect/connections?account_id=${e(accountId)}`),
  stop: (id: string, expectedVersion: number, accountId: string) =>
    fetchApi<Result<LoginConnection>>(`/api/ai-connect/connections/${e(id)}/stop?account_id=${e(accountId)}`, { method: 'POST', body: JSON.stringify({ expectedVersion }) }),
  logs: (accountId: string, query: { connectionId?: string; result?: string; kind?: string; days: number; page: number; limit: number }) => {
    const q = new URLSearchParams({ account_id: accountId, days: String(query.days), page: String(query.page), limit: String(query.limit) })
    if (query.connectionId) q.set('connectionId', query.connectionId)
    if (query.result) q.set('result', query.result)
    if (query.kind) q.set('kind', query.kind)
    return fetchApi<Result<{ items: LoginLog[]; total: number }>>(`/api/ai-connect/logs?${q}`)
  },
  /** AI のアプリが付けた引数を、そのまま確かめてもらう。 */
  request: (search: string) => fetchApi<Result<ConnectRequest>>(`/api/ai-connect/request${search}`, { cache: 'no-store' }),
  approve: (accountId: string, search: string, expiryDays: number, stepUpToken?: string) =>
    fetchApi<Result<{ redirectUrl: string }>>(`/api/ai-connect/approve?account_id=${e(accountId)}`, {
      method: 'POST',
      body: JSON.stringify({ ...Object.fromEntries(new URLSearchParams(search)), expiryDays }),
      ...(stepUpToken ? { headers: { 'X-Step-Up-Token': stepUpToken } } : {}),
    }),
}
export { MCP_STEP_UP }
