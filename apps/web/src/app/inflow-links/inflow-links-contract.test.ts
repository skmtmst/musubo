// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { clearFeatureVisibilityCache } from '@/lib/feature-visibility-cache'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const fx = vi.hoisted(() => ({
  role: 'owner',
  accountId: 'account-a',
  router: { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => fx.router,
  usePathname: () => '/inflow-links',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, selectedAccount: null, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => fx.role,
}))

import InflowLinksPage from './page'

beforeEach(() => {
  clearFeatureVisibilityCache()
  fx.role = 'owner'
  fx.accountId = 'account-a'
  verifiedStaffRole('owner')
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('流入経路一覧の権限・失敗再試行・古い応答破棄', () => {
  it('閲覧のみにはフォルダ追加を出さず、読込失敗には再試行を出し、アカウント切替後の古い応答を破棄する', async () => {
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

    // 1. 閲覧のみではフォルダ追加の入口を出さない
    fx.role = 'staff'
    verifiedStaffRole('staff')
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = new URL(String(input), 'http://worker.test')
      if (url.pathname === '/api/entry-routes') return json({ success: true, data: [{ id: 'r1', refCode: 'c1', genre: 'SNS', name: '閲覧確認ルート', poolId: null, isActive: true }] })
      if (url.pathname === '/api/analytics/referrals') return json({ success: true, data: { routes: [] } })
      return json({ success: true, data: [] })
    }))
    const viewerView = render(React.createElement(InflowLinksPage))
    await screen.findByText('閲覧確認ルート')
    expect(viewerView.container.textContent).not.toContain('選ぶと右側のリンクが切り替わります')
    expect(screen.queryByRole('button', { name: 'フォルダを追加' })).toBeNull()
    viewerView.unmount()

    // 2. 取得失敗は再読込ボタンを出す
    fx.role = 'owner'
    verifiedStaffRole('owner')
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = new URL(String(input), 'http://worker.test')
      if (url.pathname === '/api/entry-routes') return json({ success: false, error: 'boom' }, 500)
      return json({ success: true, data: [] })
    }))
    const failView = render(React.createElement(InflowLinksPage))
    expect(await screen.findByRole('button', { name: /もう一度読み込む|再試行/ })).toBeTruthy()
    failView.unmount()

    // 3. アカウント切替後に届いた前のアカウントの応答で上書きしない
    let resolveOld!: (res: Response) => void
    let routeCalls = 0
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = new URL(String(input), 'http://worker.test')
      if (url.pathname === '/api/entry-routes') {
        routeCalls += 1
        if (routeCalls === 1) return new Promise<Response>((r) => { resolveOld = r })
        return json({ success: true, data: [{ id: 'rb', refCode: 'cb', genre: '店頭', name: 'B店の経路', poolId: null, isActive: true }] })
      }
      if (url.pathname === '/api/analytics/referrals') return json({ success: true, data: { routes: [] } })
      return json({ success: true, data: [] })
    }))
    const switchView = render(React.createElement(InflowLinksPage))
    fx.accountId = 'account-b'
    switchView.rerender(React.createElement(InflowLinksPage))
    await screen.findByText('B店の経路')
    await act(async () => {
      resolveOld(json({ success: true, data: [{ id: 'ra', refCode: 'ca', genre: 'SNS', name: 'A店の古い経路', poolId: null, isActive: true }] }))
    })
    await waitFor(() => expect(screen.getByText('B店の経路')).toBeTruthy())
    expect(screen.queryByText('A店の古い経路')).toBeNull()
  })
})
