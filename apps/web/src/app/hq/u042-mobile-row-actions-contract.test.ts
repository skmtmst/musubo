// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountWithStats } from '@/contexts/account-context'

const fx = vi.hoisted(() => ({
  canManage: true,
  accountsList: vi.fn(),
  staffList: vi.fn(),
  staffResend: vi.fn(),
  staffMe: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq/members',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '店舗A' }], loading: false, refreshAccounts: vi.fn() }),
}))
vi.mock('@/v8/hq/settings-nav', () => ({
  default: () => null,
  useHqSettingsFolderNav: () => undefined,
}))
vi.mock('@/v8/settings/staff', () => ({ SelfSecurity: () => null }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => (fx.canManage ? 'owner' : 'viewer'),
  useTenantAdministratorAccess: () => fx.canManage,
  loadStaffIdentity: async () => ({ success: true, data: { id: 'me', role: fx.canManage ? 'owner' : 'viewer', email: 'me@example.com' } }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: {
        ...actual.api.lineAccounts,
        list: fx.accountsList,
        listAll: fx.accountsList,
      },
      staff: {
        ...actual.api.staff,
        list: fx.staffList,
        resendInvite: fx.staffResend,
        me: fx.staffMe,
      },
    },
  }
})

import HqAccountList from '@/components/hq/account-list'
import AccountsListV8 from '@/v8/settings/accounts/accounts'
import HqMembersV8 from '@/v8/hq/members'

const sampleAccount = {
  id: 'acc-1',
  name: '渋谷本店',
  displayName: '渋谷本店',
  channelId: '2007123456',
  basicId: '@shibuya',
  isActive: true,
  loginChannelId: null,
  liffId: null,
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-01T00:00:00Z',
  country: null,
  role: null,
  displayOrder: 0,
  ogSiteName: null,
  ogDefaultDescription: null,
  ogDefaultImageUrl: null,
  parentLineAccountId: null,
  stats: { friendCount: 100, monthlyDeliveries: 50, unansweredCount: 2 },
} as unknown as AccountWithStats

beforeEach(() => {
  fx.canManage = true
  fx.accountsList.mockReset().mockResolvedValue({ success: true, data: [sampleAccount] })
  fx.staffList.mockReset().mockResolvedValue({
    success: true,
    data: [
      {
        id: 'st-2',
        name: '招待中の鈴木',
        email: 'suzuki@example.com',
        role: 'staff',
        isActive: true,
        inviteStatus: 'pending',
        lastLoginAt: null,
        createdAt: '2026-09-01T00:00:00Z',
      },
    ],
  })
  fx.staffResend.mockReset().mockResolvedValue({ success: true, data: {} })
  fx.staffMe.mockReset().mockResolvedValue({ success: true, data: { id: 'me', role: 'owner', email: 'me@example.com' } })
})

afterEach(cleanup)

describe('行操作の配置と狭幅カード・権限制御', () => {
  it('統括の店舗一覧はスマホ向けカード（md:hidden＋details）とデスクトップ表（md:block）を描画し、行操作から店舗を選べる', () => {
    const onSelect = vi.fn()
    const { container } = render(
      React.createElement(HqAccountList, {
        accounts: [sampleAccount],
        onSelect,
      }),
    )

    expect(container.querySelector('[data-design="List"]')).not.toBeNull()
    const mobileList = container.querySelector('ul.md\\:hidden') as HTMLElement | null
    expect(mobileList).not.toBeNull()
    expect(mobileList!.querySelector('details')).not.toBeNull()
    const desktopWrap = container.querySelector('.hidden.md\\:block')
    expect(desktopWrap).not.toBeNull()

    fireEvent.click(within(mobileList!).getByRole('button', { name: 'ログイン' }))
    expect(onSelect).toHaveBeenCalledWith('acc-1')
  })

  it('現役のアカウント一覧は共有の表の各行メニューに詳細リンクを持つ', async () => {
    render(React.createElement(AccountsListV8))
    const table = await screen.findByRole('table')
    expect(within(table).getByText('渋谷本店')).toBeTruthy()
    const menuTrigger = within(table).getByRole('button', { name: /渋谷本店|操作/ })
    fireEvent.click(menuTrigger)
    const detailLink = await screen.findByRole('menuitem', { name: /詳細|開く|設定/ })
    expect(detailLink.getAttribute('href') ?? detailLink.closest('a')?.getAttribute('href')).toContain('/accounts/detail?id=acc-1')
  })

  it('権限者一覧は権限者の行に権限変更・招待再送の操作を出し、閲覧のみでは操作を出さない', async () => {
    render(React.createElement(HqMembersV8))
    const grid = await screen.findByRole('table', { name: '権限者の一覧' })
    expect(within(grid).getByText('招待中の鈴木')).toBeTruthy()
    const menuBtn = within(grid).getByRole('button', { name: '招待中の鈴木のその他操作' })
    fireEvent.click(menuBtn)
    expect(await screen.findByRole('menuitem', { name: '権限を変更する' })).toBeTruthy()
    cleanup()

    fx.canManage = false
    render(React.createElement(HqMembersV8))
    const gridViewer = await screen.findByRole('table', { name: '権限者の一覧' })
    expect(within(gridViewer).getByText('招待中の鈴木')).toBeTruthy()
    expect(within(gridViewer).queryByRole('button', { name: '招待中の鈴木のその他操作' })).toBeNull()
  })
})
