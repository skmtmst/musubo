// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StaffMember } from '@line-crm/shared'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { expectPermissionLocked } from '@/test-utils/permission-locked-control'

const fx = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'viewer' | null,
  usersList: vi.fn(),
  accountsList: vi.fn(),
  stats: vi.fn(),
  personGet: vi.fn(),
  pageTitle: vi.fn(),
  pageCrumbs: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/users',
}))
vi.mock('@/components/shell/page-chrome', async () => ({
  ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock(),
  usePageTitle: (title: string | null | undefined) => fx.pageTitle(title),
  usePageCrumbs: (crumbs: unknown) => fx.pageCrumbs(crumbs),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '見本本店', isActive: true }], loading: false }),
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => fx.role,
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      usersGrouped: { ...actual.api.usersGrouped, list: fx.usersList },
      lineAccounts: { ...actual.api.lineAccounts, list: fx.accountsList },
      duplicates: { ...actual.api.duplicates, stats: fx.stats },
      mergedPeople: { ...actual.api.mergedPeople, get: fx.personGet },
    },
  }
})

import UsersV8 from './users-screen'
import MergedUsersV8 from '@/v8/friends/merged/merged'
import MergedPersonDetailViewV8 from '@/components/merged-person/merged-person-detail-v8'
import { menuOwnerForScreen, sidebarMenuOwnerForScreen } from '@/lib/menu'

const SAMPLE_ROW = {
  identityKey: 'uid:person-sample-1',
  identityKeyKind: 'uid' as const,
  displayName: '見本 太郎',
  pictureUrl: null,
  emails: ['sample@example.test'],
  phones: [],
  accounts: [
    {
      accountId: 'acc-1',
      accountName: '見本本店',
      lineUserId: 'U-sample-1',
      isFollowing: true,
      joinedAt: '2026-10-01T00:00:00Z',
      friendId: 'f-sample-1',
    },
  ],
  accountCount: 1,
  lastActivityAt: '2026-10-02T01:00:00Z',
}

let fetchSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  fx.role = 'owner'
  rememberStaffIdentity({ id: 'staff-1', role: 'owner' } as StaffMember)
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
  fx.accountsList.mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '見本本店', isActive: true }] })
  fx.stats.mockResolvedValue({ success: true, data: { uniquePeople: 1, totalFollowing: 1, friendDups: 0 } })
  fx.usersList.mockResolvedValue({
    success: true,
    data: { memberAccountId: 'acc-1', rows: [SAMPLE_ROW], total: 1, page: 1, pageSize: 50, computedAt: '' },
  })
  fx.personGet.mockResolvedValue({
    success: true,
    data: {
      id: 'person-sample-1',
      status: 'active',
      revision: 1,
      primaryDisplayName: '見本 太郎',
      linkedFriends: [
        {
          friendId: 'f-sample-1',
          displayName: '見本 太郎',
          lineAccountId: 'acc-1',
          lineAccountName: '見本本店',
          isFollowing: true,
          linkedAt: '2026-10-01T00:00:00Z',
          linkMethod: 'operator_review',
        },
      ],
      deliveryPriorities: [{ friendId: 'f-sample-1', purpose: 'broadcast', priority: 1, isActive: true }],
      profileValues: [],
      profileCandidates: [],
      tagCandidates: [],
      history: [],
    },
  })
})

afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  fetchSpy.mockRestore()
  vi.clearAllMocks()
})

describe('統合ユーザー一覧の共通型と権限表示', () => {
  it('ListPage・数の帯・ListToolbar・DataTable・ページ送りとタブ移動を備え、絞り込み空状態から条件を解除できる', async () => {
    const { container } = render(<UsersV8 />)
    await screen.findByText('見本 太郎')

    expect(container.querySelector('[data-page-template="list"]')).not.toBeNull()
    expect(container.querySelector('[data-template-region="stats"] [data-kpi-strip]')).not.toBeNull()
    expect(container.querySelector('[data-template-region="toolbar"] [data-shared-part="list-toolbar"]')).not.toBeNull()
    expect(container.querySelector('[data-template-region="content"] [data-shared-part="list-table"]')).not.toBeNull()
    expect(container.querySelector('[data-template-region="pagination"]')?.textContent).toContain('1人中 1〜1人')
    expect(screen.getByRole('navigation', { name: '友だちの画面' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'CSVで書き出す・取り込む' }).getAttribute('href')).toBe('/friends/migrations')
    expect(menuOwnerForScreen('/users', '')).toBeUndefined()
    expect(sidebarMenuOwnerForScreen('/users', '')).toEqual(['friends'])
    expect(fx.pageTitle).toHaveBeenLastCalledWith('統合ユーザー')
    expect(fx.pageCrumbs).toHaveBeenLastCalledWith([{ label: '友だち', href: '/friends' }])

    const uidSelect = screen.getByRole('button', { name: 'UID連携で絞り込む' })
    expect(uidSelect.textContent?.replace(/\s+/g, '')).toBe('UID連携：すべて')
    fireEvent.click(uidSelect)
    expect(await screen.findByRole('option', { name: '連携済み' })).toBeTruthy()
    expect(screen.getByRole('option', { name: '未連携・要確認' })).toBeTruthy()
    fireEvent.click(uidSelect)

    fireEvent.click(screen.getByRole('button', { name: '詳細を見る →' }))
    await screen.findByText('同じ人に重なって届かないようにする')
    expect(fx.pageTitle).toHaveBeenLastCalledWith('統合ユーザーの詳細')
    const detailCrumbs = fx.pageCrumbs.mock.calls.at(-1)?.[0] as Array<{ label: string; href?: string; onSelect?: () => void }>
    expect(detailCrumbs.map((c) => c.label)).toEqual(['友だち', '統合ユーザー'])
    await waitFor(() => {
      detailCrumbs[1]?.onSelect?.()
    })
    await screen.findByText('見本 太郎')

    fx.usersList.mockResolvedValue({
      success: true,
      data: { memberAccountId: 'acc-1', rows: [], total: 0, page: 1, pageSize: 50, computedAt: '' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: '複数アカウントのみ' }))
    await screen.findByText('条件に合う統合ユーザーはありません')
    fireEvent.click(screen.getByRole('button', { name: '条件を外す' }))
    await waitFor(() => expect((screen.getByRole('checkbox', { name: '複数アカウントのみ' }) as HTMLInputElement).checked).toBe(false))
    await screen.findByText('統合ユーザーはまだありません')
  })

  it('閲覧のみ権限では統合ユーザー一覧の両経路で閲覧帯を出し、作成・CSV操作を灰色と理由つきで拒否する', async () => {
    fx.role = 'viewer'
    rememberStaffIdentity({ id: 'viewer-1', role: 'viewer', readOnly: true } as StaffMember)

    const directView = render(<UsersV8 />)
    await screen.findByText('見本 太郎')
    expect(directView.container.querySelector('[data-read-only-notice]')).not.toBeNull()
    for (const label of ['統合ユーザーを作る', 'CSVで書き出す', 'CSVで書き出す・取り込む']) {
      await expectPermissionLocked(screen.getByRole('button', { name: label }))
    }
    expect(fx.usersList.mock.calls.some(([arg]) => (arg as { pageSize?: number })?.pageSize === 200)).toBe(false)
    cleanup()

    const tabView = render(<MergedUsersV8 />)
    await screen.findByText('見本 太郎')
    expect(tabView.container.querySelector('[data-read-only-notice]')).not.toBeNull()
    for (const label of ['統合ユーザーを作る', 'CSVで書き出す']) {
      await expectPermissionLocked(screen.getByRole('button', { name: label }))
    }
  })

  it('閲覧のみ権限で詳細を開いても編集・順位変更・解除を隠さず灰色と理由つきで拒否する', async () => {
    fx.role = 'viewer'
    rememberStaffIdentity({ id: 'viewer-1', role: 'viewer', readOnly: true } as StaffMember)

    const detailView = render(<MergedPersonDetailViewV8 personId="person-sample-1" onClose={() => {}} />)
    await screen.findByText('同じ人に重なって届かないようにする')
    expect(detailView.container.querySelector('[data-read-only-notice]')).not.toBeNull()
    for (const label of ['使う値を直す', '目的ごとの順位を編集 →', '解除する']) {
      await expectPermissionLocked(screen.getByRole('button', { name: label }))
    }
    await expectPermissionLocked(screen.getByRole('switch'))
  })
})
