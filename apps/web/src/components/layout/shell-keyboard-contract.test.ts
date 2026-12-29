// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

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
vi.mock('./sidebar', () => ({ default: () => React.createElement('nav', { 'aria-label': 'メニュー' }, React.createElement('a', { href: '/friends' }, '友だち')) }))
vi.mock('../shell/app-top-bar', () => ({ default: () => React.createElement('header', null, 'トップバー') }))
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
import styles from '../app-shell.module.css'

afterEach(cleanup)

describe('本文へ移動', () => {
  it('シェルの先頭に置き、本文のmainランドマークへ焦点移動できるリンクを描画する', () => {
    const { container } = render(React.createElement(AppShell, null, React.createElement('div', null, '画面の中身')))

    const skipLink = screen.getByRole('link', { name: '本文へ移動' })
    const main = screen.getByRole('main')

    expect(skipLink.getAttribute('href')).toBe('#main-content')
    expect(skipLink.className).toContain(styles.skipLink)
    expect(getComputedStyle(skipLink).display).not.toBe('none')

    expect(main.id).toBe('main-content')
    expect(main.getAttribute('tabindex')).toBe('-1')

    // 先頭のリンクが本文へ移動であり、メニュー項目より前に置かれる
    const allLinks = Array.from(container.querySelectorAll('a'))
    expect(allLinks[0]).toBe(skipLink)
    expect(skipLink.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // happy-dom/jsdomではCSSのtransformと:focus-visibleによる表示切替を実測できないため、このCSS条件だけは文字で確認を残す。
    const shellCss = readFileSync(join(__dirname, '..', 'app-shell.module.css'), 'utf8')
    const block = shellCss.match(/\.skipLink \{[\s\S]*?\}/)?.[0] ?? ''
    expect(block).toContain('transform: translateY(-200%)')
    expect(block).not.toContain('display: none')
    expect(shellCss).toMatch(/\.skipLink:focus-visible \{\s*transform: none;/)
  })
})
