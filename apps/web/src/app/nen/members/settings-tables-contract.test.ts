// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NenRankSettingsData } from '@/lib/nen-ranks-api'

const fetchApi = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return { ...actual, fetchApi }
})
vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => React.createElement('a', { href, ...rest }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/nen/members',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
}))

import MembersV8 from '@/v8/nen-members/members'

const HERE = dirname(fileURLToPath(import.meta.url))
// コンテナクエリ・共通グリッド列幅・省略表示のCSS規則はDOM単体描画では実寸計測できないためCSS文字確認を残す。
const CSS = readFileSync(join(HERE, '../../../v8/nen-members/members.module.css'), 'utf8')

const SETTINGS: NenRankSettingsData = {
  ranks: [
    { id: 'r-pt', key: 'platinum', name: 'プラチナ', annualThresholdYen: 200000, mileRatePercent: 3, tagId: 't-pt', tagName: '会員ランク：プラチナ', memberCount: 1 },
  ],
  rules: {
    yearStartMonth: 1, applyOnReach: 'immediate', keepUntil: 'next_year_end', countOrders: 'paid',
    version: 3, syncStatus: 'synced', syncError: null, syncedAt: '2026-09-30T10:12:00+09:00', updatedAt: '2026-09-30T10:12:00+09:00',
  },
  milestones: [
    { id: 'm1', thresholdYen: 50000, title: 'なかよし', benefitKind: null, benefitNote: '送料無料クーポン 1 枚', notifyOnReach: true, reachedCount: 5 },
  ],
  kpis: { members: 1, annualTotalYen: 10000, lifetimeTotalYen: 50000, balanceTotal: 100, usedThisMonth: 0, byRank: { platinum: 1 }, linkedMembers: 1, petMembers: 1, monthPurchaseYen: 10000, monthBuyers: 1 },
}

beforeEach(() => {
  fetchApi.mockImplementation(async (path: string) => {
    if (path.includes('/ranks/settings')) return { success: true, data: SETTINGS }
    if (path.includes('/tags')) return { success: true, data: [] }
    return {
      success: true,
      data: {
        items: [{ id: 'mem-1', friendId: 'f-1', customerId: '100', name: '会員太郎', pictureUrl: null, rankKey: 'platinum', rankName: 'プラチナ', annualSpendYen: 200000, lifetimeSpendYen: 500000, mileageBalance: 100, petCount: 1, lastOrderAt: '2026-09-20T00:00:00Z' }],
        total: 1, page: 1, pageSize: 20, kpis: SETTINGS.kpis,
      },
    }
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('V8 会員設定の狭幅と列幅', () => {
  it('会員一覧・ランク設定・ライフタイム設定を描画し、見出しと行の列構造と全文titleを保つ', async () => {
    const base = { accountId: 'account-a', status: 'ready' as const, settings: SETTINGS, onRetry: vi.fn(), onSaved: vi.fn(), onChangeTab: vi.fn() }
    const membersView = render(React.createElement(MembersV8, { ...base, tab: 'members' }))
    expect(await screen.findByText('会員太郎')).toBeTruthy()
    const headRow = membersView.container.querySelector('[role="row"]')
    expect(headRow?.querySelectorAll('[role="columnheader"]').length).toBeGreaterThan(0)
    cleanup()

    const lifeView = render(React.createElement(MembersV8, { ...base, tab: 'lifetime' }))
    expect(await screen.findByText('なかよし')).toBeTruthy()
    expect(lifeView.container.querySelector('[title="送料無料クーポン 1 枚"]')).not.toBeNull()
    cleanup()

    const rankView = render(React.createElement(MembersV8, { ...base, tab: 'ranks' }))
    expect(await screen.findByDisplayValue('プラチナ')).toBeTruthy()
    expect(rankView.container.querySelectorAll('input').length).toBeGreaterThanOrEqual(2)
  })

  it('狭幅の折り畳み・省略表示・見出しと行の共通列幅CSS規則を持つ', () => {
    expect(CSS).toMatch(/@container \(max-width: 900px\)[\s\S]*?\.rankSplit/)
    expect(CSS).toMatch(/\.rankColName\s*\{[^}]*min-width: 0/)
    expect(CSS).toMatch(/\.lifeColBenefit\s*\{[^}]*text-overflow: ellipsis/)
    expect(CSS).toMatch(/\.lifeColTitle\s*\{[^}]*min-width: 0/)
    expect(CSS).toMatch(/\.rankHeadRow,\s*\.rankRow\s*\{/)
    expect(CSS).toMatch(/\.lifeHeadRow,\s*\.lifeRow,/)
  })
})
