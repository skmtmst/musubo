// @vitest-environment happy-dom
import React from 'react'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mainLandmarkOffenders } from '../../../scripts/single-main-landmark.mjs'

vi.mock('next/navigation', () => ({
  usePathname: () => '/friends',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({
  AccountProvider: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  useOptionalAccount: () => ({ selectedAccountId: 'acc-1' }),
  useAccount: () => ({ loading: false, selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '店舗A' }], error: null, refreshing: false, refreshAccounts: vi.fn() }),
}))
vi.mock('../auth-guard', () => ({
  default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  useOnboardingAccess: () => false,
}))
vi.mock('../hq-access-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))
vi.mock('../view-permission-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))
vi.mock('../root-landing-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))
vi.mock('../store-selection-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))
vi.mock('../feature-disabled-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))
vi.mock('../auth-refresh-context', () => ({ useAuthSessionRefreshing: () => false }))
vi.mock('./sidebar', () => ({ default: () => null }))
vi.mock('../shell/app-top-bar', () => ({ default: () => null }))
vi.mock('../session-lost-notice', () => ({ default: () => null }))
vi.mock('../ops/impersonation-notice', () => ({ default: () => null }))
vi.mock('../unfamiliar-login-notice', () => ({ default: () => null }))
vi.mock('../shared/command-palette', () => ({ default: () => null }))
vi.mock('../shared/hover-prefetch', () => ({ default: () => null }))
vi.mock('../shared/row-entrance-settle', () => ({ default: () => null }))
vi.mock('@/v8/onboarding/public/guide-overlay/index', () => ({
  GuideHost: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}))

import AppShell from '../app-shell'

const SRC = join(__dirname, '../..')

afterEach(cleanup)

describe('本文の目印は1つだけ', () => {
  it('共通の枠の中で描く画面はmainを重複させず、AppShellが1つだけ#main-contentを描画する', () => {
    const offenders = mainLandmarkOffenders(SRC)
    expect(offenders).toEqual([])

    const { container } = render(React.createElement(AppShell, null, React.createElement('div', null, '画面の中身')))
    const mains = container.querySelectorAll('main')
    expect(mains).toHaveLength(1)
    expect(mains[0].id).toBe('main-content')
  })
})
