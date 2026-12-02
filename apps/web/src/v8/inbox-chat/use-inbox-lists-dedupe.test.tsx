// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LIST_REQUEST_TIMEOUT_MS } from '@/lib/request-timeout'
import { useInboxLists } from './use-inbox-lists'
import { useInboxEmails } from './use-inbox-emails'

const fx = vi.hoisted(() => ({ list: vi.fn(), routing: vi.fn(), overdue: vi.fn(), fetchApi: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { chats: { list: fx.list } }, fetchApi: fx.fetchApi }))
vi.mock('@/lib/api/helpers/gap1', () => ({ inboxRoutingApi: { get: fx.routing, listByDeadline: fx.overdue } }))
const options: Parameters<typeof useInboxLists>[0] = { CHAT_PAGE_SIZE: 200, nameQuery: '', selectedAccountId: 'a', statusFilter: 'all' as const, assigneeFilter: 'all', unreadOnly: false, quickFilter: 'all' as const, sort: 'unread_first' as const, setError: vi.fn() }
const sampleChat = { id: 'chat-1' } as never
const sampleEmail = { id: 'mail-1' } as never
beforeEach(() => {
  vi.clearAllMocks()
  fx.list.mockResolvedValue({ success: true, data: [sampleChat] })
  fx.overdue.mockResolvedValue({ total: 2 })
  fx.fetchApi.mockResolvedValue({ success: true, data: { items: [sampleEmail], summary: { total: 1 } } })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it('既定の条件では期限設定を待たずに一覧を始め、設定確定後も二重取得せず期限超過数を1回取る', async () => {
  let resolve!: (value: unknown) => void
  fx.routing.mockReturnValue(new Promise(r => { resolve = r }))
  const { result } = renderHook(() => useInboxLists(options))
  await waitFor(() => expect(result.current.chats).toHaveLength(1))
  expect(fx.list).toHaveBeenCalledTimes(1)
  expect(fx.list.mock.calls[0][0]).toMatchObject({ accountId: 'a', limit: 200 })
  await act(async () => resolve({ data: { enabled: true } }))
  await waitFor(() => expect(fx.overdue).toHaveBeenCalledTimes(1))
  expect(fx.list).toHaveBeenCalledTimes(1)
  expect(result.current.slaEnabled).toBe(true)
})

it('期限設定の取得が失敗しても、期限なしとして一覧を読み込む', async () => {
  fx.routing.mockRejectedValue(new Error('network error'))
  const { result } = renderHook(() => useInboxLists({ ...options, quickFilter: 'overdue' }))
  await waitFor(() => expect(result.current.chats).toHaveLength(1))
  expect(result.current.slaEnabled).toBe(false)
  expect(fx.list).toHaveBeenCalledTimes(1)
  expect(fx.list.mock.calls[0][0]).toMatchObject({ accountId: 'a', quickFilter: 'overdue' })
})

it('期限設定の応答が返らないままでも、既定の一覧はそのまま表示し、期限依存の条件も時間切れ後に期限なしで読み込む', async () => {
  vi.useFakeTimers()
  fx.routing.mockReturnValue(new Promise(() => {}))
  const defaultView = renderHook(() => useInboxLists(options))
  await act(async () => { await Promise.resolve() })
  expect(fx.list).toHaveBeenCalledTimes(1)
  expect(defaultView.result.current.chats).toHaveLength(1)
  defaultView.unmount()

  fx.list.mockClear()
  const overdueView = renderHook(() => useInboxLists({ ...options, quickFilter: 'overdue' }))
  await act(async () => { await Promise.resolve() })
  expect(fx.list).not.toHaveBeenCalled()
  await act(async () => { await vi.advanceTimersByTimeAsync(LIST_REQUEST_TIMEOUT_MS) })
  expect(fx.list).toHaveBeenCalledTimes(1)
  expect(fx.list.mock.calls[0][0]).toMatchObject({ accountId: 'a', quickFilter: 'overdue' })
  expect(overdueView.result.current.chats).toHaveLength(1)
  expect(overdueView.result.current.slaEnabled).toBe(false)
})

it('検索・担当・並び・アカウントが変わると新しい条件で取り直す', async () => {
  fx.routing.mockResolvedValue({ data: { enabled: false } })
  const { rerender } = renderHook(props => useInboxLists(props), { initialProps: options })
  await waitFor(() => expect(fx.list).toHaveBeenCalledTimes(1))
  rerender({ ...options, assigneeFilter: 'staff-b' })
  await waitFor(() => expect(fx.list).toHaveBeenLastCalledWith(expect.objectContaining({ operatorId: 'staff-b' })))
  rerender({ ...options, nameQuery: '山田' })
  await waitFor(() => expect(fx.list).toHaveBeenLastCalledWith(expect.objectContaining({ q: '山田' })))
  rerender({ ...options, nameQuery: '山田', sort: 'latest' })
  await waitFor(() => expect(fx.list).toHaveBeenLastCalledWith(expect.objectContaining({ q: '山田', sort: 'latest' })))
  rerender({ ...options, selectedAccountId: 'b' })
  await waitFor(() => expect(fx.list).toHaveBeenLastCalledWith(expect.objectContaining({ accountId: 'b' })))
  expect(fx.routing).toHaveBeenCalledWith('b')
})

it.each([
  { sort: 'latest' as const, quickFilter: 'all' as const },
  { sort: 'unread_first' as const, quickFilter: 'overdue' as const },
])('sort=$sort quickFilter=$quickFilter で期限設定が有効になってもメール一覧を二重に取らない', async ({ sort, quickFilter }) => {
  let resolve!: (value: unknown) => void
  fx.routing.mockReturnValue(new Promise(r => { resolve = r }))
  const { result } = renderHook(() => {
    const chats = useInboxLists({ ...options, sort, quickFilter })
    const emails = useInboxEmails({ selectedAccountId: 'a', enabled: true, sharedEnabled: true, storeAccountId: null, statusFilter: 'all', nameQuery: '', assigneeFilter: 'all', unreadOnly: false, quickFilter, sort, pageSize: 30 })
    return { chats, emails }
  })
  await waitFor(() => expect(result.current.emails.allEmailItems).toHaveLength(1))
  expect(fx.fetchApi).toHaveBeenCalledTimes(1)
  await act(async () => resolve({ data: { enabled: true } }))
  await waitFor(() => expect(result.current.chats.chats).toHaveLength(1))
  expect(fx.fetchApi).toHaveBeenCalledTimes(1)
  expect(result.current.emails.emailLoaded).toBe(true)
})
