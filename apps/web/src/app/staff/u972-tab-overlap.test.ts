// @vitest-environment happy-dom
import '@/test-utils/staff-location-reset'
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

// タブのflex-wrapとwhite-space: nowrapはhappy-domで計算できないためCSSを直接検査する。
const CSS = readFileSync(join(__dirname, '../../v8/settings/staff/staff.module.css'), 'utf8')

beforeEach(() => {
  mocks.lineAccounts.mockResolvedValue({ success: true, data: [] })
  mocks.staffMe.mockResolvedValue({ success: true, data: { id: 'owner-1', name: '自分', email: 'me@example.com', role: 'owner', permissionKeys: [], policyVersion: 1 } })
  mocks.staffList.mockResolvedValue({ success: true, data: [] })
  mocks.roles.mockResolvedValue({ success: true, data: { items: [] } })
  mocks.users.mockResolvedValue({
    success: true,
    data: { items: [], summary: { active: 0, invited: 0, expiredInvitations: 0, unused90Days: 0, mfaEnabled: 0, mfaRate: 0, roleCounts: { administrator: 0, operations: 0, reception: 0, view_only: 0, custom: 0 } }, pagination: { total: 0 } },
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('スタッフのタブと追加操作の重なり防止', () => {
  it('招待リンクをタブ行から独立して描画し、タブ折り返しCSSを保つ', async () => {
    const { container } = render(React.createElement(StaffPage))
    await waitFor(() => expect(container.querySelector('a[href="/staff/new"]')).not.toBeNull())
    expect(container.querySelector('[data-tabs-row]')).toBeNull()
    expect(CSS).toMatch(/\.tabs\s*{[^}]*flex-wrap: wrap/s)
    expect(CSS).toMatch(/\.tab\s*{[^}]*white-space: nowrap/s)
  })
})
