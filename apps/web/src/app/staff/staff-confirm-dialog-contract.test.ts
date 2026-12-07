// @vitest-environment happy-dom
import '@/test-utils/staff-location-reset'
import React from 'react'
import { join } from 'node:path'
import { readUiSource } from '../../../scripts/test-ui-source.mjs'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  unlinkLine: vi.fn(),
  disableTwoFactor: vi.fn(),
  users: vi.fn(),
  roles: vi.fn(),
  staffList: vi.fn(),
  staffMe: vi.fn(),
  lineAccounts: vi.fn(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }
const stableParams = new URLSearchParams()

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
  usePathname: () => '/staff',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => React.createElement('nav', { 'aria-label': '設定の中のメニュー' }) }))
vi.mock('@/v8/settings/staff/self-mfa', () => ({ default: () => null }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: { ...actual.api.lineAccounts, list: mocks.lineAccounts },
      staff: {
        ...actual.api.staff,
        list: mocks.staffList,
        me: mocks.staffMe,
        update: mocks.unlinkLine,
        disableTwoFactor: mocks.disableTwoFactor,
      },
      access: {
        ...actual.api.access,
        users: mocks.users,
        roles: mocks.roles,
      },
    },
  }
})

import StaffPage from './page'
import StaffEditPage from './edit/page'

const PAGE = readUiSource(join(__dirname, 'page.tsx'), 'utf8')
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

beforeEach(() => {
  mocks.lineAccounts.mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '本店', isActive: true }] })
  const selfMember = {
    id: 'owner-1', name: '自分オーナー', email: 'me@example.com', role: 'owner', isActive: true,
    lineLinked: true, twoFactorEnabled: true, inviteStatus: 'active', permissionKeys: [], notificationPreferences: {},
    createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z',
    assignedLineAccountId: null, canAccessDescendantAccounts: false,
  }
  const otherMember = {
    id: 'staff-2', name: '佐藤花子', email: 'sato@example.com', role: 'staff', isActive: true,
    lineLinked: true, twoFactorEnabled: true, inviteStatus: 'active', permissionKeys: [], notificationPreferences: {},
    policyVersion: 1,
    createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z',
    assignedLineAccountId: null, canAccessDescendantAccounts: false,
  }
  mocks.staffMe.mockResolvedValue({ success: true, data: selfMember })
  mocks.staffList.mockResolvedValue({ success: true, data: [selfMember, otherMember] })
  mocks.users.mockResolvedValue({
    success: true,
    data: {
      items: [
        { id: 'owner-1', name: '自分オーナー', roleBundle: 'administrator', email: 'me@example.com', status: 'active', accountScope: { type: 'all' }, mfaEnabled: true, lastLoginAt: null },
        { id: 'staff-2', name: '佐藤花子', roleBundle: 'operations', email: 'sato@example.com', status: 'active', accountScope: { type: 'all' }, mfaEnabled: true, lastLoginAt: null },
      ],
      summary: { active: 2, invited: 0, expiredInvitations: 0, unused90Days: 0, mfaEnabled: 2, mfaRate: 100, roleCounts: { administrator: 1, operations: 1, reception: 0, view_only: 0, custom: 0 } },
      pagination: { total: 2 },
    },
  })
  mocks.roles.mockResolvedValue({ success: true, data: { items: [] } })
  mocks.unlinkLine.mockReset()
  mocks.disableTwoFactor.mockReset()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ログインユーザーの確認ダイアログ動作', () => {
  it('ブラウザのconfirmを使わず、自分の二段階認証解除は非破壊確認窓と安全なエラー表示を備える', async () => {
    expect(code(PAGE)).not.toMatch(/[^.\w]confirm\(/)
    mocks.disableTwoFactor.mockResolvedValueOnce({ success: false, error: 'RAW_2FA_ERR' })

    render(React.createElement(StaffPage))
    const table = await screen.findByRole('table', { name: 'ユーザーの一覧' })
    await waitFor(() => expect(within(table).getByRole('button', { name: '自分オーナーの操作' })).toBeTruthy())
    fireEvent.click(within(table).getByRole('button', { name: '自分オーナーの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '二段階認証を解除する' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: /解除/ }))
    expect(await within(dialog).findByText('二段階認証を解除できませんでした。状態を読み直してから、もう一度お試しください。')).toBeTruthy()
    expect(dialog.textContent).not.toContain('RAW_2FA_ERR')
  })

  it('二段階認証の解除は処理中の二度押しを防ぎ、完了後に再び操作できる', async () => {
    let resolveFirst!: (value: { success: boolean; error?: string }) => void
    mocks.disableTwoFactor
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve }))
      .mockResolvedValueOnce({ success: true })

    render(React.createElement(StaffPage))
    const table = await screen.findByRole('table', { name: 'ユーザーの一覧' })
    await waitFor(() => expect(within(table).getByRole('button', { name: '自分オーナーの操作' })).toBeTruthy())
    fireEvent.click(within(table).getByRole('button', { name: '自分オーナーの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '二段階認証を解除する' }))

    const dialog = await screen.findByRole('dialog')
    const confirmBtn = () => within(dialog).getByRole('button', { name: /解除|処理中/ }) as HTMLButtonElement
    fireEvent.click(confirmBtn())
    fireEvent.click(confirmBtn())
    expect(mocks.disableTwoFactor).toHaveBeenCalledTimes(1)
    expect(confirmBtn().disabled).toBe(true)

    fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
    expect(screen.getByRole('dialog')).toBeTruthy()

    await act(async () => {
      resolveFirst({ success: false, error: 'RAW_2FA_ERR' })
    })
    expect(await within(dialog).findByText('二段階認証を解除できませんでした。状態を読み直してから、もう一度お試しください。')).toBeTruthy()
    await waitFor(() => expect(confirmBtn().disabled).toBe(false))

    fireEvent.click(confirmBtn())
    await waitFor(() => expect(mocks.disableTwoFactor).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('編集画面のLINE連携解除の確認窓は戻し方の説明と安全なエラー表示を備える', async () => {
    stableParams.set('id', 'staff-2')
    mocks.unlinkLine.mockResolvedValueOnce({ success: false, error: 'RAW_INTERNAL_ERROR' })
    render(React.createElement(StaffEditPage))
    const unlinkBtn = await screen.findByRole('button', { name: '連携解除' })
    fireEvent.click(unlinkBtn)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('このユーザーへのLINE通知が止まります。')
    expect(dialog.textContent).toContain('招待メールからLINE認証をやり直せば、また繋がります。')
    fireEvent.click(within(dialog).getByRole('button', { name: '解除する' }))
    expect(await within(dialog).findByText('LINE連携を解除できませんでした。状態を読み直してから、もう一度お試しください。')).toBeTruthy()
    expect(dialog.textContent).not.toContain('RAW_INTERNAL_ERROR')
    stableParams.delete('id')
  })
})
