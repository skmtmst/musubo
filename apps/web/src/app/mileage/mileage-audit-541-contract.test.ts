// @vitest-environment happy-dom
import React from 'react'
import { Blob as NodeBlob } from 'node:buffer'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  query: '',
  friendsV6: vi.fn(),
  earningRulesV6: vi.fn(),
  history: vi.fn(),
  approvals: vi.fn(),
  scoreFriends: vi.fn(),
  scoreRules: vi.fn(),
  createRule: vi.fn(),
  saveEarningRuleDraft: vi.fn(),
  deleteRule: vi.fn(),
  updateRule: vi.fn(),
  reward: vi.fn(),
  rewards: vi.fn(),
  saveRewardDraft: vi.fn(),
  tagsList: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(state.query),
  usePathname: () => '/mileage',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
const emptyAccounts: never[] = []
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: emptyAccounts, loading: false }),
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
      featureSettings: { visibility: async () => ({ success: true, data: { features: {} } }) },
      commonActions: { ...actual.api.commonActions, resources: async () => ({ success: true, data: [] }) },
      tags: { ...actual.api.tags, list: state.tagsList },
      actionScores: { ...actual.api.actionScores, friends: state.scoreFriends, rules: state.scoreRules },
      mileage: {
        ...actual.api.mileage,
        friendsV6: state.friendsV6,
        earningRulesV6: state.earningRulesV6,
        history: state.history,
        adjustmentApprovals: state.approvals,
        createRule: state.createRule,
        saveEarningRuleDraft: state.saveEarningRuleDraft,
        deleteRule: state.deleteRule,
        updateRule: state.updateRule,
        reward: state.reward,
        rewards: state.rewards,
        saveRewardDraft: state.saveRewardDraft,
      },
    },
  }
})

import { MileageShell } from '@/v8/mileage/frame'
import V8BalancesTab from '@/v8/mileage/balances'
import V8EarningRulesTab from '@/v8/mileage/earning-rules'
import V8HistoryTab from '@/v8/mileage/history'
import V8ScoreTab from '@/v8/mileage/score'
import EarningRuleCreateV8 from '@/v8/mileage/earning-rule-new/create'
import RewardEditV8 from '@/v8/mileage/reward-edit'
import { localDateTime, utcDateTime } from '@/lib/presentation'

function makeRule(id: string, name: string) {
  return {
    id,
    published: { name, eventType: 'booking_created', source: null, amount: 10, initialStatus: 'available', validFrom: null, validUntil: null, status: 'published', updatedAt: '2026-09-01T00:00:00Z' },
    draft: { name, eventType: 'booking_created', source: null, amount: 10, initialStatus: 'available', validFrom: null, validUntil: null, expiresAfterDays: 365, cancellationEventTypes: [], targetConditions: null, sortOrder: 0 },
    draftVersion: 1, draftUpdatedAt: '2026-09-01T00:00:00Z', publishedVersion: 1,
    metrics30d: { eligible: 1, granted: 1, grantedMiles: 10, excluded: 0 },
  }
}

beforeEach(() => {
  state.query = ''
  state.tagsList.mockResolvedValue({ success: true, data: [] })
  state.approvals.mockResolvedValue({ success: true, data: [] })
  state.history.mockResolvedValue({
    success: true,
    data: {
      items: [{ id: 'h-1', primaryFriendId: 'f-1', displayName: '=SUM(A1)', lineAccountName: '本店', occurredAt: '2026-10-01T00:00:00Z', amount: 10, reason: '付与', entryType: 'grant', status: 'available', mode: 'automatic', executedByStaffName: null, balanceAfter: 10, source: 'purchase', sourceReferenceId: null, hasSourceEvent: false }],
      summary: { byType: [], manualCount: 0, pendingCount: 0 },
      pagination: { total: 1, limit: 20, offset: 0 },
    },
  })
  state.friendsV6.mockResolvedValue({
    success: true,
    data: {
      balanceSource: 'musubo',
      items: [{
        friendId: 'f-1', displayName: '=CMD()', pictureUrl: null, rank: 'gold',
        rankReason: '', rankThreshold: null, nextRank: null, nextRankThreshold: null, milesToNextRank: null,
        monthChange: 10, available: 100, pending: 0, expiringMiles30d: 0, nextExpiringAt: null,
        lifetimeEarned: 100, spent: 0, lastChangedAt: '2026-10-01T00:00:00Z', walletScope: 'friend',
        lineAccount: { id: 'acc-1', name: '本店' },
      }],
      summary: { totalMembers: 1, withBalanceCount: 1, available: 100, pending: 0, monthChange: 10, rankCounts: [], expiringMiles30d: 0, nextExpiringAt: null },
      pagination: { total: 1, limit: 20, offset: 0 },
      measuredAt: '2026-10-01T00:00:00Z',
    },
  })
  state.scoreFriends.mockResolvedValue({
    success: true,
    data: {
      summary: { scoredFriends: 1, high: 1, normal: 0, low: 0, decreased30d: 0, highMin: 80, normalMin: 50 },
      items: [{ friendId: 'f-1', displayName: '=FORMULA()', pictureUrl: null, currentScore: 90, band: 'high', change30d: 5, lastReason: '来店', lastChangedAt: '2026-10-01T00:00:00Z' }],
      pagination: { total: 1, limit: 20, offset: 0 },
    },
  })
  state.scoreRules.mockResolvedValue({ success: true, data: { rules: [] } })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('マイル各画面のCSV・日時往復・下書き失敗清掃・全頁読込', () => {
  it('残高・行動スコア・履歴のCSVボタンは範囲が分かり、数式セルを無害化して書き出す', async () => {
    let capturedBlob: NodeBlob | null = null
    vi.stubGlobal('Blob', NodeBlob)
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { capturedBlob = b as NodeBlob; return 'blob:csv' })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    render(React.createElement(MileageShell.Provider, {
      value: { tab: 'balances', readonly: false, narrow: false, counts: {}, setCount: () => {} },
    }, React.createElement(V8BalancesTab)))
    const balBtn = await screen.findByRole('button', { name: 'この頁の残高を CSV' })
    await waitFor(() => expect((balBtn as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(balBtn)
    expect(await capturedBlob!.text()).toContain("'=CMD()")
    cleanup()

    render(React.createElement(MileageShell.Provider, {
      value: { tab: 'score', readonly: false, narrow: false, counts: {}, setCount: () => {} },
    }, React.createElement(V8ScoreTab)))
    const scoreBtn = await screen.findByRole('button', { name: 'この頁の行動スコアをCSVで書き出す' })
    await waitFor(() => expect((scoreBtn as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(scoreBtn)
    expect(await capturedBlob!.text()).toContain("'=FORMULA()")
    cleanup()

    render(React.createElement(MileageShell.Provider, {
      value: { tab: 'history', readonly: false, narrow: false, counts: {}, setCount: () => {} },
    }, React.createElement(V8HistoryTab)))
    const histBtn = await screen.findByRole('button', { name: 'CSVで書き出す' })
    await waitFor(() => expect((histBtn as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(histBtn)
    expect(await capturedBlob!.text()).toContain("'=SUM(A1)")
  })

  it('使い道の日時は端末時刻で読み込み、保存時にUTCへ往復変換する', async () => {
    const iso = '2026-10-05T01:30:00.000Z'
    state.query = 'id=reward-1'
    state.reward.mockResolvedValue({
      success: true,
      data: {
        id: 'reward-1', lineAccountId: 'acc-1', programId: 'p-1', name: '特典A', description: null, imageUrl: null,
        rewardKind: 'coupon', status: 'draft', sortOrder: 0, currentDraftVersionId: 'v-1', currentPublishedVersionId: null,
        currentVersion: {
          id: 'v-1', versionNumber: 1, status: 'draft', revision: 1, requiredMiles: 100,
          stockLimit: null, perFriendLimit: null, startsAt: iso, endsAt: null, benefitExpiresDays: null,
          commonActionVersionId: null, targetConditions: null, failurePolicy: 'retry', customerMessage: null,
        },
      },
    })
    state.rewards.mockResolvedValue({ success: true, data: { rewards: [] } })
    state.saveRewardDraft.mockResolvedValue({ success: true, data: {} })
    render(React.createElement(RewardEditV8))
    expect(await screen.findByDisplayValue('特典A')).toBeTruthy()
    const expectedLocal = localDateTime(iso)
    expect(utcDateTime(expectedLocal)).toBe(iso)
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    await waitFor(() => expect(state.saveRewardDraft).toHaveBeenCalledWith(
      'reward-1',
      'acc-1',
      'v-1',
      1,
      expect.objectContaining({ startsAt: iso }),
    ))
  })

  it('決めごと作成の下書き保存に失敗したら作成済みルールを削除し、削除失敗時は作りかけの案内を出す', async () => {
    state.createRule.mockResolvedValue({ success: true, data: { id: 'rule-new' } })
    state.saveEarningRuleDraft.mockResolvedValue({ success: false, error: '下書き保存失敗' })
    state.deleteRule.mockResolvedValue({ success: false })
    state.updateRule.mockResolvedValue({ success: true })

    render(React.createElement(EarningRuleCreateV8))
    const nameInput = screen.getByLabelText(/ルール名|名前/)
    fireEvent.change(nameInput, { target: { value: 'テスト付与' } })
    const amountInput = document.querySelector('input[inputmode="numeric"], input[type="number"]') as HTMLInputElement
    fireEvent.change(amountInput, { target: { value: '50' } })
    fireEvent.click(screen.getByRole('button', { name: /保存して動かす/ }))

    await waitFor(() => expect(state.deleteRule).toHaveBeenCalledWith('rule-new'))
    expect(await screen.findByText(/作りかけの決めごと/)).toBeTruthy()
  })

  it('決めごと一覧は100件ずつ全頁を読み込み、打ち切り注意書きを出さない', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => makeRule(`r-${i}`, `ルール${i}`))
    const page2 = [makeRule('r-100', 'ルール100')]
    state.earningRulesV6.mockImplementation(async (q: { offset?: number }) => ({
      success: true,
      data: {
        items: q.offset === 100 ? page2 : page1,
        pagination: { total: 101, limit: 100, offset: q.offset ?? 0 },
        unassignedLegacyCount: 0,
        measuredAt: '2026-10-01T00:00:00Z',
      },
    }))

    render(React.createElement(MileageShell.Provider, {
      value: { tab: 'earning-rules', readonly: false, narrow: false, counts: {}, setCount: () => {} },
    }, React.createElement(V8EarningRulesTab)))
    expect(await screen.findByText('ルール0')).toBeTruthy()
    await waitFor(() => expect(state.earningRulesV6).toHaveBeenCalledWith(expect.objectContaining({ offset: 100 })))
    expect(state.earningRulesV6).toHaveBeenCalledWith(expect.objectContaining({ offset: 0 }))
    expect(document.body.textContent).not.toContain('100件までしか読み込んでいないため')
  })
})
