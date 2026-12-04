// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  tab: 'balances',
  push: vi.fn(),
  friendsV6: vi.fn(),
  earningRulesV6: vi.fn(),
  history: vi.fn(),
  approvals: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: state.push, replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(`tab=${state.tab}`),
  usePathname: () => '/mileage',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      mileage: {
        ...actual.api.mileage,
        friendsV6: state.friendsV6,
        earningRulesV6: state.earningRulesV6,
        history: state.history,
        adjustmentApprovals: state.approvals,
      },
    },
  }
})

import MileagePage from './page'

beforeEach(() => {
  state.tab = 'balances'
  state.approvals.mockResolvedValue({ success: true, data: [] })
  state.history.mockResolvedValue({ success: true, data: { items: [], summary: { byType: [], manualCount: 0 }, pagination: { total: 0, limit: 1, offset: 0 } } })
  state.friendsV6.mockResolvedValue({
    success: true,
    data: {
      balanceSource: 'musubo',
      items: [{
        friendId: 'friend-1', displayName: '山田花子', pictureUrl: null, rank: 'gold',
        rankReason: '', rankThreshold: null, nextRank: null, nextRankThreshold: null, milesToNextRank: null,
        monthChange: 428, available: 2340, pending: 0, expiringMiles30d: 120, nextExpiringAt: null,
        lifetimeEarned: 3000, spent: 660, lastChangedAt: '2026-09-30T00:00:00Z', walletScope: 'friend',
        lineAccount: { id: 'acc-1', name: '本店' },
      }],
      summary: { totalMembers: 1, withBalanceCount: 1, available: 2340, pending: 0, monthChange: 428, rankCounts: [], expiringMiles30d: 120, nextExpiringAt: null },
      pagination: { total: 1, limit: 20, offset: 0 },
      measuredAt: '2026-10-02T00:00:00Z',
    },
  })
  state.earningRulesV6.mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 'rule-1',
        published: { name: '来店付与', eventType: 'booking_created', source: null, amount: 100, initialStatus: 'available', validFrom: null, validUntil: null, status: 'published', updatedAt: '2026-09-01T00:00:00Z' },
        draft: { name: '来店付与', eventType: 'booking_created', source: null, amount: 100, initialStatus: 'available', validFrom: null, validUntil: null, expiresAfterDays: 365, cancellationEventTypes: [], targetConditions: null, sortOrder: 0 },
        draftVersion: 1, draftUpdatedAt: '2026-09-01T00:00:00Z', publishedVersion: 1,
        metrics30d: { eligible: 10, granted: 8, grantedMiles: 800, excluded: 2 },
      }],
      pagination: { total: 1, limit: 100, offset: 0 },
      unassignedLegacyCount: 0,
      measuredAt: '2026-10-02T00:00:00Z',
    },
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('V8マイルのタブと表の重なり防止', () => {
  it('タブは共通部品で描画され、残高一覧は同じ人の数字と明細リンクを結び付ける', async () => {
    render(React.createElement(MileagePage))
    const nameCell = await screen.findByText('山田花子')
    expect(screen.getByRole('tablist', { name: 'マイルのタブ' })).toBeTruthy()
    expect(document.querySelector('[data-tabs-row]')).toBeNull()
    const row = nameCell.closest('tr')!
    expect(row.textContent).toContain('428')
    expect(row.textContent).toContain('120')
    fireEvent.click(row)
    expect(state.push).toHaveBeenCalledWith(expect.stringContaining('/mileage/friends/detail?id=friend-1'))
  })

  it('決めごとの表は共通の列レイアウトを使い、横幅固定を置かない', async () => {
    state.tab = 'earning-rules'
    render(React.createElement(MileagePage))
    expect(await screen.findByText('来店付与')).toBeTruthy()
    expect(document.querySelector('table')).not.toBeNull()
    expect(document.querySelector('[data-table-layout="columns"]')).not.toBeNull()

    // CSSのmin-width指定はhappy-domで計算できないためスタイルシートを直接検査する。
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../v8/mileage/mileage.module.css'), 'utf8')
    expect(css).toMatch(/\.tableWrap \{[^}]*min-width: 0/s)
    expect(css).not.toContain('min-width: 920px')
  })
})
