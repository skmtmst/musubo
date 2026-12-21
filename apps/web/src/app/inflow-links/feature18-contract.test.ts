// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { clearFeatureVisibilityCache } from '@/lib/feature-visibility-cache'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const fx = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() },
  account: { selectedAccountId: 'account-a', selectedAccount: null, loading: false },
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
vi.mock('@/contexts/account-context', () => ({ useAccount: () => fx.account }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))

import InflowLinksPage from './page'

beforeEach(() => {
  clearFeatureVisibilityCache()
  verifiedStaffRole('owner')
  const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const raw = typeof input === 'string' ? input : String(input)
    const url = new URL(raw.startsWith('http') ? raw : `http://worker.test${raw}`)
    if (url.pathname === '/api/entry-routes') {
      return json({
        success: true,
        data: [{
          id: 'er-1', refCode: 'ig-1', genre: 'SNS', name: '秋の投稿',
          poolId: null, tagId: null, scenarioId: null, runAccountFriendAddScenarios: true, isActive: true,
        }],
      })
    }
    if (url.pathname === '/api/analytics/ref-summary') {
      return json({
        success: true,
        data: {
          routes: [{ refCode: 'ig-1', name: '秋の投稿', clickCount: 50, friendCount: 12, latestAt: '2026-12-01T00:00:00Z' }],
          totalFriends: 12,
          friendsWithRef: 12,
          friendsWithoutRef: 0,
        },
      })
    }
    if (url.pathname === '/api/feature-settings/visibility') return json({ success: true, data: {} })
    return json({ success: true, data: [] })
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('友だち追加URLの画面構成と実件数表示', () => {
  it('実APIから取得した経路と件数を描き、準備中の仮文言を出さない', async () => {
    const { container } = render(React.createElement(InflowLinksPage))
    await screen.findByText('秋の投稿')
    expect(container.textContent).toContain('50')
    expect(container.textContent).toContain('12')
    expect(container.textContent).not.toContain('準備中')
  })
})
