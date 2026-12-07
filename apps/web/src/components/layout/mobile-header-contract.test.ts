// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { PageChromeProvider } from '@/components/shell/page-chrome'

const stableRouter = { push: vi.fn(), replace: vi.fn() }
vi.mock('next/navigation', () => ({ useRouter: () => stableRouter, usePathname: () => '/settings', useSearchParams: () => new URLSearchParams() }))
vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
const failedAccount = {
  accounts: [],
  selectedAccountId: null,
  selectedAccount: null,
  loading: false,
  error: 'network',
  refreshAccounts: vi.fn(),
  selectAccount: vi.fn(),
}
vi.mock('@/contexts/account-context', () => ({ useAccount: () => failedAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => verifiedStaffRole('owner'),
  useStaffIdentity: () => ({ id: 's-1', name: '管理者', role: 'owner', email: 'a@example.com' }),
}))
vi.mock('@/components/auth-guard', () => ({ useOnboardingAccess: () => ({ showSetup: false, href: '/getting-started' }) }))
vi.mock('@/lib/use-manual-href', () => ({ useManualHref: () => null }))

import AppTopBar from '@/components/shell/app-top-bar'

const SIDEBAR_CSS = readFileSync(join(__dirname, 'sidebar.module.css'), 'utf8')
const APP_SHELL_CSS = readFileSync(join(__dirname, '..', 'app-shell.module.css'), 'utf8')
const GLOBALS = readFileSync(join(__dirname, '..', '..', 'app', 'globals.css'), 'utf8')

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('モバイル固定ヘッダーと上部バーの折りたたみ契約', () => {
  it('アカウント一覧の失敗帯はPC用上部バーの折りたたみ枠の外に描画される', () => {
    const { container } = render(
      React.createElement(PageChromeProvider, null, React.createElement(AppTopBar)),
    )
    const wrap = container.querySelector('.v8-topbar-wrap')
    expect(wrap).not.toBeNull()
    expect(wrap?.className).toContain('hidden')
    expect(wrap?.className).toContain('xl:block')
    const alert = screen.getByRole('alert')
    expect(wrap?.contains(alert)).toBe(false)
  })

  it('ヘッダー高さ・本文オフセット・省略表示のCSSトークンを統一管理する', () => {
    // レスポンシブメディアクエリと省略スタイルは happy-dom で実測できないため CSS を確認する。
    expect(SIDEBAR_CSS).toContain('text-overflow: ellipsis')
    expect(SIDEBAR_CSS).toContain('height: var(--mobile-header-height)')
    expect(APP_SHELL_CSS).toContain('@media (max-width: 1279.98px)')
    expect(APP_SHELL_CSS).toContain('padding-top: var(--mobile-header-height)')
    expect(APP_SHELL_CSS).not.toContain('padding-top: 72px')
    expect(GLOBALS).toContain('--mobile-header-height')
  })
})
