// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({ list: vi.fn(), fetch: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { chats: { list: fx.list } }, fetchApi: fx.fetch }))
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
  expect(result.current.chats).toHaveLength(1)
  fx.list.mockResolvedValue({ success: true, data: [] })
  await act(async () => finish(true))
  expect(result.current.chats).toHaveLength(0)
})

it('既読の保存が終わっても読み込み中の応答を反映する', async () => {
  const row = { id: 'f1', isUnread: true, unreadCount: 3, lastMessageAt: '2026-01-01', status: 'unread' }
  const newer = { ...row, id: 'f2' }
  let finishLoad!: (value: unknown) => void
  let finishQuiet!: (value: unknown) => void
  let calls = 0
  fx.list.mockImplementation(() => {
    calls += 1
    if (calls === 2) return new Promise(resolve => { finishLoad = resolve })
    if (calls === 3) return new Promise(resolve => { finishQuiet = resolve })
    return Promise.resolve({ success: true, data: [row] })
  })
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
  await act(async () => finishQuiet({ success: true, data: [{ ...row, isUnread: false, unreadCount: 0 }, newer] }))
  expect(result.current.chats.map(chat => chat.id)).toEqual(['f1', 'f2'])
  expect(result.current.chats[0].isUnread).toBe(false)
})

it('既読保存後の静かな再取得で新着の未読を確認した後に古い一覧応答が返っても未読を0に戻さない', async () => {
  const staleRow = { id: 'f1', isUnread: true, unreadCount: 3, lastMessageAt: '2026-01-01T00:00:00Z', status: 'unread' }
  const freshIncoming = { id: 'f1', isUnread: true, unreadCount: 1, lastMessageAt: '2026-01-01T01:00:00Z', status: 'unread' }
  let finishStaleLoad!: (value: unknown) => void
  let finishQuiet!: (value: unknown) => void
  let calls = 0
  fx.list.mockImplementation(() => {
    calls += 1
    if (calls === 2) return new Promise(resolve => { finishStaleLoad = resolve })
    if (calls === 3) return new Promise(resolve => { finishQuiet = resolve })
    return Promise.resolve({ success: true, data: [staleRow] })
  })
  const options = { CHAT_PAGE_SIZE: 30, EMAIL_PAGE_SIZE: 30, nameQuery: '', selectedAccountId: null, emailInboxEnabled: false, statusFilter: 'all' as const, assigneeFilter: 'all', unreadOnly: false, quickFilter: 'all' as const, setError: vi.fn() }
  const { result } = renderHook(() => useInboxLists(options))
  await waitFor(() => expect(result.current.loading).toBe(false))

  // 1) 通常再取得を開始して待たせる
  act(() => { void result.current.loadChats() })
  await waitFor(() => expect(finishStaleLoad).toBeDefined())

  // 2) 会話を既読にして保存成功 → 静かな再取得が起動
  let finishRead!: (success?: boolean) => void
  act(() => { finishRead = result.current.beginChatRead('f1') })
  act(() => { finishRead(true) })
  await waitFor(() => expect(finishQuiet).toBeDefined())

  // 3) 保存後の静かな再取得が新着1件を返す
  await act(async () => finishQuiet({ success: true, data: [freshIncoming] }))
  expect(result.current.chats).toEqual([freshIncoming])

  // 4) 1) の古い一覧応答が遅れて返っても、新着1件を0へ巻き戻さない
  await act(async () => finishStaleLoad({ success: true, data: [staleRow] }))
  expect(result.current.chats).toEqual([freshIncoming])
  expect(result.current.loading).toBe(false)
})

it('未読のみで既読行を表示から除いても、サーバーの未加工件数と末尾カーソルでページ送りを保つ', async () => {
  const page1 = { id: 'f1', isUnread: true, unreadCount: 2, lastMessageAt: '2026-01-03T00:00:00Z', status: 'unread' }
  const page2 = { id: 'f2', isUnread: true, unreadCount: 1, lastMessageAt: '2026-01-02T00:00:00Z', status: 'unread' }
  const page3 = { id: 'f3', isUnread: true, unreadCount: 1, lastMessageAt: '2026-01-01T00:00:00Z', status: 'unread' }
  let finishPage2!: (value: unknown) => void
  const seenBeforeIds: Array<string | undefined> = []
  fx.list.mockImplementation((params: { beforeId?: string }) => {
    seenBeforeIds.push(params.beforeId)
    if (params.beforeId === 'f1') return new Promise(resolve => { finishPage2 = resolve })
    if (params.beforeId === 'f2') return Promise.resolve({ success: true, data: [page3] })
    return Promise.resolve({ success: true, data: [page1] })
  })
  const options = { CHAT_PAGE_SIZE: 1, EMAIL_PAGE_SIZE: 30, nameQuery: '', selectedAccountId: null, emailInboxEnabled: false, statusFilter: 'all' as const, assigneeFilter: 'all', unreadOnly: true, quickFilter: 'all' as const, setError: vi.fn() }
  const { result } = renderHook(() => useInboxLists(options))
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.hasMoreChats).toBe(true)

  // 追加ページ取得を待たせている間に f2 の既読保存を完了
  act(() => { void result.current.loadMoreChats() })
  await waitFor(() => expect(finishPage2).toBeDefined())
  let finishRead!: (success?: boolean) => void
  act(() => { finishRead = result.current.beginChatRead('f2') })
  await act(async () => finishRead(true))

  // 古い2ページ目（f2）が返り、表示から除かれても「続きあり」とカーソル(f2)を保つ
  await act(async () => finishPage2({ success: true, data: [page2] }))
  expect(result.current.chats.map(c => c.id)).toEqual(['f1'])
  expect(result.current.hasMoreChats).toBe(true)

  // 次の追加読み込みで f2 を起点に f3 を取得できる
  await act(async () => result.current.loadMoreChats())
  expect(seenBeforeIds).toContain('f2')
  expect(result.current.chats.map(c => c.id)).toEqual(['f1', 'f3'])
})


it('メールの既読保存後に古い一覧が届いても未読へ戻さない', async () => {
  let finishList!: (value: unknown) => void
  fx.list.mockResolvedValue({success:true,data:[]})
  fx.fetch.mockImplementation(() => new Promise(resolve => { finishList = resolve }))
  const options = { CHAT_PAGE_SIZE:30,EMAIL_PAGE_SIZE:30,nameQuery:'',selectedAccountId:null,emailInboxEnabled:true,statusFilter:'all' as const,assigneeFilter:'all',unreadOnly:false,quickFilter:'all' as const,setError:vi.fn() }
  const {result} = renderHook(() => useInboxLists(options))
  await waitFor(() => expect(finishList).toBeDefined())
  act(() => { const finish = result.current.beginEmailRead('mail-a'); finish(true) })
  await act(async () => finishList({success:true,data:{items:[{id:'email:mail-a',threadId:'mail-a',isUnread:true}],summary:{total:1}}}))
  expect(result.current.emailItems[0].isUnread).toBe(false)
})

it('メールのページ送りは表示行数によらず受信済みの位置を使う', async () => {
  fx.list.mockResolvedValue({success:true,data:[]})
  fx.fetch.mockImplementation(async (path: string) => {
    const offset = new URL(path,'http://localhost').searchParams.get('offset')
    return {success:true,data:{items:[{id:offset?'mail-b':'mail-a',threadId:offset?'mail-b':'mail-a',isUnread:true}],summary:{total:2}}}
  })
  const options = { CHAT_PAGE_SIZE:30,EMAIL_PAGE_SIZE:1,nameQuery:'',selectedAccountId:null,emailInboxEnabled:true,statusFilter:'all' as const,assigneeFilter:'all',unreadOnly:true,quickFilter:'all' as const,setError:vi.fn() }
  const {result} = renderHook(() => useInboxLists(options))
  await waitFor(() => expect(result.current.emailItems).toHaveLength(1))
  act(() => { const finish = result.current.beginEmailRead('mail-a');finish(true) })
  expect(result.current.emailItems).toHaveLength(0)
  await act(async () => result.current.loadEmails(0,true))
  expect(result.current.emailItems.map(row=>row.threadId)).toEqual(['mail-b'])
  expect(result.current.hasMoreEmails).toBe(false)
})
