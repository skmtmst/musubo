import { beforeEach, expect, it, vi } from 'vitest'

/* AI の操作の記録の口：Worker は account_id のクエリが無いと 400 account_id_required で断る。 */
const fetchApi = vi.hoisted(() => vi.fn(async () => ({ success: true, data: { items: [], total: 0, connection: null } })))
vi.mock('@/lib/api', () => ({ fetchApi }))
import { mcpApi } from './api'

beforeEach(() => fetchApi.mockClear())

it('操作記録の読み込みに選んでいるアカウントを account_id で付ける', async () => {
  await mcpApi.logs('acc 1', { connectionId: 'mcp-1', days: 7, page: 1, limit: 20 })
  const url = new URL(String((fetchApi.mock.calls[0] as unknown[])[0]), 'http://worker.test')
  expect(url.pathname).toBe('/api/mcp-connections/logs')
  expect(url.searchParams.get('account_id')).toBe('acc 1')
  expect(url.searchParams.get('connectionId')).toBe('mcp-1')
})

it('接続作成は選択中の店と有効期間をWorkerの契約で送る', async () => {
 await mcpApi.create({name:'AI',level:'read',accountIds:['acc 1'],expiresInDays:30})
 const [path,options]=fetchApi.mock.calls[0] as unknown as [string,{body:string}]
 expect(new URL(path,'http://worker.test').searchParams.get('account_id')).toBe('acc 1')
 expect(JSON.parse(options.body)).toEqual({name:'AI',level:'read',accountIds:['acc 1'],expiryDays:30})
})
it('停止と鍵の再発行にも選択中の店を付ける',async()=>{
 await mcpApi.stop('id',1,'acc 1')
 await mcpApi.rotate('id',1,'acc 1','token')
 for(const call of fetchApi.mock.calls){
  expect(new URL(String((call as unknown[])[0]),'http://worker.test').searchParams.get('account_id')).toBe('acc 1')
 }
})
