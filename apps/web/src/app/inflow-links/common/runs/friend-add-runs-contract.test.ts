// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FriendAddEventRoutingStatus } from '@line-crm/shared'
import { routingAction, routingLabel } from '@/v8/friend-add-runs/status'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const fx = vi.hoisted(() => ({
  calls: [] as string[],
  router: { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() },
  params: new URLSearchParams(),
  account: { selectedAccountId: 'account-a', selectedAccount: null, loading: false, accounts: [{ id: 'account-a', name: '本店' }] },
}))

vi.mock('@/components/layout/header', () => ({
  default: () => React.createElement('div', { 'data-testid': 'legacy-header' }),
}))
vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => fx.router,
  usePathname: () => '/inflow-links/common/runs',
  useSearchParams: () => fx.params,
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => fx.account }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))

import FriendAddRunsPage from './page'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.calls = []
  const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = String(input)
    fx.calls.push(url)
    if (url.includes('/api/staff/me')) {
      return json({ success: true, data: { role: 'owner' } })
    }
    if (url.includes('/api/friend-add-runs')) {
      return json({
        success: true,
        data: {
          items: [{
            id: 'run-unknown',
            receivedAt: '2026-12-01T10:00:00.000Z',
            processedAt: '2026-12-01T10:00:01.000Z',
            friend: { id: 'f1', displayName: '確認太郎', redacted: false },
            friendKind: 'first_time',
            attribution: { status: 'captured', routeId: 'route-1', routeName: '店頭QR', reason: null },
            rule: { id: 'r1', name: '初回案内', versionId: 'v1', versionNumber: 1 },
            scenario: null,
            actions: { total: 1, failed: 1 },
            deliveryCount: 0,
            status: 'partial_failed',
            errorCode: 'delivery_unknown',
          }],
          total: 1,
          nextCursor: null,
          summary: { recentFriends: 1, recentEvents: 1, cumulativeDeliveries: 0, scenarioStarts: 0, averageSendTimeMs: 500, failed: 0, totalRuns: 1, lastDeliveryAt: null },
        },
      })
    }
    return json({ success: true, data: [] })
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('友だち追加URLの決まり・実行結果の判定と画面描画', () => {
  it('5つの処理状態を利用者の言葉で表示する', () => {
    const states: FriendAddEventRoutingStatus[] = ['pending', 'completed', 'failed', 'suppressed', 'partial_failed']
    const labels = states.map((status) => routingLabel(status, null).label)
    expect(new Set(labels).size).toBe(5)
    states.forEach((status, index) => {
      expect(labels[index].length).toBeGreaterThan(0)
      expect(labels[index]).not.toBe(status)
    })
    expect(routingLabel('failed', null).tone).toBe('danger')
  })

  it('送達不明は「再送待ち」と別に見せる（自動では送り直さない）', () => {
    expect(routingLabel('partial_failed', 'delivery_unknown')).toMatchObject({ label: '送達不明', tone: 'danger' })
    expect(routingLabel('partial_failed', 'delivery_unknown')).not.toEqual(routingLabel('partial_failed', null))
    expect(routingAction('partial_failed', 'delivery_unknown')).toContain('自動では送り直しません')
  })

  it('将来の状態が来ても描画を落とさない', () => {
    const future = 'future_state' as FriendAddEventRoutingStatus
    expect(routingLabel(future, null)).toMatchObject({ tone: 'neutral' })
    expect(routingLabel(future, null).label.length).toBeGreaterThan(0)
    expect(routingAction(future, null).length).toBeGreaterThan(0)
    expect(routingAction(future, 'delivery_unknown')).toContain('自動では送り直しません')
  })

  it('実描画では旧Headerを出さず、送達不明を専用ラベルで表示し、固定ID rule-referral を参照しない', async () => {
    const { container } = render(React.createElement(FriendAddRunsPage))
    await screen.findByText('確認太郎')
    expect(screen.queryByTestId('legacy-header')).toBeNull()
    expect(container.textContent).toContain('送達不明')
    expect(fx.calls.some((u) => u.includes('rule-referral'))).toBe(false)
  })
})
