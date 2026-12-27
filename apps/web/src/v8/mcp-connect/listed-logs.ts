import { mcpApi, type McpConnection } from './api'
import { fromLogin, keyLog, loginLog, type ListedConnection, type ListedLog } from './listed'
import { loginApi } from './login-api'

export interface ListedLogQuery { connection: string; way: string; what: string; days: number; page: number; size: number }
export interface ListedLogPage { items: ListedLog[]; total: number; connection: ListedConnection | null }

/** サーバーが1回で返す件数の上限。 */
const CHUNK = 200
const RESULTS = ['refused', 'error']
const KEY_ONLY = ['draft', 'send_request']
const LOGIN_ONLY = ['input', 'saved']

type Page = { items: ListedLog[]; total: number; connection: McpConnection | null }
const NONE: Page = { items: [], total: 0, connection: null }

/** 新しい順に、先頭から need 件までを読む。 */
async function head(need: number, read: (page: number, limit: number) => Promise<Page>): Promise<Page> {
  const first = await read(1, Math.min(need, CHUNK))
  const items = [...first.items]
  for (let page = 2; items.length < Math.min(need, first.total) && page <= Math.ceil(need / CHUNK); page += 1) items.push(...(await read(page, CHUNK)).items)
  return { ...first, items }
}

/** 鍵とログインの記録を、時刻の新しい順に1つへ混ぜて、その頁だけを返す。 */
export async function readListedLogs(accountId: string, query: ListedLogQuery): Promise<ListedLogPage> {
  const result = RESULTS.includes(query.what) ? query.what : ''
  const kind = result ? '' : query.what
  const need = query.page * query.size
  const login = query.way === 'login'
  const [keys, logins, known] = await Promise.all([
    login || LOGIN_ONLY.includes(kind) ? NONE : head(need, async (page, limit) => {
      const { data } = await mcpApi.logs(accountId, { connectionId: query.connection || undefined, result, kind, days: query.days, page, limit })
      return { items: data.items.map(keyLog), total: data.total, connection: data.connection ?? null }
    }),
    (query.connection && !login) || KEY_ONLY.includes(kind) ? NONE : head(need, async (page, limit) => {
      const { data } = await loginApi.logs(accountId, { connectionId: query.connection || undefined, result, kind, days: query.days, page, limit })
      return { items: data.items.map(loginLog), total: data.total, connection: null }
    }),
    login && query.connection ? loginApi.list(accountId).then((res) => res.data.find((item) => item.id === query.connection) ?? null) : null,
  ])
  const items = [...keys.items, ...logins.items].sort((a, b) => b.at.localeCompare(a.at)).slice(need - query.size, need)
  return { items, total: keys.total + logins.total, connection: known ? fromLogin(known) : keys.connection }
}
