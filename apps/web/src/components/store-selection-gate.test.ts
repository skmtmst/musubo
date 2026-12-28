// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { storeSelectionHref } from '@/lib/hq-navigation'

const state = vi.hoisted(() => ({
  pathname: '/friends',
  loading: false,
  selectedAccountId: null as string | null,
  accounts: [] as Array<{ id: string; name: string }>,
  error: null as string | null,
  unansweredCount: vi.fn(),
  visibility: vi.fn(),
  featureGet: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  AccountProvider: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  useOptionalAccount: () => ({ selectedAccountId: state.selectedAccountId }),
  useAccount: () => ({
    loading: state.loading,
    selectedAccountId: state.selectedAccountId,
    accounts: state.accounts,
    error: state.error,
    refreshing: false,
    refreshAccounts: vi.fn(),
  }),
}))
vi.mock('./auth-guard', () => ({
  default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  useOnboardingAccess: () => false,
}))
vi.mock('./hq-access-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))
vi.mock('./view-permission-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))
vi.mock('./root-landing-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))
vi.mock('./feature-disabled-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))
vi.mock('./line-account-entry-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))
vi.mock('./auth-refresh-context', () => ({ useAuthSessionRefreshing: () => false }))
vi.mock('./shell/app-top-bar', () => ({
  default: () => React.createElement('div', { 'data-testid': 'top-bar' }),
  defaultTitleForPath: () => 'テスト',
}))
vi.mock('./session-lost-notice', () => ({ default: () => null }))
vi.mock('./ops/impersonation-notice', () => ({ default: () => null }))
vi.mock('./unfamiliar-login-notice', () => ({ default: () => null }))
vi.mock('./shared/command-palette', () => ({ default: () => null }))
vi.mock('./shared/hover-prefetch', () => ({ default: () => null }))
vi.mock('./shared/row-entrance-settle', () => ({ default: () => null }))
vi.mock('@/v8/onboarding/public/guide-overlay/index', () => ({
  GuideHost: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}))
vi.mock('@/lib/use-brand', () => ({ useBrand: () => ({ name: '会社', iconUrl: null }) }))
vi.mock('@/components/layout/sidebar-identity', () => ({ default: () => null }))
vi.mock('@/components/layout/sidebar-version', () => ({ default: () => null }))
vi.mock('@/components/hq/account-menu', () => ({ default: () => null, SidebarAccountMenu: () => null }))
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ data: { style: 'restaurant' }, status: 'ready', error: null, reload: vi.fn() }) }))
vi.mock('@/lib/api', () => ({
  api: {
    featureSettings: { visibility: state.visibility, get: state.featureGet },
    inbox: { unanswered: { count: state.unansweredCount } },
    nenMembers: { overview: vi.fn(async () => ({ success: true, data: { pendingPhotos: 0 } })) },
    health: { summary: vi.fn(async () => ({ success: true, data: { warningCount: 0, dangerCount: 0 } })) },
  },
}))

import AppShell from './app-shell'
import StoreSelectionGate from './store-selection-gate'
import Sidebar, { clearSidebarCountCache } from './layout/sidebar'

beforeEach(() => {
  clearSidebarCountCache()
  state.pathname = '/friends'
  state.loading = false
  state.selectedAccountId = null
  state.accounts = []
  state.error = null
  state.unansweredCount.mockReset().mockResolvedValue({ success: true, data: { total: 3, byAccount: [] } })
  state.visibility.mockReset().mockResolvedValue({ success: true, data: { features: {} } })
  state.featureGet.mockReset().mockResolvedValue({ success: true, data: { features: {}, sidebarOrder: null, sidebarItemOrder: null, specializedFeatureKeys: [] } })
})

afterEach(cleanup)

describe('店舗未選択の共通ゲート', () => {
  it.each(['/friends', '/chats', '/tags', '/templates', '/rich-menus', '/form-submissions'])('AppShellの共通入口が%sで子画面のマウントを止め、統括への案内と戻り先を出す', async (pathname) => {
    state.pathname = pathname
    window.history.replaceState({}, '', `${pathname}?tab=all`)
    const childMounted = vi.fn()
    function Child() {
      childMounted()
      return React.createElement('div', null, '子画面本文')
    }

    const { container } = render(React.createElement(AppShell, null, React.createElement(Child)))
    expect(childMounted).not.toHaveBeenCalled()
    expect(container.querySelector('[data-design="Empty"]')).not.toBeNull()
    expect(screen.getByRole('heading', { name: 'LINE公式アカウントを選んでください' })).toBeTruthy()
    await waitFor(() => {
      const link = screen.getByRole('link', { name: 'LINE公式アカウントを選択する' })
      expect(link.getAttribute('href')).toBe(storeSelectionHref(`${pathname}?tab=all`))
    })
  })

  it('読み込み中と選択済みを未選択と区別して表示を切り替える', () => {
    state.loading = true
    const { container, rerender } = render(
      React.createElement(StoreSelectionGate, null, React.createElement('div', null, '店舗データ')),
    )
    expect(container.querySelector('[data-design="Empty"]')).toBeNull()
    expect(screen.queryByText('店舗データ')).toBeNull()

    state.loading = false
    state.selectedAccountId = 'acc-1'
    rerender(React.createElement(StoreSelectionGate, null, React.createElement('div', null, '店舗データ')))
    expect(screen.getByText('店舗データ')).toBeTruthy()
  })

  it('店舗未選択中はサイドバーの店舗別未対応件数取得を始めない', async () => {
    state.selectedAccountId = null
    render(React.createElement(Sidebar))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(state.unansweredCount).not.toHaveBeenCalled()
  })
})
