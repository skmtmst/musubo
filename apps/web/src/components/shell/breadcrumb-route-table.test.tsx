// @vitest-environment happy-dom
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StaffMember } from '@/lib/api'
import { isPublicAuthPath } from '@/lib/auth-email'
import { isAiEntryPath } from '@/lib/login-return'
import { isMobileShellPath } from '@/lib/mobile-shell'
import { defaultTitleForPath } from '@/lib/page-title'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { opsTitleForPath } from '@/v8/ops/shell'

const nav = vi.hoisted(() => ({ path: '/hq/billing/payment-recovery' }))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/lib/api', () => ({
  api: {
    staff: { me: vi.fn().mockResolvedValue({ success: false }) },
    tenants: { me: vi.fn().mockResolvedValue({ success: false }) },
  },
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ accounts: [], selectedAccountId: null, loading: false, refreshing: false }),
}))
vi.mock('@/components/shell/notification-center-data', () => ({
  loadNotificationCenter: vi.fn().mockResolvedValue({ unreadCount: 0 }),
}))
vi.mock('@/lib/use-manual-href', () => ({ useManualHref: () => undefined }))

import ViewPermissionGate from '../view-permission-gate'
import AppTopBar, { parentCrumbForPath } from './app-top-bar'
import { DocumentTitleProvider } from './document-title'
import { PageChromeProvider } from './page-chrome'

function collectPageRoutes(root: string, parts: string[] = []): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return collectPageRoutes(join(root, entry.name), [...parts, entry.name])
    if (entry.name !== 'page.tsx') return []
    const clean = parts.filter((part) => !part.startsWith('('))
    return [clean.length === 0 ? '/' : `/${clean.join('/')}`]
  })
}

function Shell({ children }: { children?: React.ReactNode }) {
  return (
    <DocumentTitleProvider pathname={nav.path}>
      <PageChromeProvider>
        <AppTopBar />
        {children}
      </PageChromeProvider>
    </DocumentTitleProvider>
  )
}

beforeEach(() => {
  forgetStaffIdentity()
  forgetSessionSnapshot()
})

afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  forgetSessionSnapshot()
  localStorage.clear()
})

describe('パンくずの既定画面名表と全ルート網羅', () => {
  it('お支払いの確認（/hq/billing/payment-recovery）は画面本体がマウントされない待機・権限拒否時にも「ホーム › 請求 › お支払いの確認」を出す', () => {
    nav.path = '/hq/billing/payment-recovery'
    rememberStaffIdentity({
      role: 'viewer',
      accountScope: 'all',
      readOnly: true,
      permissionKeys: [],
      permissionViewKeys: [],
    } as unknown as StaffMember)

    render(
      <Shell>
        <ViewPermissionGate>
          <p>許可された中身</p>
        </ViewPermissionGate>
      </Shell>,
    )

    const crumbs = screen.getByRole('navigation', { name: 'パンくず' })
    expect(within(crumbs).getByRole('link', { name: 'ホーム' }).getAttribute('href')).toBe('/hq')
    expect(within(crumbs).getByRole('link', { name: '請求' }).getAttribute('href')).toBe('/hq/billing')
    expect(crumbs.querySelector('[aria-current="page"]')?.textContent).toBe('お支払いの確認')
    expect(parentCrumbForPath('/hq/billing/payment-recovery')).toEqual({ label: '請求', href: '/hq/billing' })
  })

  it('AppShell と OpsShell で描画されるすべての page.tsx ルートが既定画面名を持ち、パンくずが空で終わらない', () => {
    const appRoot = resolve(process.cwd(), 'src/app')
    const allRoutes = collectPageRoutes(appRoot).sort()
    expect(allRoutes.length).toBeGreaterThan(200)

    const missingAppShell: string[] = []
    const missingOps: string[] = []

    for (const route of allRoutes) {
      if (
        isPublicAuthPath(route)
        || route === '/ops/two-factor'
        || isAiEntryPath(route)
        || isMobileShellPath(route)
        || route === '/agency'
        || route.startsWith('/agency/')
      ) {
        continue
      }
      if (route === '/ops' || route.startsWith('/ops/')) {
        if (route !== '/ops' && !opsTitleForPath(route)) missingOps.push(route)
        continue
      }
      if (!defaultTitleForPath(route)) missingAppShell.push(route)
    }

    expect(missingAppShell).toEqual([])
    expect(missingOps).toEqual([])

    for (const route of [
      '/hq/billing/payment-recovery',
      '/hq/billing/line-addition',
      '/hq/billing/last-line-end',
      '/hq/billing/resume',
      '/hq/onboarding/card',
      '/common-actions/edit',
    ]) {
      cleanup()
      nav.path = route
      render(<Shell />)
      const crumbs = screen.getByRole('navigation', { name: 'パンくず' })
      expect(crumbs.querySelector('[aria-current="page"]')?.textContent).toBe(defaultTitleForPath(route))
    }
  })

  it('未登録のパスは空文字のまま保つ', () => {
    expect(defaultTitleForPath('/unknown-entry')).toBe('')
    expect(defaultTitleForPath('/hq/unknown-entry')).toBe('')
  })
})
