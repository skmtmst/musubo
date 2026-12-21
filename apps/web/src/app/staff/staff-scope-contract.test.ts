// @vitest-environment happy-dom
import '@/test-utils/staff-location-reset'
import React from 'react'
import { join } from 'node:path'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { matchStaffMember } from '@/v8/settings/staff/staff-actions'

const mocks = vi.hoisted(() => ({
  users: vi.fn(),
  roles: vi.fn(),
  staffList: vi.fn(),
  staffMe: vi.fn(),
  lineAccounts: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/staff',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => React.createElement('nav', { 'aria-label': '設定の中のメニュー' }) }))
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
      staff: { ...actual.api.staff, list: mocks.staffList, me: mocks.staffMe },
      access: { ...actual.api.access, users: mocks.users, roles: mocks.roles },
    },
  }
})

import StaffPage from './page'

const staffSource = readFileSync(join(__dirname, 'page.tsx'), 'utf8')

beforeEach(() => {
  mocks.lineAccounts.mockResolvedValue({ success: true, data: [] })
  mocks.staffMe.mockResolvedValue({ success: true, data: { id: 'owner-1', name: '自分', email: 'me@example.com', role: 'owner', permissionKeys: [], policyVersion: 1 } })
  mocks.staffList.mockResolvedValue({ success: true, data: [] })
  mocks.roles.mockResolvedValue({ success: true, data: { items: [] } })
  mocks.users.mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 'orphan-1', name: '同名スタッフ', roleBundle: 'operations', email: 'orphan@example.com',
        status: 'active', accountScope: { type: 'all' }, mfaEnabled: true, lastLoginAt: null,
      }],
      summary: { active: 1, invited: 0, expiredInvitations: 0, unused90Days: 0, mfaEnabled: 1, mfaRate: 100, roleCounts: { administrator: 0, operations: 1, reception: 0, view_only: 0, custom: 0 } },
      pagination: { total: 1 },
    },
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('見せる範囲の保存とスタッフ名寄せの安全契約', () => {
  it('名前の一致だけでは名寄せせず、ID一致のみを返す', () => {
    expect(staffSource).not.toContain("user.name.includes('高田')")
    expect(staffSource).not.toContain('activeUsers[0] ?? null')
    expect(staffSource).not.toContain('candidate.name === user.name')
    const matchedByNameOnly = matchStaffMember(
      [{ id: 'other-id', name: '同名スタッフ', email: 'other@example.com' } as never],
      { id: 'orphan-1', name: '同名スタッフ', email: 'orphan@example.com' } as never,
    )
    expect(matchedByNameOnly).toBeNull()
    const matchedById = matchStaffMember(
      [{ id: 'orphan-1', name: '別名', email: 'orphan@example.com' } as never],
      { id: 'orphan-1', name: '同名スタッフ', email: 'orphan@example.com' } as never,
    )
    expect(matchedById?.id).toBe('orphan-1')
  })

  it('突合できないユーザー行には要確認を表示する', async () => {
    render(React.createElement(StaffPage))
    expect(await screen.findByText('同名スタッフ')).toBeTruthy()
    expect(screen.getByTitle(/要確認/)).toBeTruthy()
  })
})
