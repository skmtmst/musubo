// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyValue } from '@/components/shared/empty-value'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const fx = vi.hoisted(() => ({ coupon: false,
  calls: [] as string[],
  router: { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() },
  params: new URLSearchParams('id=er-special'),
  account: { selectedAccountId: 'account-a', selectedAccount: null, loading: false },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => fx.router,
  usePathname: () => '/inflow-links/detail',
  useSearchParams: () => fx.params,
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => fx.account }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))

import InflowLinkDetailPage from './page'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.calls = []
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const raw = input instanceof Request ? input.url : String(input)
    fx.calls.push(raw)
    const url = new URL(raw.startsWith('http') ? raw : `http://worker.test${raw}`)
    const route = {
      id: 'er-special', refCode: 'a+b/c', genre: '店頭', name: '店頭チラシ',
      poolId: null, tagId: null, scenarioId: null, introTemplateId: null, redirectUrl: null,
      isActive: true, couponEnabled: fx.coupon, couponAssetId: fx.coupon ? 'coupon-1' : null, lineAccountId: 'account-a', createdAt: '2026-09-12T10:00:00+09:00',
    }
    if (url.pathname === '/api/entry-routes') return json({ success: true, data: [route] })
    if (url.pathname === '/api/entry-routes/er-special') return json({ success: true, data: route })
    if (url.pathname === '/api/entry-routes/er-special/funnel') return json({ success: false, error: 'unavailable' }, 500)
    if (url.pathname === '/api/entry-routes/er-special/friends') return json({ success: true, data: { items: [], total: 0 } })
    return json({ success: true, data: [] })
  }))
})

afterEach(() => {
  fx.coupon = false
  cleanup()
  vi.unstubAllGlobals()
})

describe('友だち追加URL詳細の未取得表示とURLエンコード', () => {
  it('未取得の集計に定数を埋めず「—」と理由を出し、記号入りrefCodeをURLエンコードする', async () => {
    expect(emptyValue('unknown')).toBe('—')
    const { container } = render(React.createElement(InflowLinkDetailPage))
    await screen.findByRole('heading', { level: 1, name: '店頭チラシ' })

    for (const banned of ['今月 240回', '1人あたり ¥1,493', '体験前フォロー', 'マイルを 100 付ける', '18人います', 'ブロック率 9.3%']) {
      expect(container.textContent).not.toContain(banned)
    }
    expect(container.textContent).toContain('—')
    expect(container.querySelector('[data-kpi-strip]')?.textContent).toMatch(/クリック\s*—.*読み込めませんでした/)
    expect(container.textContent).toContain('/r/a%2Bb%2Fc')
    fireEvent.click(screen.getByRole('button', { name: 'QRを保存' }))
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(dialog.querySelector('a[href*="/api/qr"]')).toBeTruthy())
    expect(decodeURIComponent((dialog.querySelector('a[href*="/api/qr"]') as HTMLAnchorElement).href)).toContain('/r/a%2Bb%2Fc')
    expect(fx.calls.some((u) => u.includes('/api/analytics/ref/a%2Bb%2Fc'))).toBe(true)
  })

  it('クーポン付きの経路でも、読めない数を0と出さない', async () => {
    fx.coupon = true
    const { container } = render(React.createElement(InflowLinkDetailPage))
    await screen.findByText('読み取り')
    await waitFor(() => expect(container.querySelector('[data-kpi-strip]')?.textContent).toMatch(/読み取り\s*—.*読み込めませんでした/))
    expect(container.querySelector('[data-kpi-strip]')?.textContent).not.toMatch(/(^|[^0-9])0\s*(回|人)/)
  })
})
