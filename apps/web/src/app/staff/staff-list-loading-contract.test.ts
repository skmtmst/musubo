// @vitest-environment happy-dom
import '@/test-utils/staff-location-reset'
import React, { act } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  tab: 'members' as 'members' | 'audit',
  auditEvents: vi.fn(),
  usersTotal: 250,
}))

vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => React.createElement('nav', { 'aria-label': '設定の中のメニュー' }) }))
vi.mock('@/components/layout/merged-tabs', () => ({
  default: () => React.createElement('nav', { 'aria-label': 'ログインユーザーのタブ' }),
  useMergedTab: () => state.tab,
}))
vi.mock('@/components/staff/login-audit', () => ({ default: () => React.createElement('div', { 'data-testid': 'login-audit' }) }))
vi.mock('@/v8/settings/staff/self-mfa', () => ({ default: () => null }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/staff',
  useSearchParams: () => new URLSearchParams(`tab=${state.tab}`),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', loading: false }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: {
        ...actual.api.staff,
        list: async () => ({ success: true, data: [] }),
        me: async () => ({
          success: true,
          data: { id: 'me', name: '自分', email: 'me@example.com', role: 'owner', permissionKeys: [], policyVersion: 1 },
        }),
      },
      lineAccounts: { ...actual.api.lineAccounts, list: async () => ({ success: true, data: [] }) },
      access: {
        ...actual.api.access,
        users: async () => ({
          success: true,
          data: {
            items: [
              {
                id: 'u1',
                name: '鈴木花子',
                email: 'suzuki@***.jp',
                roleBundle: 'operations',
                status: 'active',
                accountScope: { type: 'all', assignedLineAccountId: null, lineAccountIds: [], includesDescendants: false },
                mfaEnabled: true,
                lastLoginAt: null,
              },
            ],
            summary: {
              active: 1, invited: 0, expiredInvitations: 0, unused90Days: 0,
              mfaEnabled: 1, mfaRate: 100,
              roleCounts: { administrator: 0, operations: 1, reception: 0, view_only: 0, custom: 0 },
            },
            pagination: { total: state.usersTotal, limit: 200, offset: 0 },
          },
        }),
        roles: async () => ({ success: true, data: { items: [] } }),
      },
      audit: {
        ...actual.api.audit,
        events: state.auditEvents,
      },
    },
  }
})

import StaffPage from './page'

beforeEach(() => {
  state.tab = 'members'
  state.usersTotal = 250
  state.auditEvents.mockResolvedValue({ success: true, data: { items: [] } })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('ログインユーザー一覧の読み込み方', () => {
  it('入った記録は「入った記録」タブのときだけ選択アカウントで読み込む', async () => {
    await act(async () => { render(React.createElement(StaffPage)) })
    expect(await screen.findByText('鈴木花子')).toBeTruthy()
    expect(state.auditEvents).not.toHaveBeenCalled()

    cleanup()
    state.tab = 'audit'
    await act(async () => { render(React.createElement(StaffPage)) })
    await waitFor(() => {
      expect(state.auditEvents).toHaveBeenCalledWith({ lineAccountId: 'account-a', limit: 200 })
    })
  })

  it('200件を超えるユーザーがいるときは続きを読み込める案内を出す', async () => {
    await act(async () => { render(React.createElement(StaffPage)) })
    expect(await screen.findByText(/250/)).toBeTruthy()
  })
})
