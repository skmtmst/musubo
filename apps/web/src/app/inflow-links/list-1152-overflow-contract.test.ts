// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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
    const url = new URL(String(input), 'http://worker.test')
    if (url.pathname === '/api/entry-routes') {
      return json({
        success: true,
        data: [{ id: 'er-1', refCode: 'summer-ig', genre: 'SNS', name: '夏の投稿', poolId: null, isActive: true }],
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

describe('inflow-links 一覧の1152幅', () => {
  it('表は共通の列の並びで幅の中に収める', () => {
    // happy-dom ではCSSモジュールの min-width を計測できないためCSSのみ静的確認を残す。
    const css = readFileSync(resolve(__dirname, '../../v8/inflow-links/list.module.css'), 'utf8')
    expect(css).toContain('min-width: 0')
  })

  it('横スクロールラッパを使わず7つの主要列を描画し、行メニューにURLをコピーを持つ', async () => {
    const { container } = render(React.createElement(InflowLinksPage))
    await screen.findByText('夏の投稿')

    expect(container.querySelector('[data-scroll-x]')).toBeNull()
    expect(container.querySelector('[data-table-layout="columns"]')).not.toBeNull()
    for (const head of ['友だち追加URL名', '追加先', '友だちになったら', '友だち追加', 'クリック', '最新追加', '状態']) {
      expect(container.textContent).toContain(head)
    }

    const row = screen.getByText('夏の投稿').closest('tr') as HTMLElement
    const menuTrigger = row.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement
    fireEvent.click(menuTrigger)
    expect(await screen.findByRole('menuitem', { name: '夏の投稿のURLをコピー' })).toBeTruthy()
  })
})

describe('inflow-links 広告費の表の1152幅（板 y1ztx の横展開）', () => {
  it('費用の表も幅の中に収める', () => {
    const css = readFileSync(resolve(__dirname, '../../v8/inflow-links/ads.module.css'), 'utf8')
    expect(css).toContain('min-width: 0')
    expect(css).toContain('text-overflow: ellipsis')
  })
})
