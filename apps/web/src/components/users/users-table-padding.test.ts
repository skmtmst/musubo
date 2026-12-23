// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableParams = new URLSearchParams()
const stableRole = verifiedStaffRole('owner')
const stableAccount = { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
  usePathname: () => '/users',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => stableRole,
  canManageRole: () => true,
}))
vi.mock('@/v8/users', () => ({
  USERS_PAGE_SIZE: 20,
  useMergedUsers: () => ({
    rows: [{
      key: 'u-1', primaryName: '山田太郎', identityKeyKind: 'uid', identityKey: 'uid-1',
      emails: [], phones: [], tags: [],
      accounts: [{ accountId: 'acc-1', accountName: '本店', friendId: 'f-1', displayName: '山田太郎', followedAt: '2026-10-01T00:00:00Z', status: 'active' }],
      latestActivityAt: '2026-10-01T00:00:00Z',
    }],
    total: 1, memberTotal: 1, page: 1, setPage: vi.fn(),
    search: '', setSearch: vi.fn(), uidFilter: 'all', setUidFilter: vi.fn(),
    accountFilter: 'all', setAccountFilter: vi.fn(),
    accounts: [{ id: 'acc-1', name: '本店' }],
    accountOptions: [{ id: 'acc-1', name: '本店' }],
    loading: false, error: null, reload: vi.fn(), onlyDups: false, setOnlyDups: vi.fn(),
  }),
}))
vi.mock('@/components/users/use-users-summary', () => ({
  useUsersSummary: () => ({ loading: false, error: null, data: { totalPeople: 1, linkedUid: 1, multiAccount: 0, unlinked: 0 } }),
}))

import UsersV8 from '@/app/users/users-screen'

const CSS = readFileSync(join(__dirname, '../../app/friends/friends-v8.module.css'), 'utf8')

afterEach(cleanup)

describe('統合ユーザーの表の左右の余白', () => {
  it('統合ユーザー表はthead/tbodyを描画し、CSSの見出し・本文セル余白12pxを保つ', () => {
    const { container } = render(React.createElement(UsersV8))
    expect(container.querySelector('table thead th')).not.toBeNull()
    expect(container.querySelector('table tbody td')).not.toBeNull()
    expect(CSS).toMatch(/\.table th\s*{[^}]*padding:\s*10px 12px/s)
    expect(CSS).toMatch(/\.table td\s*{[^}]*padding:\s*12px;/s)
  })
})
