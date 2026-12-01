// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({ list: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { chats: { list: fx.list } }, fetchApi: vi.fn() }))
vi.mock('@/lib/api/helpers/gap1', () => ({ inboxRoutingApi: { get: vi.fn(async () => ({ data: { enabled: false } })) } }))
import { useInboxLists } from './use-inbox-lists'

it('既読の保存中に絞り込みを変えても新しい一覧を読み終える', async () => {
  let finishFiltered!: (value: unknown) => void
  const row = { id: 'f1', isUnread: true, unreadCount: 3, lastMessageAt: '2026-01-01', status: 'unread' }
  fx.list.mockImplementation((params: { status?: string }) => params.status ? new Promise(resolve => { finishFiltered = resolve }) : Promise.resolve({ success: true, data: [row] }))
  const common = { CHAT_PAGE_SIZE: 30, EMAIL_PAGE_SIZE: 30, nameQuery: '', selectedAccountId: null, emailInboxEnabled: false, assigneeFilter: 'all', unreadOnly: false, quickFilter: 'all' as const, setError: vi.fn() }
  const { result, rerender } = renderHook(({ statusFilter }) => useInboxLists({ ...common, statusFilter }), { initialProps: { statusFilter: 'all' as 'all' | 'resolved' } })
  await waitFor(() => expect(result.current.loading).toBe(false))
  let finishRead!: () => void
  act(() => { finishRead = result.current.beginChatRead('f1') })
  rerender({ statusFilter: 'resolved' })
  await waitFor(() => expect(finishFiltered).toBeDefined())
  const completeFiltered = finishFiltered
  act(() => finishRead())
  await act(async () => completeFiltered({ success: true, data: [] }))
  expect(result.current.chatListCompletedKey).toBe(result.current.listFilterKey)
  expect(result.current.loading).toBe(false)
  expect(result.current.chats).toEqual([])
})

it('続きを読み込んだ会話を開いても一覧の追加分を保つ', async () => {
  const first = { id: 'f1', isUnread: true, unreadCount: 3, lastMessageAt: '2026-01-02', status: 'unread' }
  const second = { id: 'f2', isUnread: true, unreadCount: 1, lastMessageAt: '2026-01-01', status: 'unread' }
  fx.list.mockImplementation((params: { beforeId?: string }) => Promise.resolve({ success: true, data: params.beforeId ? [second] : [first] }))
  const options = { CHAT_PAGE_SIZE: 1, EMAIL_PAGE_SIZE: 30, nameQuery: '', selectedAccountId: null, emailInboxEnabled: false, statusFilter: 'all' as const, assigneeFilter: 'all', unreadOnly: false, quickFilter: 'all' as const, setError: vi.fn() }
  const { result } = renderHook(() => useInboxLists(options))
  await waitFor(() => expect(result.current.loading).toBe(false))
  await act(async () => result.current.loadMoreChats())
  expect(result.current.chats.map(row => row.id)).toEqual(['f1', 'f2'])
  let finish!: (success?: boolean) => void
  act(() => { finish = result.current.beginChatRead('f2') })
  await act(async () => { finish(true) })
  await waitFor(() => expect(result.current.chats.map(row => row.id)).toEqual(['f1', 'f2']))
  expect(result.current.chats.find(row => row.id === 'f2')?.isUnread).toBe(false)
})

it('未読のみでは既読にすると一覧から消える', async () => {
  const row = { id: 'f1', isUnread: true, unreadCount: 3, lastMessageAt: '2026-01-01', status: 'unread' }
  fx.list.mockResolvedValue({ success: true, data: [row] })
  const options = { CHAT_PAGE_SIZE: 30, EMAIL_PAGE_SIZE: 30, nameQuery: '', selectedAccountId: null, emailInboxEnabled: false, statusFilter: 'all' as const, assigneeFilter: 'all', unreadOnly: true, quickFilter: 'all' as const, setError: vi.fn() }
  const { result } = renderHook(() => useInboxLists(options))
  await waitFor(() => expect(result.current.chats).toHaveLength(1))
  let finish!: (success?: boolean) => void
  act(() => { finish = result.current.beginChatRead('f1') })
  expect(result.current.chats).toHaveLength(0)
  fx.list.mockResolvedValue({ success: true, data: [] })
  await act(async () => finish(true))
  expect(result.current.chats).toHaveLength(0)
})

it('既読の保存が終わっても読み込み中の応答を反映する', async () => {
  const row = { id: 'f1', isUnread: true, unreadCount: 3, lastMessageAt: '2026-01-01', status: 'unread' }
  const newer = { ...row, id: 'f2' }
  let finishLoad!: (value: unknown) => void
  let calls = 0
  fx.list.mockImplementation(() => ++calls === 2 ? new Promise(resolve => { finishLoad = resolve }) : Promise.resolve({ success: true, data: [row] }))
  const options = { CHAT_PAGE_SIZE: 30, EMAIL_PAGE_SIZE: 30, nameQuery: '', selectedAccountId: null, emailInboxEnabled: false, statusFilter: 'all' as const, assigneeFilter: 'all', unreadOnly: false, quickFilter: 'all' as const, setError: vi.fn() }
  const { result } = renderHook(() => useInboxLists(options))
  await waitFor(() => expect(result.current.loading).toBe(false))
  let finish!: (success?: boolean) => void
  act(() => { finish = result.current.beginChatRead('f1'); void result.current.loadChats() })
  await waitFor(() => expect(result.current.loading).toBe(true))
  await act(async () => finish(true))
  expect(result.current.loading).toBe(true)
  await act(async () => finishLoad({ success: true, data: [row, newer] }))
  expect(result.current.chats.map(chat => chat.id)).toEqual(['f1', 'f2'])
  expect(result.current.chats[0].isUnread).toBe(false)
  expect(result.current.loading).toBe(false)
})
