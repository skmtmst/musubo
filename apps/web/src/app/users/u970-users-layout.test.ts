// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  grouped: vi.fn(),
  accounts: [{ id: 'acc-1', name: '公式A', isActive: true }],
  summary: { stats: { uniquePeople: 1 }, loading: false, error: false, reload: vi.fn() },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/users',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: mocks.accounts, loading: false }),
}))
vi.mock('@/components/users/use-users-summary', () => ({
  useUsersSummary: () => mocks.summary,
}))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: { ...actual.api.lineAccounts, list: async () => ({ success: true, data: mocks.accounts }) },
      usersGrouped: { ...actual.api.usersGrouped, list: mocks.grouped },
    },
  }
})

import UsersV8 from './users-screen'

// テーブル幅100%と見出しのwhite-space: nowrapはhappy-domで計算できないためCSSを直接検査する。
const CSS = readFileSync(join(__dirname, '../friends/friends-v8.module.css'), 'utf8')

beforeEach(() => {
  mocks.grouped.mockResolvedValue({
    success: true,
    data: {
      rows: [{
        identityKey: 'uid:1', identityKeyKind: 'uid', displayName: '統合太郎', pictureUrl: null, emails: [], phones: [],
        accounts: [{ accountId: 'acc-1', accountName: '公式A', lineUserId: 'U1', isFollowing: true, joinedAt: '2026-10-01T00:00:00Z', friendId: 'f-1' }],
        accountCount: 1, lastActivityAt: '2026-10-01T00:00:00Z',
      }],
      items: [],
      total: 1,
      page: 1,
      pageSize: 50,
    },
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('統合ユーザーの配置と表の折り返し防止', () => {
  it('主要操作と検索欄を独立して描画し、表の見出しを1行に保つ', async () => {
    const { container } = render(React.createElement(UsersV8))
    expect(await screen.findByText('統合太郎')).toBeTruthy()
    expect(screen.getByLabelText('統合ユーザーを検索')).toBeTruthy()
    expect(container.querySelector('table')).not.toBeNull()
    expect(CSS).toMatch(/\.table\s*\{[\s\S]*?width: 100%/)
    expect(CSS).toMatch(/\.table th\s*\{[\s\S]*?white-space: nowrap/)
  })
})
