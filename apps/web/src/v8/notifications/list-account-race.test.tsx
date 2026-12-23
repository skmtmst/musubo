// @vitest-environment happy-dom
/*
 * 監査 WEB071：A で「すべて既読にする」が失敗して戻るとき、もう B に移っていたら
 * A の一覧・数で B の一覧を巻き戻さない。
 */
import React from 'react'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import type { NotificationCenterItem } from '@line-crm/shared'

const fx = vi.hoisted(() => ({ account: 'account-a', rejectAll: null as null | ((e: unknown) => void) }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: () => {} }),
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fx.account, loading: false }) }))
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
          const scope = { before: '2026-10-02T00:00:00.000Z', maxRowId: 1, expectedCount: 1, token: `${accountId}-1` }
          return Promise.resolve({ success: true, data: { items, counts: { all: 1, error: 0, update: 1, unread: 1 }, unreadCount: 1, readScopes: { all: scope, error: { ...scope, expectedCount: 0 }, update: scope } } })
        }),
        markRead: () => Promise.resolve({ success: true }),
        markAllRead: () => new Promise((_, reject) => { fx.rejectAll = reject }),
      },
    },
  },
}))

import NotificationsV8 from './list'
afterEach(() => { cleanup(); fx.account = 'account-a'; fx.rejectAll = null })

/* まとめて既読の窓を開き、範囲を読み終えてから窓の中で押す。 */
async function confirmMarkAll() {
  await act(async () => { screen.getByRole('button', { name: /すべて既読にする/ }).click() })
  const dialog = await screen.findByRole('dialog')
  await waitFor(() => expect(within(dialog).getByText(/件を既読にします/)).toBeTruthy())
  await act(async () => { within(dialog).getByRole('button', { name: 'すべて既読にする' }).click() })
  expect(fx.rejectAll).not.toBeNull()
}

test('まとめて既読の窓を開いたまま店を切り替えたら、窓を閉じる', async () => {
  const view = render(<NotificationsV8 />)
  await screen.findByText('Aのお知らせ')
  await act(async () => { screen.getByRole('button', { name: /すべて既読にする/ }).click() })
  expect(await screen.findByRole('dialog')).toBeTruthy()
  fx.account = 'account-b'
  view.rerender(<NotificationsV8 />)
  await screen.findByText('Bのお知らせ')
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('A の「すべて既読」の失敗で、B の一覧を A に戻さない', async () => {
  const view = render(<NotificationsV8 />)
  await screen.findByText('Aのお知らせ')
  await confirmMarkAll()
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
  await confirmMarkAll()
  const rejectOld = fx.rejectAll
  fx.account = 'account-b'
  view.rerender(<NotificationsV8 />)
  await screen.findByText('Bのお知らせ')
  vi.mocked(api.notifications.center.list).mockResolvedValueOnce({ success: true, data: {
    items: [item('account-a-new', 'Aの新しいお知らせ')],
    counts: { all: 1, error: 0, update: 1, unread: 1 }, unreadCount: 1,
  } } as never)
  fx.account = 'account-a'
  view.rerender(<NotificationsV8 />)
  await screen.findByText('Aの新しいお知らせ')
  await act(async () => { rejectOld?.(new Error('down')) })
  expect(screen.queryByText('Aのお知らせ')).toBeNull()
  expect(screen.getByText('Aの新しいお知らせ')).toBeTruthy()
})
