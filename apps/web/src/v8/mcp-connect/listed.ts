import type { StatusBadgeTone } from '@/components/shared/status-badge'
import type { McpCallLog, McpConnection } from './api'
import type { LoginConnection, LoginLog } from './login-api'
import { callLabel } from './words'

/** 鍵とログイン、2つのつなぎ方を1つの表に並べるための形。 */
export type ListedLogin = LoginConnection & { way: 'login'; previousKeyExpiresAt: null }
export type ListedConnection = McpConnection | ListedLogin
export const isLogin = (connection: ListedConnection): connection is ListedLogin => 'way' in connection
export const fromLogin = (connection: LoginConnection): ListedLogin => ({ ...connection, way: 'login', previousKeyExpiresAt: null })
/** 使えるものを上に、その中はログインのつなぎ方を先に並べる。 */
export const mergeConnections = (logins: ListedLogin[], keys: McpConnection[]): ListedConnection[] =>
  [...logins, ...keys].sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active'))

/** 記録の1行。どちらのつなぎ方でも、同じ列に出す。 */
export interface ListedLog {
  id: string
  at: string
  connectionName: string
  summary: string
  state: { label: string; tone: StatusBadgeTone }
  /** 鍵の接続だけが持つ、配信の下書きなど。 */
  key: McpCallLog | null
}
export const keyLog = (log: McpCallLog): ListedLog => ({ id: log.id, at: log.at, connectionName: log.connectionName, summary: log.summary, state: callLabel(log.kind, log.result), key: log })
export const loginLog = (log: LoginLog): ListedLog => ({ id: log.id, at: log.at, connectionName: log.connectionName, summary: log.summary, state: loginLabel(log), key: null })

function loginLabel(log: LoginLog): ListedLog['state'] {
  if (log.result === 'refused') return { label: '断った', tone: 'warning' }
  if (log.result === 'rate_limited') return { label: '回数の上限', tone: 'warning' }
  if (log.result !== 'ok') return { label: '失敗', tone: 'danger' }
  if (log.kind === 'input') return log.savedAt ? { label: '入力→人が保存', tone: 'info' } : { label: '入力（未保存）', tone: 'neutral' }
  if (log.kind === 'manage') return { label: '接続', tone: 'neutral' }
  return { label: '読んだ', tone: 'neutral' }
}
