// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversionApprovalItem } from '@/lib/api'
import {
  confirmedDetail,
  confirmedThisMonth,
  confirmedTotals,
  confirmedUnit,
  confirmedValue,
  jstMonthKey,
} from './offer-kpi'

const fx = vi.hoisted(() => ({
  offersList: vi.fn(),
  approvalsList: vi.fn(),
  accountsList: vi.fn(),
  tagsList: vi.fn(),
  scenariosList: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/affiliates',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/v8/affiliates/frame', async (original) => ({
  ...await original<typeof import('@/v8/affiliates/frame')>(),
  useAffiliateShell: () => ({ readonly: false, narrow: false, accountId: 'acc-1', setCount: vi.fn() }),
  AffiliateFrame: ({ children, stats, toolbar }: { children: React.ReactNode; stats?: React.ReactNode; toolbar?: React.ReactNode }) =>
    React.createElement('div', null, stats, toolbar, children),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      affiliateOffers: { ...actual.api.affiliateOffers, list: fx.offersList },
      conversionApprovals: { ...actual.api.conversionApprovals, list: fx.approvalsList },
      lineAccounts: { ...actual.api.lineAccounts, list: fx.accountsList },
      tags: { ...actual.api.tags, list: fx.tagsList },
      scenarios: { ...actual.api.scenarios, list: fx.scenariosList },
    },
  }
})

import OffersTab from '@/v8/affiliates/offers'

function item(over: Partial<ConversionApprovalItem> = {}): ConversionApprovalItem {
  return {
    id: 'a1',
    conversionId: 'c1',
    affiliateId: 'af1',
    affiliateName: '紹介者A',
    offerId: 'of1',
    offerName: '初回購入',
    friendId: 'f1',
    friendName: '客A',
    approvalStatus: 'approved',
    value: 1000,
    offerRewardMiles: 0,
    createdAt: '2026-09-14T00:00:00.000Z',
    ...over,
  } as ConversionApprovalItem
}

beforeEach(() => {
  fx.offersList.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.approvalsList.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.accountsList.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.tagsList.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.scenariosList.mockReset().mockResolvedValue({ success: true, data: [] })
})

afterEach(cleanup)

describe('案件タブの上部カード（確定した件数・報酬）', () => {
  it('日本時間の月で区切る。月初0時の日本時間は前月に落とさない', () => {
    expect(jstMonthKey('2026-08-31T15:00:00.000Z')).toBe('2026-09')
    expect(jstMonthKey('2026-08-31T14:59:59.000Z')).toBe('2026-08')
    expect(jstMonthKey('2026-09-30T14:59:59.000Z')).toBe('2026-09')
    expect(jstMonthKey('2026-09-30T15:00:00.000Z')).toBe('2026-10')
    expect(jstMonthKey('not-a-date')).toBe('')
  })

  it('承認された成果だけを今月で絞る。申請中・却下・先月は混ぜない', () => {
    const now = '2026-09-20T00:00:00.000Z'
    const rows = [
      item({ id: 'ok', approvalStatus: 'approved', value: 1000, offerRewardMiles: 50, createdAt: '2026-09-01T00:00:00.000Z' }),
      item({ id: 'jst-boundary', approvalStatus: 'approved', value: 500, offerRewardMiles: 20, createdAt: '2026-08-31T15:00:00.000Z' }),
      item({ id: 'prev-month', approvalStatus: 'approved', value: 9999, createdAt: '2026-08-31T14:59:59.000Z' }),
      item({ id: 'pending', approvalStatus: 'pending', value: 9999, createdAt: '2026-09-10T00:00:00.000Z' }),
      item({ id: 'rejected', approvalStatus: 'rejected', value: 9999, createdAt: '2026-09-10T00:00:00.000Z' }),
    ]
    const matched = confirmedThisMonth(rows, now)
    expect(matched.map((r) => r.id)).toEqual(['ok', 'jst-boundary'])
    expect(confirmedTotals(matched)).toEqual({ count: 2, yen: 1500, miles: 70 })
  })

  it('報酬やマイルがnullなら0として足す', () => {
    const now = '2026-09-20T00:00:00.000Z'
    const rows = [
      item({ id: 'null-amounts', approvalStatus: 'approved', createdAt: '2026-09-02T00:00:00.000Z', value: null, offerRewardMiles: null }),
    ]
    const matched = confirmedThisMonth(rows, now)
    expect(matched).toHaveLength(1)
    expect(confirmedTotals(matched)).toEqual({ count: 1, yen: 0, miles: 0 })
  })

  it('読み込めていれば数を出す。0も数として出す', () => {
    expect(confirmedValue('ready', 0)).toBe(0)
    expect(confirmedUnit('ready', '件')).toBe('件')
    expect(confirmedDetail('ready', '確定した件数（承認待ちは含みません）'))
      .toBe('確定した件数（承認待ちは含みません）')
  })

  it('読み込み中は数を出さず、読み込んでいると言う', () => {
    expect(confirmedValue('loading', 0)).toBeNull()
    expect(confirmedDetail('loading', '確定した件数（承認待ちは含みません）')).toBe('読み込んでいます')
  })

  it('取得に失敗したら0件と言わず、読み込めなかったと言う', () => {
    expect(confirmedValue('error', 0)).toBeNull()
    expect(confirmedDetail('error', '確定した件数（承認待ちは含みません）')).toBe('読み込めませんでした')
  })

  it('数が出ないときは単位を付けない', () => {
    expect(confirmedUnit('loading', '件')).toBe('')
    expect(confirmedUnit('error', '円')).toBe('')
  })

  it('案件一覧のKPI帯は承認取得失敗時に平均報酬を0円にせず、見出しに「1件あたりの平均報酬」を使わない', async () => {
    fx.approvalsList.mockRejectedValue(new Error('approvals unavailable'))
    const { container } = render(React.createElement(OffersTab))

    await waitFor(() => {
      expect(container.textContent).toContain('読み込めませんでした')
    })
    expect(container.textContent).not.toContain('1件あたりの平均報酬')
    expect(container.textContent).not.toContain('0円')
  })
})
