// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NotificationCenterItem } from '@line-crm/shared'

const fx = vi.hoisted(() => ({
  query: '',
  role: 'owner' as string | null,
  list: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
}))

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

  it('システムタブのまとめて既読は窓で範囲を確かめてから送り、他分類の未読数を 0 にせず、連打で二重送信しない', async () => {
    fx.query = 'category=system'
    const pendingAll = deferred<{ success: true }>()
    fx.markAllRead.mockReturnValue(pendingAll.promise)
    const errorScope = { before: '2026-11-28T02:00:00Z', maxRowId: 4, expectedCount: 1, token: 'error-1' }
    fx.list.mockResolvedValue({
      success: true,
      data: {
        items: [makeItem('sys-1', 'error', 'システム異常1', false, '2026-11-28T01:00:00Z')],
        counts: { all: 4, error: 1, update: 3, unread: 3 },
        unreadCount: 3,
        readScopes: { all: { ...errorScope, expectedCount: 3, token: 'all-3' }, error: errorScope, update: { ...errorScope, expectedCount: 2, token: 'update-2' } },
      },
    })

    render(<NotificationsV8 />)
    expect(await screen.findByText('システム異常1')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'この分類をすべて既読にする' }))
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(within(dialog).getByText('未読のシステムの通知 1件を既読にします。この後に届いた通知は未読のまま残ります。')).toBeTruthy())
    const confirm = within(dialog).getByRole('button', { name: 'すべて既読にする' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)

    await waitFor(() => expect(fx.markAllRead).toHaveBeenCalledTimes(1))
    expect(fx.markAllRead).toHaveBeenCalledWith('account-a', 'error', errorScope)
    expect(screen.getByRole('tab', { name: '未読 3' })).toBeTruthy()
    expect(screen.queryByText('未読の通知はありません。')).toBeNull()

    await act(async () => { pendingAll.resolve({ success: true }) })
  })

  it('まとめて既読を押した時に未読の数が変わっていたら、送り直さず新しい数を見せ、もう一度押すまで待つ', async () => {
    const { ApiError } = await import('@/lib/api/transport/errors')
    let unread = 2
    fx.list.mockImplementation(async () => ({
      success: true,
      data: {
        items: [makeItem('u-1', 'update', '更新のお知らせ', false, '2026-11-28T01:00:00Z')],
        counts: { all: 3, error: 0, update: 3, unread },
        unreadCount: unread,
        readScopes: Object.fromEntries((['all', 'error', 'update'] as const).map((key) => [key, { before: '2026-11-28T02:00:00Z', maxRowId: 5, expectedCount: unread, token: `${key}-${unread}` }])),
      },
    }))
    fx.markAllRead.mockImplementationOnce(async () => { unread = 3; throw new ApiError(409, '対象が変わりました', 'BULK_SCOPE_CHANGED', { currentCount: 3 }) })
    render(<NotificationsV8 />)
    expect(await screen.findByText('更新のお知らせ')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'すべて既読にする' }))
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(within(dialog).getByText(/未読の通知 2件を既読にします/)).toBeTruthy())
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'すべて既読にする' })) })
    await waitFor(() => expect(within(dialog).getByText(/未読の通知 3件を既読にします/)).toBeTruthy())
    expect(within(dialog).getByText('未読の数が変わりました。新しい数を確かめてから、もう一度押してください。')).toBeTruthy()
    expect(fx.markAllRead).toHaveBeenCalledTimes(1)
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'すべて既読にする' })) })
    await waitFor(() => expect(fx.markAllRead).toHaveBeenCalledTimes(2))
    expect(fx.markAllRead).toHaveBeenLastCalledWith('account-a', 'all', expect.objectContaining({ expectedCount: 3, token: 'all-3' }))
  })

  it('まとめて既読の範囲を読めなかった時は、窓で押しても送らない', async () => {
    fx.list.mockResolvedValue({
      success: true,
      data: { items: [makeItem('u-1', 'update', '更新のお知らせ', false, '2026-11-28T01:00:00Z')], counts: { all: 1, error: 0, update: 1, unread: 1 }, unreadCount: 1 },
    })
    render(<NotificationsV8 />)
    expect(await screen.findByText('更新のお知らせ')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'すべて既読にする' }))
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(within(dialog).getByText('未読の通知の数を確かめられませんでした。')).toBeTruthy())
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'すべて既読にする' })) })
    expect(fx.markAllRead).not.toHaveBeenCalled()
  })

  it('1件を既読にしている途中でまとめて既読の窓を開いたら、その1件が終わってから範囲を読む', async () => {
    const pendingOne = deferred<{ success: true }>()
    fx.markRead.mockReturnValue(pendingOne.promise)
    const scope = { before: '2026-11-28T02:00:00Z', maxRowId: 5, expectedCount: 1, token: 't' }
    fx.list.mockResolvedValue({
      success: true,
      data: {
        items: [makeItem('u-1', 'update', '一件目', false, '2026-11-28T01:00:00Z'), makeItem('u-2', 'update', '二件目', false, '2026-11-28T00:00:00Z')],
        counts: { all: 2, error: 0, update: 2, unread: 2 }, unreadCount: 2,
        readScopes: { all: scope, error: { ...scope, expectedCount: 0 }, update: scope },
      },
    })
    render(<NotificationsV8 />)
    const first = await screen.findByText('一件目')
    fireEvent.click(first.closest('a')!)
    const readsBefore = fx.list.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'すべて既読にする' }))
    await act(async () => { await Promise.resolve() })
    expect(fx.list.mock.calls.length).toBe(readsBefore)
    await act(async () => { pendingOne.resolve({ success: true }) })
    await waitFor(() => expect(fx.list.mock.calls.length).toBe(readsBefore + 1))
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
