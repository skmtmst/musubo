// @vitest-environment happy-dom
/*
 * 友だち追加URL詳細の購入・返金カードが注文明細の集計と一致すること、
 * 未取得・取得失敗時に0件と誤認させず「—」と取得不能案内を出すことを実描画で確かめる。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/inflow-links/detail',
  useSearchParams: () => new URLSearchParams('id=er-1'),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: null, accounts: [], loading: false }),
}))
vi.mock('@/lib/staff-role', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'admin',
}))
vi.mock('@/lib/pools-availability', () => ({ isPoolsFeatureAvailable: async () => false }))

import InflowLinkDetailPage from './detail/page'

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

const route = {
  id: 'er-1',
  refCode: 'summer-ig',
  genre: 'SNS',
  name: '夏のInstagram投稿',
  poolId: null,
  tagId: null,
  scenarioId: null,
  introTemplateId: null,
  redirectUrl: null,
  isActive: true,
  lineAccountId: 'account-a',
  createdAt: '2026-09-12T10:00:00+09:00',
}

let ordersMode: 'ok' | 'fail' = 'ok'

beforeEach(() => {
  ordersMode = 'ok'
  document.documentElement.dataset.theme = 'v8'
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (url.pathname === '/api/entry-routes') return json({ success: true, data: [route] })
    if (url.pathname === '/api/entry-routes/er-1') return json({ success: true, data: route })
    if (url.pathname === '/api/entry-routes/er-1/funnel') {
      return json({ success: true, data: { click_count: 100, friend_add_count: 20, form_submission_count: 5, cv_count: 4 } })
    }
    if (url.pathname === '/api/analytics/ref/summer-ig') return json({ success: true, data: { friends: [] } })
    if (url.pathname === '/api/analytics/ref/summer-ig/orders') {
      if (ordersMode === 'fail') return json({ success: false, error: 'orders down' }, 500)
      return json({
        success: true,
        data: {
          refCode: 'summer-ig',
          total: 7,
          summary: { refunded: 2, cancelled: 1, totalAmount: 32000, refundedAmount: 5000 },
          items: [{
            id: 'ord-1',
            orderNumber: 'ORD-777',
            status: 'refunded',
            providerStatus: 'refunded',
            currency: 'JPY',
            totalAmount: 10000,
            refundedAmount: 5000,
            orderedAt: '2026-09-15T10:00:00Z',
            detailUrl: null,
            friend: { id: 'f-1', displayName: '購入 花子' },
          }],
        },
      })
    }
    if (url.pathname === '/api/staff/me') return json({ success: true, data: { role: 'admin' } })
    if (url.pathname === '/api/scenarios') return json({ success: true, data: { items: [], total: 0, limit: 200, sort: [] } })
    return json({ success: true, data: [] })
  }))
})

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
  vi.unstubAllGlobals()
})

describe('経路別の購入・返金集計と未取得表示', () => {
  it('帯の購入・返金とタブの件数、明細の件数が同じ集計から出る', async () => {
    render(React.createElement(InflowLinkDetailPage))
    const tab = await screen.findByRole('tab', { name: /注文\s*7/ })
    const band = document.querySelector('[data-kpi-strip]')!
    expect(band.textContent).toMatch(/購入\s*7\s*件/)
    expect(band.textContent).toContain('¥32,000・返金 2件')
    fireEvent.click(tab)
    await waitFor(() => expect(document.body.textContent).toContain('ORD-777'))
    expect(document.body.textContent).toContain('全7 件')
    expect(document.body.textContent).toContain('返金済み')
  })

  it('注文集計を取得できないときは0件と見せず取得不能を示す', async () => {
    ordersMode = 'fail'
    render(React.createElement(InflowLinkDetailPage))
    await screen.findByRole('heading', { level: 1, name: '夏のInstagram投稿' })
    const band = document.querySelector('[data-kpi-strip]')!
    await waitFor(() => expect(band.textContent).toMatch(/購入\s*—.*読み込めませんでした/))
    const tab = screen.getByRole('tab', { name: '注文' })
    fireEvent.click(tab)
    await waitFor(() => expect(document.body.textContent).toContain('注文を読み込めませんでした'))
    expect(document.body.textContent).not.toContain('全0 件')
  })
})
