// @vitest-environment happy-dom
import '@/test-utils/staff-location-reset'
import React from 'react'
import { join } from 'node:path'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  users: vi.fn(),
  roles: vi.fn(),
  staffList: vi.fn(),
  staffMe: vi.fn(),
  lineAccounts: vi.fn(),
  auditEvents: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
const stableRouter = { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }
const stableParams = new URLSearchParams()
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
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
      audit: { ...actual.api.audit, events: mocks.auditEvents },
    },
  }
})

import StaffPage from './page'
import StaffEditPage from './edit/page'
import LoginAudit from '@/components/staff/login-audit'

const staffSource = readFileSync(join(__dirname, 'page.tsx'), 'utf8')
const newStaffSource = readFileSync(join(__dirname, 'new/page.tsx'), 'utf8')

beforeEach(() => {
  mocks.lineAccounts.mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '本店', isActive: true }] })
  mocks.staffMe.mockResolvedValue({ success: true, data: { id: 'owner-1', name: '自分', email: 'me@example.com', role: 'owner', permissionKeys: [], policyVersion: 1 } })
  mocks.staffList.mockResolvedValue({
    success: true,
    data: [
      { id: 'staff-a', name: '有効スタッフ', email: 'a@example.com', role: 'staff', isActive: true, lineLinked: false, twoFactorEnabled: true, inviteStatus: 'active', permissionKeys: [], notificationPreferences: {}, createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z', assignedLineAccountId: null, canAccessDescendantAccounts: false },
      { id: 'staff-b', name: '停止スタッフ', email: 'b@example.com', role: 'staff', isActive: false, lineLinked: false, twoFactorEnabled: false, inviteStatus: 'active', permissionKeys: [], notificationPreferences: {}, createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z', assignedLineAccountId: null, canAccessDescendantAccounts: false },
    ],
  })
  mocks.users.mockResolvedValue({
    success: true,
    data: {
      items: [
        { id: 'staff-a', name: '有効スタッフ', roleBundle: 'operations', email: 'a@example.com', status: 'active', accountScope: { type: 'all' }, mfaEnabled: true, lastLoginAt: null },
        { id: 'staff-b', name: '停止スタッフ', roleBundle: 'operations', email: 'b@example.com', status: 'suspended', accountScope: { type: 'all' }, mfaEnabled: false, lastLoginAt: null },
      ],
      summary: { active: 1, invited: 0, expiredInvitations: 0, unused90Days: 0, mfaEnabled: 1, mfaRate: 50, roleCounts: { administrator: 0, operations: 2, reception: 0, view_only: 0, custom: 0 } },
      pagination: { total: 2 },
    },
  })
  mocks.roles.mockResolvedValue({ success: true, data: { items: [] } })
  mocks.auditEvents.mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 'ev-1', createdAt: '2026-10-01T00:00:00Z', occurredAt: '2026-10-01T00:00:00Z',
        actor: { id: 'owner-1', name: '監査太郎', role: 'owner' },
        action: 'staff.update', actionLabel: 'スタッフ更新', targetType: 'staff', targetName: '有効スタッフ',
        result: 'success', riskLevel: 'normal', location: 'Tokyo',
        changes: [{ field: 'role', before: 'staff', after: 'admin' }],
        before: { role: 'staff' }, after: { role: 'admin' },
      }],
      summary: { periodDays: 30, total: 1, deleted: 0, sent: 0, changed: 1, logins: 0, suspiciousLogins: 0, attention: 0 },
      pagination: { total: 1, page: 1, limit: 20 },
    },
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ログインユーザーと入った記録の操作契約', () => {
  it('不要導線・物理削除・古い記入例を置かず、一覧・無効化・個人権限編集を提供する', async () => {
    expect(staffSource).not.toContain('権限を編集')
    expect(staffSource).not.toContain('設定を促す')
    expect(staffSource).not.toContain('このユーザーを完全に削除する')
    expect(staffSource).not.toContain('完全に削除する')
    expect(staffSource).not.toContain('function RolePermissionMatrix')
    expect(newStaffSource).not.toContain('山本 恭平')
    expect(newStaffSource).not.toContain('yamamoto@example.com')

    render(React.createElement(StaffPage))
    const table = await screen.findByRole('table', { name: 'ユーザーの一覧' })
    await waitFor(() => expect(within(table).getByRole('button', { name: '有効スタッフの中身を見る' })).toBeTruthy())
    expect(mocks.users).toHaveBeenCalled()
    expect(mocks.roles).toHaveBeenCalled()

    fireEvent.click(within(table).getByRole('button', { name: '有効スタッフの中身を見る' }))
    expect(await screen.findByText('かたまりから選ぶ')).toBeTruthy()
    expect(document.body.textContent).toContain('項目ごとに決める')
    expect(document.body.textContent).toContain('この決め方で、この人にはこう見えます')
    fireEvent.click(screen.getAllByRole('button', { name: /閲覧のみ/ })[0]!)
    expect(await screen.findByRole('button', { name: '見せる範囲を保存する' })).toBeTruthy()
    cleanup()

    stableParams.set('id', 'staff-a')
    render(React.createElement(StaffEditPage))
    expect(await screen.findByRole('button', { name: 'このユーザーを無効にする' })).toBeTruthy()
    stableParams.delete('id')
  })

  it('入った記録はapi.audit.eventsを呼び、異変札と設計列・詳細差分を描画する', async () => {
    render(React.createElement(LoginAudit))
    await waitFor(() => expect(mocks.auditEvents).toHaveBeenCalled())
    for (const word of ['削除した操作', '配信した操作', 'いつもと違う場所から', '気になるもの']) {
      expect(document.body.textContent).toContain(word)
    }
    const actorCell = await screen.findByText(/監査太郎/)
    fireEvent.click(actorCell.closest('tr')!)
    expect(await screen.findByText(/元の値 → 新しい値/)).toBeTruthy()
  })
})
