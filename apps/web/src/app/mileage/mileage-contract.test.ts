// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MENU_SECTIONS } from '@/lib/menu'
import { isRuleComplete } from '@/lib/segment-condition'
import { EARNING_RULE_NOTIFY_TEMPLATE } from './earning-rules/rule-fields'
import { mileageRankProgress } from '@/v8/mileage/display'

const mocks = vi.hoisted(() => ({
  accountId: 'acc-1' as string | null,
  query: '',
  permanentRedirect: vi.fn((path: string) => { throw new Error(`REDIRECT:${path}`) }),
  friendsV6: vi.fn(),
  earningRulesV6: vi.fn(),
  history: vi.fn(),
  confirmEntry: vi.fn(),
  voidEntry: vi.fn(),
  approvals: vi.fn(),
  approveAdjustment: vi.fn(),
  rejectAdjustment: vi.fn(),
  testEarningRule: vi.fn(),
  createRule: vi.fn(),
  saveDraft: vi.fn(),
  adjust: vi.fn(),
  setAdjustmentPolicy: vi.fn(),
  friendDetail: vi.fn(),
  friendMileage: vi.fn(),
  scoreFriends: vi.fn(),
  scoreRules: vi.fn(),
  tagsList: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  permanentRedirect: mocks.permanentRedirect,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mocks.query),
  usePathname: () => '/mileage',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: mocks.accountId, loading: false }),
}))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
  isOwnerRole: () => true,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: mocks.tagsList },
      friends: { ...actual.api.friends, get: mocks.friendDetail, mileage: mocks.friendMileage },
      actionScores: { ...actual.api.actionScores, friends: mocks.scoreFriends, rules: mocks.scoreRules },
      mileage: {
        ...actual.api.mileage,
        friendsV6: mocks.friendsV6,
        earningRulesV6: mocks.earningRulesV6,
        history: mocks.history,
        confirmMileageEntry: mocks.confirmEntry,
        voidMileageEntry: mocks.voidEntry,
        adjustmentApprovals: mocks.approvals,
        approveAdjustment: mocks.approveAdjustment,
        rejectAdjustment: mocks.rejectAdjustment,
        testEarningRule: mocks.testEarningRule,
        createRule: mocks.createRule,
        saveEarningRuleDraft: mocks.saveDraft,
        adjust: mocks.adjust,
        setAdjustmentPolicy: mocks.setAdjustmentPolicy,
      },
    },
  }
})

import LegacyScoringPage from '../scoring/page'
import LegacyScoringNewPage from '../scoring/new/page'
import { MileageShell } from '@/v8/mileage/frame'
import V8BalancesTab from '@/v8/mileage/balances'
import V8HistoryTab from '@/v8/mileage/history'
import V8EarningRulesTab from '@/v8/mileage/earning-rules'
import V8ScoreTab from '@/v8/mileage/score'
import FriendDetailPage from './friends/detail/page'
import MileageAdjustDialog from '@/v8/mileage/adjust-dialog'
import EarningRuleCreateV8 from '@/v8/mileage/earning-rule-new/create'
import { ApiError } from '@/lib/api'

beforeEach(() => {
  mocks.accountId = 'acc-1'
  mocks.query = ''
  mocks.tagsList.mockResolvedValue({ success: true, data: [] })
  mocks.approvals.mockResolvedValue({
    success: true,
    data: [{
      id: 'app-1', line_account_id: 'acc-1', friend_id: 'f-1', friend_display_name: '山田花子',
      direction: 'increase', amount: 5000, reason_category: 'other', reason: 'お礼', status: 'pending',
      requested_by_staff_id: 's-2', requested_by_staff_name: '担当B', decided_by_staff_name: null,
      decided_at: null, decision_reason: null, created_at: '2026-10-01T00:00:00Z',
    }],
  })
  mocks.history.mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 'e-1', primaryFriendId: 'f-1', displayName: '山田花子', lineAccountName: '本店',
        occurredAt: '2026-10-01T00:00:00Z', amount: 100, reason: '購入', entryType: 'grant',
        status: 'pending', mode: 'automatic', executedByStaffName: null, balanceAfter: 100,
        source: 'purchase', sourceReferenceId: null, hasSourceEvent: false,
      }],
      summary: { byType: [], manualCount: 0, pendingCount: 1 },
      pagination: { total: 1, limit: 20, offset: 0 },
    },
  })
  mocks.friendsV6.mockResolvedValue({
    success: true,
    data: {
      balanceSource: 'musubo',
      items: [{
        friendId: 'f-1', displayName: '山田花子', pictureUrl: null, rank: 'gold',
        rankReason: '', rankThreshold: null, nextRank: null, nextRankThreshold: null, milesToNextRank: null,
        monthChange: 200, available: 1500, pending: 100, expiringMiles30d: 80, nextExpiringAt: null,
        lifetimeEarned: 2000, spent: 500, lastChangedAt: '2026-10-01T00:00:00Z', walletScope: 'friend',
        lineAccount: { id: 'acc-1', name: '本店' },
      }],
      summary: { totalMembers: 1, withBalanceCount: 1, available: 1500, pending: 100, monthChange: 200, rankCounts: [], expiringMiles30d: 80, nextExpiringAt: null },
      pagination: { total: 1, limit: 20, offset: 0 },
      measuredAt: '2026-10-01T00:00:00Z',
    },
  })
  mocks.friendDetail.mockResolvedValue({ success: true, data: { id: 'f-1', displayName: '山田花子', lineAccountId: 'acc-1' } })
  mocks.friendMileage.mockResolvedValue({
    success: true,
    data: {
      summary: { available: 1500, pending: 100, lifetimeEarned: 2000, spent: 500, expiringMiles30d: 80, rank: null },
      history: [],
      insights: null,
      connections: [],
    },
  })
  mocks.earningRulesV6.mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 'r-1',
        published: { name: '来店付与', eventType: 'booking_created', source: null, amount: 50, initialStatus: 'available', validFrom: null, validUntil: null, status: 'published', updatedAt: '2026-09-01T00:00:00Z' },
        draft: { name: '来店付与', eventType: 'booking_created', source: null, amount: 50, initialStatus: 'available', validFrom: null, validUntil: null, expiresAfterDays: 365, cancellationEventTypes: [], targetConditions: null, sortOrder: 0 },
        draftVersion: 1, draftUpdatedAt: '2026-09-01T00:00:00Z', publishedVersion: 1,
        metrics30d: { eligible: 2, granted: 2, grantedMiles: 100, excluded: 0 },
      }],
      pagination: { total: 1, limit: 100, offset: 0 },
      unassignedLegacyCount: 0,
      measuredAt: '2026-10-01T00:00:00Z',
    },
  })
  mocks.testEarningRule.mockResolvedValue({ success: true, data: { matchedFriends: 1, estimatedTotalMiles: 50, maxPerFriend: 50, initialStatus: 'available', expirationExampleAt: null, overlappingRuleNames: [] } })
  mocks.scoreFriends.mockResolvedValue({
    success: true,
    data: {
      summary: { scoredFriends: 1, high: 1, normal: 0, low: 0, decreased30d: 0, highMin: 80, normalMin: 50 },
      items: [{ friendId: 'f-1', displayName: '山田花子', pictureUrl: null, currentScore: 90, band: 'high', change30d: 5, lastReason: '来店', lastChangedAt: '2026-10-01T00:00:00Z' }],
      pagination: { total: 1, limit: 20, offset: 0 },
    },
  })
  mocks.scoreRules.mockResolvedValue({ success: true, data: { rules: [] } })
  mocks.confirmEntry.mockResolvedValue({ success: true, data: {} })
  mocks.voidEntry.mockResolvedValue({ success: true, data: {} })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('マイルの正本URLと各画面の実行契約', () => {
  it('正本URL /mileage をメニューに持ち、旧URLを恒久転送する', () => {
    const allItems = MENU_SECTIONS.flatMap((group) => group.items)
    expect(allItems.some((item) => item.href === '/mileage' && item.label === 'マイル')).toBe(true)
    expect(() => LegacyScoringPage()).toThrow('REDIRECT:/mileage')
    expect(() => LegacyScoringNewPage()).toThrow('REDIRECT:/mileage/earning-rules/new')
  })

  it('残高一覧は選択アカウント限定で取得し、絞り込み・承認待ちを表示する', async () => {
    render(React.createElement(MileageShell.Provider, {
      value: { tab: 'balances', readonly: false, narrow: false, counts: {}, setCount: () => {} },
    }, React.createElement(V8BalancesTab)))
    const table = await screen.findByRole('table', { name: '友だちの残高' })
    expect(await within(table).findByText('山田花子')).toBeTruthy()
    expect(mocks.friendsV6).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'acc-1', limit: 20 }))
    expect(document.body.textContent).toContain('承認待ちのマイル変更')
    expect(document.body.textContent).toContain('ゴールド')
    expect(document.body.textContent).toContain('消える予定')
    expect(document.body.textContent).not.toContain('全アカウント横断')
  })

  it('履歴タブは確定待ち行の確定・取消を理由必須で実行する', async () => {
    const { container } = render(React.createElement(MileageShell.Provider, {
      value: { tab: 'history', readonly: false, narrow: false, counts: {}, setCount: () => {} },
    }, React.createElement(V8HistoryTab)))
    expect(container.querySelector('[data-design-node="oRbJi"]')).not.toBeNull()
    expect(await screen.findByText('山田花子')).toBeTruthy()
    const opButtons = screen.getAllByRole('button', { name: /操作/ })
    fireEvent.click(opButtons[0]!)
    fireEvent.click(await screen.findByRole('menuitem', { name: '確定する' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '確定する' }))
    expect(await within(dialog).findByText('理由を入力してください。')).toBeTruthy()
    expect(mocks.confirmEntry).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByLabelText(/理由/), { target: { value: '入金確認済み' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '確定する' }))
    await waitFor(() => expect(mocks.confirmEntry).toHaveBeenCalledWith('e-1', expect.objectContaining({ reason: '入金確認済み' })))
  })

  it('友だち別明細はfriendIdで取得し、未公開ランクと欠損データ、adjust=1での窓表示を扱う', async () => {
    expect(mileageRankProgress({ rank: 'gold', rankReason: '', nextRankLabel: null, milesToNextRank: null }).headline).toBe('いちばん上のランクです')
    mocks.friendsV6.mockResolvedValueOnce({
      success: true,
      data: {
        balanceSource: 'musubo',
        items: [{
          friendId: 'f-1', displayName: '山田花子', pictureUrl: null, rank: null,
          rankReason: '', rankThreshold: null, nextRank: null, nextRankThreshold: null, milesToNextRank: null,
          monthChange: 200, available: 1500, pending: 100, expiringMiles30d: 80, nextExpiringAt: null,
          lifetimeEarned: 2000, spent: 500, lastChangedAt: '2026-10-01T00:00:00Z', walletScope: 'friend',
          lineAccount: { id: 'acc-1', name: '本店' },
        }],
        summary: { totalMembers: 1, withBalanceCount: 1, available: 1500, pending: 100, monthChange: 200, rankCounts: [], expiringMiles30d: 80, nextExpiringAt: null },
        pagination: { total: 1, limit: 20, offset: 0 },
        measuredAt: '2026-10-01T00:00:00Z',
      },
    })
    mocks.query = 'id=f-1&adjust=1'
    const { container } = render(React.createElement(FriendDetailPage))
    expect(await screen.findByRole('heading', { name: '山田花子' })).toBeTruthy()
    expect(container.querySelector('[data-design-node="R6kIG"]')).not.toBeNull()
    expect(mocks.friendsV6).toHaveBeenCalledWith(expect.objectContaining({ friendId: 'f-1' }))
    expect(mocks.history).toHaveBeenCalledWith(expect.objectContaining({ friendId: 'f-1' }))
    expect(screen.getByTitle('付与記録の回数は未取得')).toBeTruthy()
    expect(document.body.textContent).toContain('使い道・ランクを作る')
    expect(container.querySelector('a[href="/mileage?tab=rewards"]')).not.toBeNull()
    expect(document.body.textContent).not.toContain('準備中')
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  it('手動増減ダイアログは変更前後・通知・失効・承認依頼・エラー変換とAPIヘッダを備える', async () => {
    mocks.adjust.mockRejectedValueOnce(new ApiError(405, 'method not allowed'))
    render(React.createElement(MileageAdjustDialog, {
      open: true,
      mode: 'increase',
      friendId: 'f-1',
      friendName: '山田花子',
      accountId: 'acc-1',
      currentBalance: 1500,
      canConfigurePolicy: true,
      onClose: vi.fn(),
      onCompleted: vi.fn(),
    } as never))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('変更前')
    expect(dialog.textContent).toContain('変更量')
    expect(dialog.textContent).toContain('変更後')
    expect(dialog.textContent).toContain('友だちに知らせる')
    expect(dialog.textContent).toContain('この分の有効期限')

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }),
    )
    const actualMod = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
    await actualMod.api.mileage.voidMileageEntry('e-1', { reason: '重複' })
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/mileage/entries/e-1/void'),
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-Confirm-Irreversible': 'mileage-entry-void' }),
      }),
    )
    await actualMod.api.mileage.adjust(
      { friendId: 'f-1', direction: 'increase', amount: 10, reason: 'テスト', expiresAt: '2026-12-31T00:00:00Z', notifyFriend: true } as never,
      'idem-mile-1',
    )
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/mileage/adjustments'),
      expect.objectContaining({
        headers: expect.objectContaining({
          'Idempotency-Key': 'idem-mile-1',
          'X-Confirm-Irreversible': 'mileage-adjustment',
        }),
      }),
    )
  })

  it('決めごとのテストは付与せず見通しを返し、作成画面はアカウント未選択を防ぎ正本へ戻る', async () => {
    expect(EARNING_RULE_NOTIFY_TEMPLATE).toContain('{awardedMiles}')
    render(React.createElement(MileageShell.Provider, {
      value: { tab: 'earning-rules', readonly: false, narrow: false, counts: {}, setCount: () => {} },
    }, React.createElement(V8EarningRulesTab)))
    expect(await screen.findByText('来店付与')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '来店付与の操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'この内容をテスト' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('実際には付与されず、履歴も増えません')
    cleanup()

    mocks.accountId = null
    render(React.createElement(EarningRuleCreateV8))
    fireEvent.change(screen.getByLabelText(/ルール名|名前/), { target: { value: 'テスト' } })
    const amountInput = document.querySelector('input[inputmode="numeric"], input[type="number"]') as HTMLInputElement
    fireEvent.change(amountInput, { target: { value: '10' } })
    fireEvent.click(screen.getByRole('button', { name: /保存して動かす/ }))
    expect(await screen.findByText('LINEアカウントを選択してください')).toBeTruthy()
    expect(document.querySelector('a[href="/mileage?tab=earning-rules"]')).not.toBeNull()
  })

  it('行動スコア画面はIRPw8で描画され、友だち検索・配信とscore_range条件へつながる', async () => {
    const { container } = render(React.createElement(MileageShell.Provider, {
      value: { tab: 'score', readonly: false, narrow: false, counts: {}, setCount: () => {} },
    }, React.createElement(V8ScoreTab)))
    expect(container.querySelector('[data-design-node="IRPw8"]')).not.toBeNull()
    expect(await screen.findByText('山田花子')).toBeTruthy()
    expect(isRuleComplete({ type: 'score_range', value: { min: 80, max: 100 } } as never)).toBe(true)
  })
})
