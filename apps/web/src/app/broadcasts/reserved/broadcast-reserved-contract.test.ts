import { ApiError } from '@/lib/api/transport/errors'
// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PageChromeProvider } from '@/components/shell/page-chrome'

const fx = vi.hoisted(() => ({
  id: 'bc-1',
  role: 'owner' as 'owner' | 'viewer',
  push: vi.fn(),
  get: vi.fn(),
  testSend: vi.fn(),
  create: vi.fn(),
  cancelReservation: vi.fn(),
  del: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: (key: string) => (key === 'id' ? fx.id : null) }),
  useRouter: () => ({ replace: vi.fn(), push: fx.push }),
  usePathname: () => '/broadcasts/reserved',
}))
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => React.createElement('a', { href }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false, accounts: [{ id: 'acc-1', name: '本店' }] }),
}))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => fx.role, canManageRole: (r: string) => r === 'owner' || r === 'admin' }))
vi.mock('@/components/shell/page-chrome', async (orig) => ({
  ...(await orig<typeof import('@/components/shell/page-chrome')>()),
  usePageTitle: vi.fn(),
  usePageCrumbs: vi.fn(),
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcasts: {
        ...actual.api.broadcasts,
        get: fx.get,
        preflight: async () => ({ success: false, error: 'x' }),
        notificationSettings: async () => ({ success: false, error: 'x' }),
        testSend: fx.testSend,
        create: fx.create,
        cancelReservation: fx.cancelReservation,
        delete: fx.del,
      },
      accountSettings: { ...actual.api.accountSettings, getTestRecipients: async () => ({ success: true, confirmationRevision: 0, operatorId: 'staff-1', self: { id: 'me', displayName: '見本の自分', pictureUrl: null }, data: [] }) },
      tags: { ...actual.api.tags, list: async () => ({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: async () => ({ success: true, data: [] }) },
      staff: { ...actual.api.staff, me: async () => ({ success: true, data: { role: fx.role } }) },
    },
  }
})

import ReservedPage from './page'

const scheduled = {
  id: 'bc-1',
  title: '秋のお知らせ',
  messageType: 'text',
  messageContent: '本文',
  targetType: 'all',
  targetTagId: null,
  status: 'scheduled',
  scheduledAt: '2026-10-20T01:00:00.000Z',
  sentAt: null,
  totalCount: 0,
  successCount: 0,
  lineAccountId: 'acc-1',
  version: 1,
  createdAt: '2026-10-01T00:00:00Z',
}

beforeEach(() => {
  fx.id = 'bc-1'
  fx.role = 'owner'
  fx.push.mockReset()
  fx.get.mockReset().mockResolvedValue({ success: true, data: scheduled })
  fx.testSend.mockReset().mockResolvedValue({ success: true, data: {} })
  fx.create.mockReset().mockResolvedValue({ success: true, data: { ...scheduled, id: 'bc-copy', status: 'draft' } })
  fx.cancelReservation.mockReset().mockResolvedValue({ success: true, data: { ...scheduled, status: 'draft', scheduledAt: null } })
  fx.del.mockReset()
})

afterEach(cleanup)

describe('一斉配信の予約完了画面の振る舞い', () => {
  it('遅れて返った別予約の応答で現在の画面を上書きしない', async () => {
    let resolveFirst!: (v: unknown) => void
    fx.get
      .mockReturnValueOnce(new Promise((r) => { resolveFirst = r }))
      .mockResolvedValueOnce({ success: true, data: { ...scheduled, id: 'bc-2', title: '新しい予約配信' } })

    const view = render(React.createElement(PageChromeProvider, null, React.createElement(ReservedPage)))
    fx.id = 'bc-2'
    view.rerender(React.createElement(PageChromeProvider, null, React.createElement(ReservedPage)))

    await screen.findByRole('heading', { name: '新しい予約配信' })
    await act(async () => {
      resolveFirst({ success: true, data: { ...scheduled, id: 'bc-1', title: '古い予約配信' } })
    })
    expect(screen.getByRole('heading', { name: '新しい予約配信' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: '古い予約配信' })).toBeNull()
  })

  it('テスト送信・複製・予約取消が本物のAPIを運び、取消はdeleteでなくcancelReservationを使い生エラーを隠す', async () => {
    fx.cancelReservation.mockResolvedValueOnce({ success: false, error: 'RAW_DB_LOCK_ERROR' })

    render(React.createElement(PageChromeProvider, null, React.createElement(ReservedPage)))
    await screen.findByRole('heading', { name: '秋のお知らせ' })

    // テスト送信
    const testBtn = screen.getByRole('button', { name: /テストを送る/ })
    fireEvent.click(testBtn)
    fireEvent.click(await screen.findByRole('button', { name: '自分に送る' }))
    await waitFor(() => expect(fx.testSend).toHaveBeenCalledWith('bc-1', ['me']))

    // 複製
    const dupBtn = screen.getByRole('button', { name: /複製して別の配信を作る/ })
    fireEvent.click(dupBtn)
    await waitFor(() => expect(fx.create).toHaveBeenCalled())

    // 予約取消失敗時は生のAPIエラーを出さず delete も呼ばない
    fireEvent.click(screen.getByRole('button', { name: /予約を取り消す/ }))
    const confirm = screen.getAllByRole('button').find((b) => b.textContent?.trim() === '予約を取り消す')
    expect(confirm).toBeTruthy()
    fireEvent.click(confirm!)
    await waitFor(() => expect(fx.cancelReservation).toHaveBeenCalledWith('bc-1', 1))
    expect(fx.del).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain('RAW_DB_LOCK_ERROR')
  })

  it('閲覧のみ権限では予約を取り消すボタンを出さない', async () => {
    fx.role = 'viewer'
    render(React.createElement(PageChromeProvider, null, React.createElement(ReservedPage)))
    await screen.findByRole('heading', { name: '秋のお知らせ' })
    expect(screen.queryByRole('button', { name: /予約を取り消す/ })).toBeNull()
  })
})

it('予約完了後のテストでも共通情報の不足理由を表示する', async () => {
  const message = 'テスト送信していません。「営業時間」の共通情報を確認してください。'
  fx.testSend.mockRejectedValueOnce(new ApiError(422, message, 'COMMON_VAR_UNRESOLVED'))
  render(React.createElement(PageChromeProvider, null, React.createElement(ReservedPage)))
  await screen.findByRole('heading', {name:'秋のお知らせ'})
  fireEvent.click(screen.getByRole('button', {name:/テストを送る/}))
  fireEvent.click(await screen.findByRole('button', { name: '自分に送る' }))
  expect(await screen.findByText(message)).toBeTruthy()
})
