// @vitest-environment happy-dom
import React, { act } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'

const nav = vi.hoisted(() => ({
  pathname: '/webhooks',
  suspended: false,
  push: vi.fn(),
  replace: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: nav.push, replace: nav.replace, back: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('@/components/auth-guard', () => ({
  default: ({ children, suspendedSupport }: { children: React.ReactNode; suspendedSupport?: React.ReactNode }) => (
    <>{nav.suspended ? suspendedSupport : children}</>
  ),
  useOnboardingAccess: () => false,
}))

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...props
  }: React.ComponentProps<'a'> & { href: string; prefetch?: boolean }) => (
    <a href={href} {...props}>{children}</a>
  ),
}))

vi.mock('@/components/hq/platform-notices', () => ({
  default: () => <section data-testid="platform-notices">運営からのお知らせ</section>,
}))

vi.mock('@/components/shell/notification-center-data', () => ({
  loadNotificationCenter: vi.fn(async () => ({ items: [], unreadCount: 0 })),
}))

import AppShell from '@/components/app-shell'
import AppTopBar from '@/components/shell/app-top-bar'
import { PageChromeProvider } from '@/components/shell/page-chrome'
import { AccountProvider } from '@/contexts/account-context'

function stubActiveOrSuspendedFetch(tenantStatus: 'active' | 'suspended') {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/api/auth/session')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              id: 'staff-1',
              name: '山田太郎',
              role: 'owner',
              tenantStatus,
              permissionKeys: [],
              viewPermissionKeys: [],
            },
            csrfToken: 'csrf-test-token',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/accounts')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: [{ id: 'acc-1', name: '本店', displayName: '本店' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/staff/me')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { id: 'staff-1', name: '山田太郎', role: 'owner', accountScope: 'all', permissionKeys: [] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
}

describe('上の帯のマニュアルリンク（新旧外枠の統一仕様）', () => {
  const lookup = vi.fn()

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    nav.pathname = '/webhooks'
    nav.suspended = false
    nav.push.mockReset()
    nav.replace.mockReset()
    lookup.mockReset()
    vi.spyOn(api.manualLinks, 'lookup').mockImplementation(lookup)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe('新しい外枠（AppTopBar / v8Chrome）', () => {
    function renderNewShellTopBar() {
      stubActiveOrSuspendedFetch('active')
      return render(
        <AccountProvider>
          <PageChromeProvider>
            <AppTopBar />
          </PageChromeProvider>
        </AccountProvider>,
      )
    }

    it('URLを登録済みの画面（status=ok）では上の帯にマニュアルリンクが出る', async () => {
      lookup.mockResolvedValue({
        success: true,
        data: { key: '26-1', url: 'https://help.musubo.example/webhooks', status: 'ok', version: 1 },
      })
      const { container } = renderNewShellTopBar()

      const link = await screen.findByRole('link', { name: 'マニュアル' })
      expect(lookup).toHaveBeenCalledWith('26-1')
      expect(link.getAttribute('href')).toBe('https://help.musubo.example/webhooks')
      expect(container.querySelector('header[data-v8-chrome="shell"]')?.contains(link)).toBe(true)
    })

    it('URL未登録（url=null / 空文字 / 画面キー未定義）の画面ではマニュアルリンクを出さない', async () => {
      lookup.mockResolvedValueOnce({
        success: true,
        data: { key: '26-1', url: null, status: 'unset', version: null },
      })
      const view = renderNewShellTopBar()

      await waitFor(() => expect(lookup).toHaveBeenCalledWith('26-1'))
      await act(async () => { await Promise.resolve() })
      expect(screen.queryByRole('link', { name: 'マニュアル' })).toBeNull()

      nav.pathname = '/friends'
      lookup.mockResolvedValueOnce({
        success: true,
        data: { key: '3-1', url: '   ', status: 'unset', version: null },
      })
      view.rerender(
        <AccountProvider>
          <PageChromeProvider>
            <AppTopBar />
          </PageChromeProvider>
        </AccountProvider>,
      )
      await waitFor(() => expect(lookup).toHaveBeenCalledWith('3-1'))
      await act(async () => { await Promise.resolve() })
      expect(screen.queryByRole('link', { name: 'マニュアル' })).toBeNull()

      lookup.mockClear()
      nav.pathname = '/unknown-unregistered-route'
      view.rerender(
        <AccountProvider>
          <PageChromeProvider>
            <AppTopBar />
          </PageChromeProvider>
        </AccountProvider>,
      )
      await act(async () => { await Promise.resolve() })
      expect(lookup).not.toHaveBeenCalled()
      expect(screen.queryByRole('link', { name: 'マニュアル' })).toBeNull()
    })

    it('取得失敗（通信エラー・非成功応答）のときはマニュアルリンクを出さない', async () => {
      lookup.mockRejectedValueOnce(new Error('network error'))
      const view = renderNewShellTopBar()

      await waitFor(() => expect(lookup).toHaveBeenCalledWith('26-1'))
      await act(async () => { await Promise.resolve() })
      expect(screen.queryByRole('link', { name: 'マニュアル' })).toBeNull()

      nav.pathname = '/friends'
      lookup.mockResolvedValueOnce({ success: false, error: 'server error' } as never)
      view.rerender(
        <AccountProvider>
          <PageChromeProvider>
            <AppTopBar />
          </PageChromeProvider>
        </AccountProvider>,
      )
      await waitFor(() => expect(lookup).toHaveBeenCalledWith('3-1'))
      await act(async () => { await Promise.resolve() })
      expect(screen.queryByRole('link', { name: 'マニュアル' })).toBeNull()
    })

    it('登録済み画面から未登録画面へ遷移したとき、前の画面のURLを残さない', async () => {
      lookup.mockImplementation(async (screenKey: string) => ({
        success: true,
        data: {
          key: screenKey,
          url: screenKey === '26-1' ? 'https://help.musubo.example/webhooks' : null,
          status: screenKey === '26-1' ? 'ok' : 'unset',
          version: screenKey === '26-1' ? 1 : null,
        },
      }))
      const view = renderNewShellTopBar()

      const link = await screen.findByRole('link', { name: 'マニュアル' })
      expect(link.getAttribute('href')).toBe('https://help.musubo.example/webhooks')

      nav.pathname = '/friends'
      view.rerender(
        <AccountProvider>
          <PageChromeProvider>
            <AppTopBar />
          </PageChromeProvider>
        </AccountProvider>,
      )
      await waitFor(() => expect(lookup).toHaveBeenCalledWith('3-1'))
      await waitFor(() => expect(screen.queryByRole('link', { name: 'マニュアル' })).toBeNull())
    })
  })

  describe('古い外枠（AppShell SuspendedSupportWorkspace / 非v8Chrome）', () => {
    function renderLegacySuspendedShell() {
      nav.suspended = true
      stubActiveOrSuspendedFetch('suspended')
      return render(
        <AppShell>
          <div data-testid="support-body">問い合わせフォーム</div>
        </AppShell>,
      )
    }

    it.each(['/hq/support', '/hq/support/detail'])(
      '%s でURL登録済み（画面キー 36-7）なら古い外枠の上の帯にマニュアルリンクが出る',
      async (pathname) => {
        nav.pathname = pathname
        lookup.mockResolvedValue({
          success: true,
          data: { key: '36-7', url: 'https://help.musubo.example/hq-support', status: 'ok', version: 1 },
        })
        const { container } = renderLegacySuspendedShell()

        await screen.findByTestId('support-body')
        const link = await screen.findByRole('link', { name: 'マニュアル' })
        expect(lookup).toHaveBeenCalledWith('36-7')
        expect(link.getAttribute('href')).toBe('https://help.musubo.example/hq-support')
        expect(container.querySelector('[data-design-node="IwfA0"] header')?.contains(link)).toBe(true)
      },
    )

    it('古い外枠でURL未登録（url=null）のときはマニュアルリンクを出さない', async () => {
      nav.pathname = '/hq/support'
      lookup.mockResolvedValue({
        success: true,
        data: { key: '36-7', url: null, status: 'unset', version: null },
      })
      renderLegacySuspendedShell()

      await screen.findByTestId('support-body')
      await waitFor(() => expect(lookup).toHaveBeenCalledWith('36-7'))
      await act(async () => { await Promise.resolve() })
      expect(screen.queryByRole('link', { name: 'マニュアル' })).toBeNull()
    })

    it('古い外枠で取得失敗（通信エラー）のときはマニュアルリンクを出さない', async () => {
      nav.pathname = '/hq/support'
      lookup.mockRejectedValue(new Error('network error'))
      renderLegacySuspendedShell()

      await screen.findByTestId('support-body')
      await waitFor(() => expect(lookup).toHaveBeenCalledWith('36-7'))
      await act(async () => { await Promise.resolve() })
      expect(screen.queryByRole('link', { name: 'マニュアル' })).toBeNull()
    })
  })
})
