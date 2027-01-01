// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NotificationCenterItem } from '@line-crm/shared'

const fx = vi.hoisted(() => ({
  query: '',
  role: 'owner' as string | null,
  list: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
  toast: vi.fn(),
}))
vi.mock('@/components/shared/toast', async (original) => ({ ...(await original<object>()), notifyToast: fx.toast }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(fx.query),
}))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<object>()), useStaffRole: () => fx.role }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => undefined, usePageCrumbs: () => undefined }))
vi.mock('@/lib/api', () => ({
  api: {
    notifications: {
      center: {
        list: fx.list,
        markRead: fx.markRead,
        markAllRead: fx.markAllRead,
      },
    },
  },
}))

import NotificationsV8 from './list'
import { ApiError } from '@/lib/api/transport/errors'

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const makeItem = (id: string, category: 'error' | 'update', title: string, isRead: boolean, createdAt: string): NotificationCenterItem => ({
  id,
  eventType: category === 'error' ? 'account_health_webhook_delay' : 'maintenance.scheduled',
  category,
  title,
  body: '',
  metadata: null,
  isRead,
  createdAt,
})

/* まとめて既読の範囲（店の今の未読の数と印）。 */
const SCOPE = (expectedCount: number) => ({ before: '2026-11-28T02:00:00Z', maxRowId: 9, expectedCount, token: `token-${expectedCount}` })

describe('NotificationsV8 分類既読の未読数保持・連打防止・追加読込重複排除', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    fx.query = ''
    fx.role = 'owner'
    fx.markRead.mockResolvedValue({ success: true })
    fx.markAllRead.mockResolvedValue({ success: true })
  })

  afterEach(() => {
    cleanup()
  })

  it('システムタブでまとめて既読にしても他分類の未読数を 0 にせず、連打で二重送信しない', async () => {
    fx.query = 'category=system'
    const pendingAll = deferred<{ success: true }>()
    fx.markAllRead.mockReturnValue(pendingAll.promise)
    fx.list.mockResolvedValue({
      success: true,
      data: {
        items: [makeItem('sys-1', 'error', 'システム異常1', false, '2026-11-28T01:00:00Z')],
        counts: { all: 4, error: 1, update: 3, unread: 3 },
        unreadCount: 3,
        readScopes: { all: SCOPE(3), error: SCOPE(1), update: SCOPE(2) },
      },
    })

    render(<NotificationsV8 />)
    expect(await screen.findByText('システム異常1')).toBeTruthy()

    const btn = screen.getByRole('button', { name: 'この分類をすべて既読にする' })
    fireEvent.click(btn)
    fireEvent.click(btn)

    await waitFor(() => expect(fx.markAllRead).toHaveBeenCalledTimes(1))
    expect(fx.markAllRead).toHaveBeenCalledWith('account-a', 'error', SCOPE(1))
    expect(screen.getByRole('tab', { name: '未読 2' })).toBeTruthy()
    expect(screen.queryByText('未読の通知はありません。')).toBeNull()

    await act(async () => { pendingAll.resolve({ success: true }) })
  })

  it('すべて既読は読んだ範囲をそのまま送る。数が変わっていたら戻して読み直し、押し直すまで送らない', async () => {
    const page = (unread: number) => ({
      success: true,
      data: {
        items: Array.from({ length: unread }, (_, index) => makeItem(`n-${index}`, 'update', `通知${index}`, false, '2026-11-28T01:00:00Z')),
        counts: { all: unread, error: 0, update: unread, unread },
        unreadCount: unread,
        readScopes: { all: SCOPE(unread), error: SCOPE(0), update: SCOPE(unread) },
      },
    })
    fx.list.mockResolvedValue(page(2))
    fx.markAllRead.mockRejectedValueOnce(new ApiError(409, 'changed', 'BULK_SCOPE_CHANGED', { currentCount: 3 }))
    render(<NotificationsV8 />)
    expect(await screen.findByText('通知1')).toBeTruthy()
    fx.list.mockResolvedValue(page(3))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'すべて既読にする' })) })
    expect(fx.markAllRead).toHaveBeenCalledExactlyOnceWith('account-a', 'all', SCOPE(2))
    expect(await screen.findByText('内容が変わりました。もう一度押してください。')).toBeTruthy()
    expect(await screen.findByText('通知2')).toBeTruthy()
    expect(fx.markAllRead).toHaveBeenCalledTimes(1)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'すべて既読にする' })) })
    expect(fx.markAllRead).toHaveBeenLastCalledWith('account-a', 'all', SCOPE(3))
  })

  it('1件の既読を送っている間はすべて既読を押せず、送り終えてから一覧・数・範囲を1回の読み取りで読み直す', async () => {
    const pendingMark = deferred<{ success: true }>()
    fx.markRead.mockReturnValue(pendingMark.promise)
    fx.list.mockResolvedValue({
      success: true,
      data: {
        items: [makeItem('a', 'update', '一件目', false, '2026-11-28T02:00:00Z'), makeItem('b', 'update', '二件目', false, '2026-11-28T01:00:00Z')],
        counts: { all: 2, error: 0, update: 2, unread: 2 },
        unreadCount: 2,
        readScopes: { all: SCOPE(2), error: SCOPE(0), update: SCOPE(2) },
      },
    })
    render(<NotificationsV8 />)
    fireEvent.click((await screen.findByText('一件目')).closest('a')!)
    const button = screen.getByRole('button', { name: 'すべて既読にする' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(fx.list).toHaveBeenCalledTimes(1)
    /* 既読を送っている間に新しい通知が1件届いた。読み直しでは、その通知も一覧と数と範囲の全部に入る。 */
    fx.list.mockResolvedValue({
      success: true,
      data: {
        items: [makeItem('c', 'update', '届いたばかり', false, '2026-11-28T03:00:00Z'), makeItem('a', 'update', '一件目', true, '2026-11-28T02:00:00Z'), makeItem('b', 'update', '二件目', false, '2026-11-28T01:00:00Z')],
        counts: { all: 3, error: 0, update: 3, unread: 2 },
        unreadCount: 2,
        readScopes: { all: SCOPE(2), error: SCOPE(0), update: SCOPE(2) },
      },
    })
    await act(async () => { pendingMark.resolve({ success: true }) })
    await waitFor(() => expect((screen.getByRole('button', { name: 'すべて既読にする' }) as HTMLButtonElement).disabled).toBe(false))
    expect(fx.list).toHaveBeenCalledTimes(2)
    expect(fx.list.mock.calls[1]![1]).not.toEqual({ limit: 1 })
    expect(screen.getByText('届いたばかり')).toBeTruthy()
    expect(screen.getByRole('tab', { name: /^すべて 3/ })).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'すべて既読にする' })) })
    expect(fx.markAllRead).toHaveBeenCalledWith('account-a', 'all', SCOPE(2))
  })

  it('さらに読み込むで重複IDが返っても同じ通知行を二重表示しない', async () => {
    const firstItem = makeItem('n-1', 'update', '最初の通知', false, '2026-11-28T02:00:00Z')
    const secondItem = makeItem('n-2', 'update', '2件目の通知', true, '2026-11-28T01:00:00Z')
    fx.list
      .mockResolvedValueOnce({
        success: true,
        data: {
          items: [firstItem],
          counts: { all: 2, error: 0, update: 2, unread: 1 },
          unreadCount: 1,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          items: [firstItem, secondItem],
          counts: { all: 2, error: 0, update: 2, unread: 1 },
          unreadCount: 1,
        },
      })

    render(<NotificationsV8 />)
    expect(await screen.findByText('最初の通知')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /さらに読み込む/ }))
    expect(await screen.findByText('2件目の通知')).toBeTruthy()
    expect(screen.getAllByText('最初の通知')).toHaveLength(1)
  })

  it('同じ未読行を連打しても既読APIを1回だけ呼び未読数を二重に減らさない', async () => {
    const pendingRead = deferred<{ success: true }>()
    fx.markRead.mockReturnValue(pendingRead.promise)
    fx.list.mockResolvedValue({
      success: true,
      data: {
        items: [
          makeItem('n-1', 'update', '未読1', false, '2026-11-28T02:00:00Z'),
          makeItem('n-2', 'update', '未読2', false, '2026-11-28T01:00:00Z'),
        ],
        counts: { all: 2, error: 0, update: 2, unread: 2 },
        unreadCount: 2,
      },
    })

    render(<NotificationsV8 />)
    const rowLink = (await screen.findByText('未読1')).closest('a')!
    fireEvent.click(rowLink)
    fireEvent.click(rowLink)

    await waitFor(() => expect(fx.markRead).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('tab', { name: '未読 1' })).toBeTruthy()

    await act(async () => { pendingRead.resolve({ success: true }) })
  })
})

describe('1件の既読が通ったものと失敗したものが混ざった時', () => {
  afterEach(cleanup)
  it('失敗した既読は未読へ戻して知らせてから、一覧・数・範囲を読み直す', async () => {
    vi.resetAllMocks(); fx.query = ''; fx.role = 'owner'
    const first = deferred<{ success: boolean; error?: string }>()
    const second = deferred<{ success: boolean; error?: string }>()
    fx.markRead.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const rows = [makeItem('a', 'update', '一件目', false, '2026-11-28T02:00:00Z'), makeItem('b', 'update', '二件目', false, '2026-11-28T01:00:00Z')]
    fx.list.mockResolvedValue({ success: true, data: { items: rows, counts: { all: 2, error: 0, update: 2, unread: 2 }, unreadCount: 2, readScopes: { all: SCOPE(2), error: SCOPE(0), update: SCOPE(2) } } })
    render(<NotificationsV8 />)
    fireEvent.click((await screen.findByText('一件目')).closest('a')!)
    fireEvent.click(screen.getByText('二件目').closest('a')!)
    await waitFor(() => expect(fx.markRead).toHaveBeenCalledTimes(2))
    await act(async () => { first.resolve({ success: true }) })
    await act(async () => { second.resolve({ success: false, error: 'down' }) })
    await waitFor(() => expect(fx.list).toHaveBeenCalledTimes(2))
    expect(fx.toast).toHaveBeenCalledWith('通知を既読にできませんでした。', expect.objectContaining({ tone: 'error' }))
  })
})

it('追加読込の件数が変わった時に新しい件数と古い既読範囲を混ぜない', async () => {
  vi.resetAllMocks(); fx.query = ''; fx.role = 'owner'
  fx.markAllRead.mockReturnValue(new Promise(() => {}))
  const first = Array.from({ length: 50 }, (_, index) => makeItem('n-' + index, 'update', '通知' + index, false, '2026-11-28T02:00:00Z'))
  const last = makeItem('n-50', 'update', '続きの通知', false, '2026-11-28T01:00:00Z')
  fx.list.mockResolvedValueOnce({ success: true, data: { items: first, counts: { all: 51, error: 0, update: 51, unread: 51 }, unreadCount: 51, readScopes: { all: SCOPE(51), error: SCOPE(0), update: SCOPE(51) } } })
  // 新規通知が先頭に入ったため offset=50 のページは旧1ページ目の末尾から始まる。
  fx.list.mockResolvedValue({ success: true, data: { items: [first[49], last], counts: { all: 52, error: 0, update: 52, unread: 52 }, unreadCount: 52, readScopes: { all: SCOPE(52), error: SCOPE(0), update: SCOPE(52) } } })
  render(<NotificationsV8 />)
  await screen.findByText('通知0')
  fireEvent.click(screen.getByRole('button', { name: /さらに読み込む/ }))
  await screen.findByText('続きの通知')
  const button = screen.getByRole('button', { name: 'すべて既読にする' }) as HTMLButtonElement
  expect(button.disabled).toBe(false)
  // 旧範囲に留めるなら表示する件数も同じ範囲の数のままにする。
  expect(screen.getByRole('tab', { name: '未読 51' })).toBeTruthy()
  await act(async () => { button.click() })
  expect(fx.markAllRead).toHaveBeenCalledExactlyOnceWith('account-a', 'all', SCOPE(51))
})

it('未読が他端末で減って続きが空で返ったら、1ページ目を読み直して数と範囲を新しくし、空の次のページを押させない', async () => {
  vi.resetAllMocks(); fx.query = 'category=unread'; fx.role = 'owner'
  fx.markAllRead.mockReturnValue(new Promise(() => {}))
  const first = Array.from({ length: 50 }, (_, index) => makeItem('n-' + index, 'update', '通知' + index, false, '2026-11-28T02:00:00Z'))
  fx.list.mockResolvedValueOnce({ success: true, data: { items: first, counts: { all: 51, error: 0, update: 51, unread: 51 }, unreadCount: 51, readScopes: { all: SCOPE(51), error: SCOPE(0), update: SCOPE(51) } } })
  fx.list.mockImplementation(async (_account: string, query: { offset?: number }) => ({ success: true, data: {
    items: (query.offset ?? 0) === 0 ? first : [],
    counts: { all: 50, error: 0, update: 50, unread: 50 }, unreadCount: 50,
    readScopes: { all: SCOPE(50), error: SCOPE(0), update: SCOPE(50) },
  } }))
  render(<NotificationsV8 />)
  await screen.findByText('通知0')
  fireEvent.click(await screen.findByRole('button', { name: /さらに読み込む/ }))
  await waitFor(() => expect(fx.list).toHaveBeenCalledTimes(3))
  expect(fx.list.mock.calls[2]![1]).toMatchObject({ offset: 0 })
  await waitFor(() => expect(screen.getByRole('tab', { name: '未読 50' })).toBeTruthy())
  expect(screen.queryByRole('button', { name: /さらに読み込む/ })).toBeNull()
  const button = screen.getByRole('button', { name: 'すべて既読にする' }) as HTMLButtonElement
  await waitFor(() => expect(button.disabled).toBe(false))
  await act(async () => { button.click() })
  expect(fx.markAllRead).toHaveBeenCalledExactlyOnceWith('account-a', 'all', SCOPE(50))
})

it('続きが空で1ページ目を取り直す間に1件既読が失敗しても、新しい数と古い範囲を混ぜない', async () => {
  cleanup()
  vi.resetAllMocks(); fx.query = 'category=unread'; fx.role = 'owner'
  fx.markAllRead.mockReturnValue(new Promise(() => {}))
  const rows = Array.from({ length: 50 }, (_, index) => makeItem('n-' + index, 'update', '通知' + index, false, '2026-11-28T02:00:00Z'))
  const page = (count: number, items: NotificationCenterItem[]) => ({ success: true, data: { items, counts: { all: 51, error: 0, update: 51, unread: count }, unreadCount: count, readScopes: { all: SCOPE(count), error: SCOPE(0), update: SCOPE(count) } } })
  const append = deferred<ReturnType<typeof page>>()
  const mark = deferred<{ success: boolean; error?: string }>()
  fx.list.mockResolvedValueOnce(page(51,rows)).mockReturnValueOnce(append.promise).mockResolvedValue(page(50,rows))
  fx.markRead.mockReturnValue(mark.promise)
  render(<NotificationsV8 />)
  await screen.findByText('通知0')
  fireEvent.click(screen.getByRole('button', { name: /さらに読み込む/ }))
  fireEvent.click(screen.getByText('通知0').closest('a')!)
  await waitFor(() => expect(fx.markRead).toHaveBeenCalledTimes(1))
  await act(async () => { append.resolve(page(50,[])) })
  await waitFor(() => expect(fx.list).toHaveBeenCalledTimes(3))
  await waitFor(() => expect(screen.getByRole('tab', { name: '未読 50' })).toBeTruthy())
  await act(async () => { mark.resolve({success:false,error:'offline'}) })
  const button = screen.getByRole('button', { name: 'すべて既読にする' }) as HTMLButtonElement
  await waitFor(() => expect(button.disabled).toBe(false))
  await act(async () => { button.click() })
  expect(fx.markAllRead).toHaveBeenCalledExactlyOnceWith('account-a','all',SCOPE(50))
})
