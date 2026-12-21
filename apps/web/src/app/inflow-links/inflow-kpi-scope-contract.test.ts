// @vitest-environment happy-dom
/*
 * 流入経路の状態判定（停止中・未登録の外部REF）と、作成画面で公開オフにしたときの注意文を実動作で確かめる。
 * KPI帯がフォルダ選択や検索で変わらないことは inflow-kpi-scope-render.test.tsx が実描画で確かめる。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EntryRoute } from '@line-crm/shared'
import { buildRows, routeStatus } from '@/v8/inflow-links/rows'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  usePathname: () => '/inflow-links/new',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, accounts: [], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/pools-availability', () => ({ isPoolsFeatureAvailable: async () => false }))

import InflowCreateV8 from '@/v8/inflow-links/new/create'

const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })

const baseRoute = (over: Partial<EntryRoute>): EntryRoute => ({
  id: 'er-1',
  refCode: 'r1',
  genre: 'SNS',
  name: '経路',
  tagId: null,
  scenarioId: null,
  redirectUrl: null,
  poolId: null,
  introTemplateId: null,
  runAccountFriendAddScenarios: true,
  isActive: true,
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-01T00:00:00Z',
  ...over,
})

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/scenarios') return json({ success: true, data: { items: [], total: 0, limit: 200, sort: [] } })
    return json({ success: true, data: [] })
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('友だち追加URLの状態判定と作成時の公開オフ案内', () => {
  it('停止中は stopped、未登録の外部REFは unregistered として計測済と分ける', () => {
    const [stoppedRow] = buildRows([baseRoute({ isActive: false })], [], {
      routes: [{ refCode: 'r1', name: '経路', friendCount: 5, clickCount: 10, latestAt: null }],
      totalFriends: 5,
      friendsWithRef: 5,
      friendsWithoutRef: 0,
    })
    expect(routeStatus(stoppedRow)).toBe('stopped')

    const rows = buildRows([], [], {
      routes: [{ refCode: 'ext-orphan', name: null, friendCount: 3, clickCount: 4, latestAt: null }],
      totalFriends: 3,
      friendsWithRef: 3,
      friendsWithoutRef: 0,
    })
    const orphan = rows.find((r) => r.refCode === 'ext-orphan')!
    expect(orphan.source).toBe('orphan')
    expect(routeStatus(orphan)).toBe('unregistered')
  })

  it('作成画面で公開をオフにすると、停止中になる注意文へ切り替わる', async () => {
    render(React.createElement(InflowCreateV8))
    const toggle = await screen.findByRole('switch', { name: '発行したらすぐ使えるようにする' })
    expect(document.body.textContent).toContain('発行すると、すぐにこのURLが使えます。')
    fireEvent.click(toggle)
    expect(document.body.textContent).toContain('公開オフのまま発行すると、URLを開いても友だち追加できません。')
    expect(document.body.textContent).not.toContain('発行すると、すぐにこのURLが使えます。')
  })
})
