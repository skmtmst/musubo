// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const fx = vi.hoisted(() => ({
  isActive: true,
  deleteFails: false,
  router: { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() },
  params: new URLSearchParams('id=er-summer-ig'),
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
  forgetStaffIdentity()
  verifiedStaffRole('owner')
  fx.isActive = true
  fx.deleteFails = false
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw.startsWith('http') ? raw : `http://worker.test${raw}`)
    const route = {
      id: 'er-summer-ig', refCode: 'summer-ig', genre: 'SNS', name: '夏のInstagram投稿',
      poolId: null, tagId: 'tag-1', scenarioId: 'sc-1', introTemplateId: null, redirectUrl: null,
      isActive: fx.isActive, stoppedAt: fx.isActive ? null : '2026-11-01T00:00:00.000Z', stoppedReason: null,
      runAccountFriendAddScenarios: false, lineAccountId: 'account-a',
      createdAt: '2026-09-12T10:00:00+09:00', updatedAt: '2026-09-12T10:00:00+09:00',
    }
    if (url.pathname === '/api/staff/me') {
      return json({ success: true, data: { id: 'op-1', role: 'owner', permissionKeys: [], permissionViewKeys: ['/inflow-links'] } })
    }
    if (url.pathname === '/api/scenarios') return json({ success: true, data: { items: [{ id: 'sc-1', name: '初回シナリオ' }], total: 1 } })
    if (url.pathname === '/api/entry-routes') return json({ success: true, data: [route] })
    if (url.pathname === '/api/entry-routes/er-summer-ig' && (init?.method ?? 'GET') === 'DELETE') {
      return json({ success: false, error: 'delete_failed' }, 500)
    }
    if (url.pathname === '/api/entry-routes/er-summer-ig') return json({ success: true, data: route })
    if (url.pathname === '/api/entry-routes/er-summer-ig/funnel') {
      return json({ success: true, data: { click_count: 120, friend_add_count: 40, form_submission_count: 20, cv_count: 14 } })
    }
    if (url.pathname === '/api/analytics/ref/summer-ig') return json({ success: true, data: { friends: [] } })
    if (url.pathname.includes('features/visibility')) return json({ success: true, data: { features: {} } })
    return json({ success: true, data: [] })
  }))
})

afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  vi.unstubAllGlobals()
})

describe('友だち追加URL詳細の成果・つなぐ先・停止再開', () => {
  it('実データの成果と、選んであるシナリオを出し、停止中は再開の操作を出す', async () => {
    fx.isActive = false
    render(React.createElement(InflowLinkDetailPage))
    await screen.findByText('停止中')
    expect(document.querySelector('[data-kpi-strip]')?.textContent).toMatch(/成果\s*14\s*件.*フォーム 20件/)
    await waitFor(() => expect(document.getElementById('route-scenario')?.closest('[data-entity-picker-field]')?.textContent).toContain('初回シナリオ'))
    fireEvent.click(screen.getByRole('button', { name: 'この経路の操作' }))
    expect(await screen.findByRole('menuitem', { name: '受付を再開する' })).toBeTruthy()
  })

  it('稼働中では操作メニューから受付を止めるを開け、窓の中で操作を切り替えられる', async () => {
    render(React.createElement(InflowLinkDetailPage))
    fireEvent.click(await screen.findByRole('button', { name: 'この経路の操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '受付を止める' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('どうしますか？')
    fireEvent.click(within(dialog).getByRole('radio', { name: /別の友だち追加URLへ送る/ }))
    expect(within(dialog).getByRole('button', { name: '別のリンクへ送る' })).toBeTruthy()
  })
})
