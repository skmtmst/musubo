// @vitest-environment happy-dom
/*
 * 運営ダッシュボードのお問い合わせカードの行き先リンクに矢印が付くことを描画で確かめる。
 */
import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const opsMocks = vi.hoisted(() => ({
  dashboard: vi.fn(),
  lineUnregistered: vi.fn(),
  billingSync: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/v8/ops/use-ops-read-only', () => ({
  OPS_READONLY_LOCK_REASON: '閲覧のみ',
  useOpsReadOnlyState: () => 'writer',
}))
vi.mock('@/v8/ops/dashboard/first-run', () => ({ default: () => null }))
vi.mock('@/v8/ops/shell', () => ({ OpsHead: ({ title }: { title: string }) => React.createElement('h1', null, title) }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      ops: {
        ...actual.api.ops,
        dashboard: opsMocks.dashboard,
        lineUnregistered: opsMocks.lineUnregistered,
        billingSync: opsMocks.billingSync,
      },
    },
  }
})

import OpsDashboardV8 from '@/v8/ops/dashboard'

beforeEach(() => {
  opsMocks.dashboard.mockReset().mockResolvedValue({
    success: true,
    data: {
      generatedAt: '2026-10-01T00:00:00Z',
      pricing: 'stripe_actual',
      lastSyncedAt: '2026-10-01T00:00:00Z',
      kpis: {
        contractMonthlyTotal: 50000,
        active: 3,
        byPlan: [],
        filledByListPriceCount: 0,
        revenueThisMonth: 50000,
        revenueDelta: 0,
        refundsThisMonth: 0,
        trialing: 1,
        newInPeriod: 1,
        newTrialsInPeriod: 1,
        churnInPeriod: 0,
        churnRate: 0,
      },
      alerts: { pastDue: 0, trialEndingSoon: 0, lineTokenExpiring: 0, unansweredTickets: 2 },
      revenueByMonth: [],
      usage: [],
      tickets: { newCount: 2, inProgressCount: 1, closedInPeriod: 5, avgFirstReplyMinutes: 30 },
      planShare: { rows: [] },
      lineRegistration: { registered: 2, total: 2, unregisteredCount: 0 },
    },
  })
  opsMocks.lineUnregistered.mockReset().mockResolvedValue({ success: true, data: { people: [] } })
})

afterEach(cleanup)

describe('運営ダッシュボードの行き先リンク', () => {
  it('お問い合わせの「すべて見る」に矢印を付ける', async () => {
    render(React.createElement(OpsDashboardV8))
    const card = await screen.findByLabelText('お問い合わせ（チケット）')
    const link = await within(card).findByRole('link', { name: 'すべて見る →' })
    expect(link.getAttribute('href')).toBe('/ops/support')
    expect(within(card).queryByRole('link', { name: 'すべて見る' })).toBeNull()
  })
})
