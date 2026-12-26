// @vitest-environment happy-dom
/*
 * 監査 WEB071：A で「すべて既読にする」が失敗して戻るとき、もう B に移っていたら
 * A の一覧・数で B の一覧を巻き戻さない。
 */
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import type { NotificationCenterItem } from '@line-crm/shared'

const fx = vi.hoisted(() => {
  const scope = (accountId: string) => ({ before: '2026-10-01T00:00:00.000Z', maxRowId: 1, expectedCount: 1, token: `token-${accountId}` })
  return { account: 'account-a', accountLoading: false, rejectAll: null as null | ((e: unknown) => void), scope, readScopes: (accountId: string) => ({ all: scope(accountId), error: scope(accountId), update: scope(accountId) }) }
})
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: () => {} }),
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fx.account, loading: fx.accountLoading }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => undefined, usePageCrumbs: () => undefined }))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<object>()), useStaffRole: () => 'owner' }))

const item = (id: string, title: string): NotificationCenterItem => ({
  id, eventType: 'maintenance.scheduled', category: 'update', title, body: '', metadata: null, isRead: false, createdAt: '2026-10-01T00:00:00.000Z',
})
vi.mock('@/lib/api', () => ({
  api: {
    notifications: {
      center: {
        list: vi.fn((accountId: string) => {
          const items = [item(`${accountId}-1`, accountId === 'account-a' ? 'Aのお知らせ' : 'Bのお知らせ')]
          return Promise.resolve({ success: true, data: { items, counts: { all: 1, error: 0, update: 1, unread: 1 }, unreadCount: 1, readScopes: fx.readScopes(accountId) } })
        }),
        markRead: () => Promise.resolve({ success: true }),
        markAllRead: vi.fn(() => new Promise((_, reject) => { fx.rejectAll = reject })),
      },
    },
  },
}))

import NotificationsV8 from './list'
afterEach(() => { cleanup(); vi.clearAllMocks(); fx.account = 'account-a'; fx.accountLoading = false; fx.rejectAll = null })

test('店を切り替えて読み込んでいる間は「すべて既読」を押せず、前の店の範囲を送らない', async () => {
  const { api } = await import('@/lib/api')
  const view = render(<NotificationsV8 />)
  await screen.findByText('Aのお知らせ')
  vi.mocked(api.notifications.center.list).mockImplementationOnce(() => new Promise(() => {}))
  fx.account = 'account-b'
  view.rerender(<NotificationsV8 />)
  const button = screen.getByRole('button', { name: /すべて既読にする/ }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  await act(async () => { button.click() })
  expect(api.notifications.center.markAllRead).not.toHaveBeenCalled()
})

test('店の情報を読み込んでいる間に選んだ店が替わっても、前の店の範囲を新しい店へ送らない', async () => {
  const { api } = await import('@/lib/api')
  const view = render(<NotificationsV8 />)
  await screen.findByText('Aのお知らせ')
  fx.account = 'account-b'
  fx.accountLoading = true
  view.rerender(<NotificationsV8 />)
  const button = screen.getByRole('button', { name: /すべて既読にする/ }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  await act(async () => { button.click() })
  expect(api.notifications.center.markAllRead).not.toHaveBeenCalled()
})

test('A の「すべて既読」の失敗で、B の一覧を A に戻さない', async () => {
  const view = render(<NotificationsV8 />)
  await screen.findByText('Aのお知らせ')
  await act(async () => { screen.getByRole('button', { name: /すべて既読にする/ }).click() })
  expect(fx.rejectAll).not.toBeNull()
  fx.account = 'account-b'
  view.rerender(<NotificationsV8 />)
  await screen.findByText('Bのお知らせ')
  await act(async () => { fx.rejectAll?.(new Error('down')) })
  await act(async () => { await Promise.resolve() })
  expect(screen.queryByText('Aのお知らせ')).toBeNull()
  expect(screen.getByText('Bのお知らせ')).toBeTruthy()
})


test('A→B→Aへ戻っても前のAの失敗で新しい取得結果を巻き戻さない（WEB281）', async () => {
  const { api } = await import('@/lib/api')
  const view = render(<NotificationsV8 />)
  await screen.findByText('Aのお知らせ')
  await act(async () => { screen.getByRole('button', { name: /すべて既読にする/ }).click() })
  expect(fx.rejectAll).not.toBeNull()
  const rejectOld = fx.rejectAll
  fx.account = 'account-b'
  view.rerender(<NotificationsV8 />)
  await screen.findByText('Bのお知らせ')
  vi.mocked(api.notifications.center.list).mockResolvedValueOnce({ success: true, data: {
    items: [item('account-a-new', 'Aの新しいお知らせ')],
    counts: { all: 1, error: 0, update: 1, unread: 1 }, unreadCount: 1, readScopes: fx.readScopes('account-a'),
  } })
  fx.account = 'account-a'
  view.rerender(<NotificationsV8 />)
  await screen.findByText('Aの新しいお知らせ')
  await act(async () => { rejectOld?.(new Error('down')) })
  expect(screen.queryByText('Aのお知らせ')).toBeNull()
  expect(screen.getByText('Aの新しいお知らせ')).toBeTruthy()
})

test('A→B→Aで店舗情報の読み込みが終わるまでは古いAの範囲を復活させない', async () => {
  const { api } = await import('@/lib/api')
  const view = render(<NotificationsV8 />)
  await screen.findByText('Aのお知らせ')
  fx.accountLoading = true
  fx.account = 'account-b'
  view.rerender(<NotificationsV8 />)
  fx.account = 'account-a'
  view.rerender(<NotificationsV8 />)
  const button = screen.getByRole('button', { name: /すべて既読にする/ }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  await act(async () => { button.click() })
  expect(api.notifications.center.markAllRead).not.toHaveBeenCalled()
})


test('Aへ戻って店の情報を読み終えたら新しい範囲で正しく送れる', async () => {
  const { api } = await import('@/lib/api')
  const view = render(<NotificationsV8 />)
  await screen.findByText('Aのお知らせ')
  fx.accountLoading = true
  fx.account = 'account-b'
  view.rerender(<NotificationsV8 />)
  fx.account = 'account-a'
  view.rerender(<NotificationsV8 />)
  const button = screen.getByRole('button', { name: /すべて既読にする/ }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  const scope = { ...fx.scope('account-a'), token: 'fresh-a' }
  vi.mocked(api.notifications.center.list).mockResolvedValueOnce({ success: true, data: {
    items: [item('account-a-new', 'Aの新しいお知らせ')],
    counts: { all: 1, error: 0, update: 1, unread: 1 }, unreadCount: 1,
    readScopes: { all: scope, error: scope, update: scope },
  } })
  fx.accountLoading = false
  view.rerender(<NotificationsV8 />)
  await screen.findByText('Aの新しいお知らせ')
  expect(button.disabled).toBe(false)
  await act(async () => { button.click() })
  expect(api.notifications.center.markAllRead).toHaveBeenCalledExactlyOnceWith('account-a', 'all', scope)
  await act(async () => { fx.rejectAll?.(new Error('down')) })
})
