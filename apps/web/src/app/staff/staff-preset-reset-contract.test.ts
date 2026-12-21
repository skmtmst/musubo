// @vitest-environment happy-dom
import '@/test-utils/staff-location-reset'
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { pickEntity } from '@/components/shared/entity-picker-test-helpers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StaffMember } from '@line-crm/shared'

const fixture = vi.hoisted(() => ({
  updated: [] as Array<{ id: string; data: Record<string, unknown> }>,
}))

vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => React.createElement('nav', { 'aria-label': '設定の中のメニュー' }) }))
vi.mock('@/v8/settings/staff/self-mfa', () => ({ default: () => null }))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/staff',
  useSearchParams: () => new URLSearchParams('tab=members'),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a' }) }))
vi.mock('@/components/layout/merged-tabs', () => ({
  default: () => React.createElement('nav', { 'aria-label': 'ログインユーザーのタブ' }),
  useMergedTab: () => 'members',
}))
vi.mock('@/components/shell/page-chrome', async () => ({
  ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock(),
  usePageTitle: () => undefined,
}))
vi.mock('@/components/staff/login-audit', () => ({ default: () => React.createElement('div') }))
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn().mockResolvedValue('') } }))

function makeMember(overrides: Partial<StaffMember>): StaffMember {
  return {
    id: 'staff-1',
    name: '運用担当',
    email: 'ops@example.test',
    role: 'staff',
    lineLinked: false,
    twoFactorEnabled: false,
    isActive: true,
    permissionKeys: ['/chats', '/broadcasts', 'broadcast.definition.edit'],
    permissionViewKeys: [],
    notificationPreferences: {},
    inviteStatus: 'active',
    createdAt: '2020-01-01T00:00:00.000Z',
    updatedAt: '2020-01-01T00:00:00.000Z',
    assignedLineAccountId: null,
    canAccessDescendantAccounts: false,
    policyVersion: 3,
    ...overrides,
  }
}

function makeUser(overrides: Record<string, unknown>) {
  return {
    id: 'staff-1',
    name: '運用担当',
    email: 'ops@example.test',
    jobTitle: null,
    roleBundle: 'operations',
    featureCount: 5,
    hasFieldMasks: null,
    accountScope: { type: 'all', assignedLineAccountId: null, lineAccountIds: [], includesDescendants: false },
    lastLoginAt: null,
    lastActionAt: null,
    mfaEnabled: true,
    status: 'active',
    policyVersion: 3,
    createdAt: '2020-01-01T00:00:00.000Z',
    updatedAt: '2020-01-01T00:00:00.000Z',
    ...overrides,
  }
}

const state = {
  members: [] as StaffMember[],
  users: [] as ReturnType<typeof makeUser>[],
}

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: vi.fn().mockResolvedValue({ success: true, data: [] }),
    api: {
      ...actual.api,
      staff: {
        ...actual.api.staff,
        list: async () => ({ success: true, data: state.members }),
        me: async () => ({
          success: true,
          data: makeMember({ id: 'me-1', name: '管理者', email: 'me@example.test', role: 'admin', permissionKeys: [] }),
        }),
        update: async (id: string, data: Record<string, unknown>) => {
          fixture.updated.push({ id, data })
          return { success: true, data: makeMember({}) }
        },
        loginSummary: async () => ({ success: true, data: { loginCount: 0 } }),
      },
      lineAccounts: { ...actual.api.lineAccounts, list: async () => ({ success: true, data: [] }) },
      access: {
        ...actual.api.access,
        users: async () => ({
          success: true,
          data: {
            items: state.users,
            summary: {
              active: state.users.length, invited: 0, expiredInvitations: 0, unused90Days: 0,
              mfaEnabled: state.users.length, mfaRate: 100,
              roleCounts: { administrator: 0, operations: 1, reception: 1, view_only: 0, custom: 0 },
            },
            pagination: { total: state.users.length, limit: 200, offset: 0 },
          },
        }),
        roles: async () => ({ success: true, data: { items: [] } }),
      },
      audit: { ...actual.api.audit, events: async () => ({ success: true, data: { items: [] } }) },
    },
  }
})

import StaffPage from './page'

async function openScopeEditor() {
  await act(async () => { render(React.createElement(StaffPage)) })
  const openBtn = await screen.findByRole('button', { name: '運用担当の中身を見る' })
  await act(async () => { fireEvent.click(openBtn) })
  await screen.findByText('かたまりから選ぶ')
}

async function confirmSave() {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /見せる範囲を保存/ })) })
  await screen.findByText(/見せる範囲を保存しますか/)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存する' })) })
  await waitFor(() => expect(fixture.updated).toHaveLength(1))
  return fixture.updated[0].data
}

beforeEach(() => {
  fixture.updated = []
  state.members = [
    makeMember({}),
    makeMember({ id: 'staff-2', name: '受付担当', email: 'reception@example.test', permissionKeys: ['/chats'] }),
    makeMember({ id: 'me-1', name: '管理者', email: 'me@example.test', role: 'admin', permissionKeys: [] }),
  ]
  state.users = [
    makeUser({}),
    makeUser({ id: 'staff-2', name: '受付担当', email: 'reception@example.test', roleBundle: 'reception' }),
  ]
})

afterEach(() => {
  cleanup()
})

describe('かたまりの選び直しと個別上書きの保存', () => {
  it('個別編集後にかたまりを選び直すと、個別の上書きを捨ててかたまり通りに保存する', async () => {
    await openScopeEditor()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '配信：出さない（見せない）' })) })
    const presetButton = screen.getByRole('button', { name: /受付.*受信箱と予約を担当/ })
    await act(async () => { fireEvent.click(presetButton) })

    const sent = await confirmSave()
    expect(sent.permissionScope).toBeUndefined()
  })

  it('個別編集後にほかの人と同じにすると、個別の上書きを捨ててコピー元のかたまりで保存する', async () => {
    await openScopeEditor()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '配信：出さない（見せない）' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'ほかの人と同じにする' })) })
    await pickEntity('コピー元のログインユーザー', '受付担当（受付）')

    const sent = await confirmSave()
    expect(sent.permissionScope).toBeUndefined()
  })

  it('かたまりを選び直さず個別編集したときは項目ごとの上書きを送る', async () => {
    await openScopeEditor()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '配信：出さない（見せない）' })) })

    const sent = await confirmSave()
    expect(sent.permissionScope).toBeDefined()
  })
})
