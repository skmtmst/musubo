// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { PageChromeProvider } from '@/components/shell/page-chrome'

const fx = vi.hoisted(() => ({
  list: vi.fn(),
  del: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/broadcasts',
}))
vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, accounts: [{ id: 'account-a', name: '本店' }] }),
  useOptionalAccount: () => ({ selectedAccountId: 'account-a' }),
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/broadcasts/broadcast-form', () => ({ default: () => null }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcasts: {
        ...actual.api.broadcasts,
        list: fx.list,
        delete: fx.del,
        savedViews: { ...actual.api.broadcasts.savedViews, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [], unfiledCount: 0 }) },
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      dashboard: { ...actual.api.dashboard, overview: vi.fn().mockResolvedValue({ success: true, data: { delivery: { quotaLimit: 100, quotaUsed: 0 } } }) },
    },
  }
})

import BroadcastListV8 from '@/v8/broadcasts/list'

const scheduledItem = {
  id: 'bc-sched',
  title: '週末キャンペーン告知',
  status: 'scheduled',
  displayStatus: 'scheduled',
  messageType: 'text',
  messageContent: '週末セールのお知らせ',
  targetType: 'all',
  totalCount: 120,
  successCount: 0,
  scheduledAt: '2026-12-20T01:00:00.000Z',
  sentAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  lineAccountId: 'account-a',
}

const sentItem = {
  ...scheduledItem,
  id: 'bc-sent',
  title: '配信済みニュース',
  status: 'sent',
  displayStatus: 'sent',
  sentAt: '2026-11-20T01:00:00.000Z',
  scheduledAt: null,
}

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.list.mockReset().mockResolvedValue({
    success: true,
    data: [scheduledItem, sentItem],
    pagination: { total: 2, limit: 20, cursor: 0, nextCursor: null },
  })
  fx.del.mockReset().mockResolvedValue({ success: true, data: null })
  vi.stubGlobal('confirm', vi.fn(() => { throw new Error('browser confirm must not be used') }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('一斉配信一覧の削除確認', () => {
  it('送信済みには削除を出さず、予約中の削除確認は共通確認窓で影響と二度押し防止・失敗時の運用文言を示す', async () => {
    let finishDelete!: (value: { success: boolean; error?: string }) => void
    fx.del.mockReturnValueOnce(new Promise((resolve) => { finishDelete = resolve }))

    render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastListV8)))
    await screen.findByText('週末キャンペーン告知')

    // 送信済み行の操作メニューには「削除する」を出さない
    fireEvent.click(screen.getByRole('button', { name: /配信済みニュース.*操作/ }))
    expect(screen.queryByRole('menuitem', { name: '削除する' })).toBeNull()

    // 予約中行から確認窓を開く（ブラウザ confirm は呼ばれない）
    fireEvent.click(screen.getByRole('button', { name: /週末キャンペーン告知.*操作/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '削除する' }))

    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('週末キャンペーン告知')
    expect(dialog.textContent).toContain('予約中の配信は中止され')
    expect(dialog.textContent).toContain('配信設定と確認画面から消えます')
    expect(dialog.textContent).toContain('この操作は取り消せません。')

    const confirmBtn = within(dialog).getByRole('button', { name: '削除する' }) as HTMLButtonElement
    expect(confirmBtn.getAttribute('data-variant')).toBe('danger')

    // 二度押ししても1回しか削除APIを呼ばず、処理中はボタンを無効化
    fireEvent.click(confirmBtn)
    fireEvent.click(confirmBtn)
    expect(fx.del).toHaveBeenCalledTimes(1)
    expect(fx.del).toHaveBeenCalledWith('bc-sched')
    expect(confirmBtn.disabled).toBe(true)

    // 失敗時は生のAPIエラーを出さず運用向け文言を窓の中に残す
    await act(async () => { finishDelete({ success: false, error: 'SQLITE_BUSY internal trace' }) })
    await waitFor(() => {
      expect(dialog.textContent).toContain('この配信を削除できませんでした。状態を読み直してから、もう一度お試しください。')
    })
    expect(dialog.textContent).not.toContain('SQLITE_BUSY')
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    expect(confirmBtn.disabled).toBe(false)
  })
})
