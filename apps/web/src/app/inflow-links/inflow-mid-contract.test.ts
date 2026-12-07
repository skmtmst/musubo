// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { clearFeatureVisibilityCache } from '@/lib/feature-visibility-cache'
// @ts-expect-error 画面確認用の見本データは素のJSで型定義を持たない。
import { ENTRY_ROUTES } from '../../../../../scripts/visual-qa/fixtures.mjs'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const fx = vi.hoisted(() => ({
  logsPage: vi.fn(),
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
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      adPlatforms: {
        ...actual.api.adPlatforms,
        list: vi.fn().mockResolvedValue({ success: true, data: [] }),
        logsPage: fx.logsPage,
      },
    },
  }
})

import InflowLinksPage from './page'
import AdHistoryTab from '@/v8/inflow-links/ad-history'

beforeEach(() => {
  clearFeatureVisibilityCache()
  verifiedStaffRole('owner')
  fx.logsPage.mockReset().mockResolvedValue({
    success: true,
    data: { items: [], total: 25, limit: 20, offset: 0 },
  })
  const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = new URL(String(input), 'http://worker.test')
    if (url.pathname === '/api/entry-routes') {
      return json({
        success: true,
        data: [{ id: 'er-1', refCode: 'ig-camp', genre: 'SNS', name: 'Instagram広告', poolId: null, isActive: true }],
      })
    }
    if (url.pathname === '/api/analytics/referrals') return json({ success: true, data: { routes: [] } })
    return json({ success: true, data: [] })
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('友だち追加URLの中規模契約（短縮URL非生成・広告ログページング・見本データ）', () => {
  it('流入一覧は存在しない短縮URL(/s/)を出さず、見本データも正しい経路形を持つ', async () => {
    const { container } = render(React.createElement(InflowLinksPage))
    await screen.findByText('Instagram広告')
    expect(container.innerHTML).not.toContain('/s/')
    expect(Array.isArray(ENTRY_ROUTES)).toBe(true)
    expect((ENTRY_ROUTES as unknown[]).length).toBeGreaterThan(0)
  })

  it('広告連携の送信履歴は媒体横断の記録を共通のページング口 logsPage で取得する', async () => {
    render(React.createElement(AdHistoryTab))
    await waitFor(() => {
      expect(fx.logsPage).toHaveBeenCalled()
    })
  })
})
