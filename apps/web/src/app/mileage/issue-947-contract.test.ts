// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EC_EVENT_LABELS, EC_EVENT_TYPES } from '@line-crm/shared'
import { EARNING_RULE_EVENT_TYPES } from './earning-rules/rule-fields'
import { canManageRole } from '@/lib/staff-role'

const mocks = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'admin' | 'staff' | 'viewer',
  scoreRules: vi.fn(),
  previewBands: vi.fn(),
  scoreFriends: vi.fn(),
  scoreAdjust: vi.fn(),
  rewards: vi.fn(),
  resumeReward: vi.fn(),
  redemptions: vi.fn(),
  folders: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/mileage',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => mocks.role,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    fetchApi: vi.fn(async (path: string) => {
      if (path.includes('/folders')) return { success: true, data: [] }
      return { success: true, data: [] }
    }),
    api: {
      ...actual.api,
      actionScores: {
        ...actual.api.actionScores,
        rules: mocks.scoreRules,
        previewBands: mocks.previewBands,
        friends: mocks.scoreFriends,
        adjust: mocks.scoreAdjust,
      },
      mileage: {
        ...actual.api.mileage,
        rewards: mocks.rewards,
        resumeReward: mocks.resumeReward,
        redemptions: mocks.redemptions,
      },
      folders: { ...actual.api.folders, list: mocks.folders },
    },
  }
})

import ActionScoreRulesPage from '@/v8/mileage/score-rules'
import V8RewardsTab from '@/v8/mileage/rewards'
import V8ScoreTab, { ScoreAdjustDialog } from '@/v8/mileage/score'
import { MileageShell } from '@/v8/mileage/frame'

const SCORE_VERSION = {
  id: 'draft-1', versionNumber: 1, status: 'draft', createdAt: '2026-01-01', publishedAt: null,
  bands: { min: 0, max: 100, normalMin: 10, highMin: 30 },
  rules: [{ id: 'rule-1', name: '来店', eventType: 'booking_created', source: null, operation: 'delta', value: 1, frequency: { kind: 'per_day', limit: 1 }, enabled: true }],
}

beforeEach(() => {
  mocks.role = 'owner'
  mocks.scoreRules.mockResolvedValue({
    success: true,
    data: { configured: true, status: 'published', currentDraftVersionId: 'draft-1', currentPublishedVersionId: 'pub-1', editableVersion: SCORE_VERSION, publishedVersion: SCORE_VERSION },
  })
  mocks.previewBands.mockResolvedValue({
    success: true,
    data: { counts: { high: 12, normal: 34, low: 56 }, totalFriends: 102, measuredAt: '2026-10-01T00:00:00Z' },
  })
  mocks.scoreFriends.mockResolvedValue({
    success: true,
    data: {
      summary: { scoredFriends: 1, high: 1, normal: 0, low: 0, decreased30d: 0, highMin: 80, normalMin: 50 },
      items: [{ friendId: 'f-1', displayName: '山田花子', pictureUrl: null, currentScore: 85, band: 'high', change30d: 5, lastReason: '来店', lastChangedAt: '2026-09-01T00:00:00Z' }],
      pagination: { total: 1, limit: 20, offset: 0 },
    },
  })
  mocks.scoreAdjust.mockResolvedValue({ success: true, data: { currentScore: 95 } })
  mocks.folders.mockResolvedValue({ success: true, data: [] })
  mocks.redemptions.mockResolvedValue({ success: true, data: { items: [], pagination: { total: 0, limit: 20, offset: 0 } } })
  mocks.rewards.mockResolvedValue({
    success: true,
    data: {
      rewards: [
        { id: 'rw-stopped', lineAccountId: 'acc-1', programId: 'p-1', name: '停止中クーポン', description: null, imageUrl: null, rewardKind: 'coupon', status: 'stopped', sortOrder: 0, currentDraftVersionId: null, currentPublishedVersionId: 'v1', currentVersion: { id: 'v1', versionNumber: 1, status: 'published', revision: 1, requiredMiles: 100, stockLimit: null, perFriendLimit: null, startsAt: null, endsAt: null, benefitExpiresDays: null, commonActionVersionId: null, targetConditions: null, failurePolicy: 'retry', customerMessage: null }, availableCodeCount: null, redeemedThisMonth: 0 },
        { id: 'rw-archived', lineAccountId: 'acc-1', programId: 'p-1', name: '片付け済みクーポン', description: null, imageUrl: null, rewardKind: 'coupon', status: 'archived', sortOrder: 1, currentDraftVersionId: null, currentPublishedVersionId: null, currentVersion: { id: 'v2', versionNumber: 1, status: 'archived', revision: 1, requiredMiles: 200, stockLimit: null, perFriendLimit: null, startsAt: null, endsAt: null, benefitExpiresDays: null, commonActionVersionId: null, targetConditions: null, failurePolicy: 'retry', customerMessage: null }, availableCodeCount: null, redeemedThisMonth: 0 },
      ],
      metrics: [],
      summary: { total: 2, published: 0, draft: 0, stopped: 1, archived: 1, redeemedThisMonth: 0, heldCount: 0 },
    },
  })
  mocks.resumeReward.mockResolvedValue({ success: true, data: {} })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('スコアのきっかけと帯試算の振る舞い', () => {
  it('実発火する出来事とEC連携の出来事だけを選択肢に出し、マイル専用は出さない', async () => {
    render(React.createElement(ActionScoreRulesPage))
    expect(await screen.findByText(/マイル専用のきっかけは出しません/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '来店を編集' }))
    const dialog = await screen.findByRole('dialog', { name: 'できごとの設定を直す' })
    const trigger = within(dialog).getByRole('button', { name: /きっかけ|予約した/ })
    fireEvent.click(trigger)
    const options = await screen.findAllByRole('option')
    const labels = options.map((el) => el.textContent ?? '')
    for (const label of [
      'メッセージに返信した',
      'リッチメニューなどのボタンを押した',
      '友だちになった',
      'ブロックした',
      '配信のURLを押した',
      '回答フォームに答えた',
      '予約した',
      '購入した',
      '購入の成果が計測された',
      '受信箱で担当者が付いた',
      '担当者が個別に返信した',
      '30日間反応がない',
    ]) {
      expect(labels.some((t) => t.includes(label))).toBe(true)
    }
    for (const ecEvent of EC_EVENT_TYPES) {
      expect(labels.some((t) => t.includes(`EC：${EC_EVENT_LABELS[ecEvent]}`))).toBe(true)
    }
    for (const absent of ['タグが付いた', 'ウェビナー', '紹介成果', '7日つづけて']) {
      expect(labels.some((t) => t.includes(absent))).toBe(false)
    }
  })

  it('帯の試算は読み取り専用で実行でき、編集すると古い試算結果を捨てる', async () => {
    render(React.createElement(ActionScoreRulesPage))
    const previewBtn = await screen.findByRole('button', { name: /この分けかただと何人入るか見る/ })
    fireEvent.click(previewBtn)
    await waitFor(() => expect(mocks.previewBands).toHaveBeenCalled())
    expect(await screen.findByText(/点数は変わりません/)).toBeTruthy()
    expect(document.body.textContent).toContain('12')
    const bandInput = screen.getByDisplayValue('30')
    fireEvent.change(bandInput, { target: { value: '40' } })
    await waitFor(() => expect(document.body.textContent).not.toContain('102'))
  })
})

describe('マイルのきっかけ選択肢の定義', () => {
  it('実配線済みの出来事と発生元をそろえ、準備中表記を持たない', () => {
    const values = new Set(EARNING_RULE_EVENT_TYPES.map((e) => e.value))
    for (const value of [
      'friend_following_7d', 'friend_following_30d', 'friend_following_90d',
      'friend_following_180d', 'friend_following_365d', 'webinar_watch_5m',
      'webinar_watch_15m', 'tag_added', 'instagram_dm_received',
      'instagram_comment_created', 'instagram_story_mentioned', 'affiliate_conversion_approved',
    ]) {
      expect(values.has(value)).toBe(true)
    }
    const sources = new Map<string, string>()
    for (const item of EARNING_RULE_EVENT_TYPES) {
      for (const [key, label] of item.sources) {
        if (key) sources.set(key, label)
      }
    }
    expect(sources.get('line_relationship')).toBeTruthy()
    expect(sources.get('webinar')).toBe('ウェビナー')
    expect(sources.get('tag')).toBe('タグ')
    expect(sources.get('instagram')).toBe('Instagram')
    expect(sources.get('affiliate_conversion')).toBe('紹介成果')
    expect(sources.get('line')).toBe('LINEのトーク')
    expect(JSON.stringify(EARNING_RULE_EVENT_TYPES)).not.toContain('準備中')
  })
})

describe('止めた使い道の一覧復帰と行動スコア手動調整', () => {
  it('stopped行には「また出す」操作を出し、archived行には出さず、resumeRewardを呼ぶ', async () => {
    render(React.createElement(MileageShell.Provider, {
      value: { tab: 'rewards', readonly: false, narrow: false, counts: {}, setCount: () => {} },
    }, React.createElement(V8RewardsTab)))
    expect(await screen.findByText('停止中クーポン')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '停止中クーポンの操作' }))
    const resumeItem = await screen.findByRole('menuitem', { name: 'また出す' })
    fireEvent.click(resumeItem)
    await waitFor(() => expect(mocks.resumeReward).toHaveBeenCalledWith('rw-stopped', 'acc-1'))

    const archivedMenu = screen.queryByRole('button', { name: '片付け済みクーポンの操作' })
    if (archivedMenu) {
      fireEvent.click(archivedMenu)
      expect(screen.queryByRole('menuitem', { name: 'また出す' })).toBeNull()
    }
  })

  it('権限者だけ「点数を直す」を開け、理由必須と確認ヘッダ・冪等キー付きで調整する', async () => {
    expect(canManageRole('owner')).toBe(true)
    expect(canManageRole('admin')).toBe(true)
    expect(canManageRole('staff')).toBe(false)
    expect(canManageRole('viewer')).toBe(false)

    render(React.createElement(MileageShell.Provider, {
      value: { tab: 'score', readonly: true, narrow: false, counts: {}, setCount: () => {} },
    }, React.createElement(V8ScoreTab)))
    expect(await screen.findByText('山田花子')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '山田花子の操作' }))
    expect(screen.queryByText('点数を直す')).toBeNull()
    cleanup()

    render(React.createElement(ScoreAdjustDialog, {
      accountId: 'acc-1',
      friendId: 'f-1',
      friendName: '山田花子',
      currentScore: 85,
      highMin: 80,
      normalMin: 50,
      band: 'high',
      onCompleted: vi.fn(),
      onCancel: vi.fn(),
    }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('記録に残ります')
    expect(dialog.textContent).toContain('変更前')
    expect(dialog.textContent).toContain('変更後')
    fireEvent.click(within(dialog).getByRole('button', { name: /10 点減らす|変更を確認|確定/ }))
    expect(await within(dialog).findByText(/理由を入力してください/)).toBeTruthy()
    expect(mocks.scoreAdjust).not.toHaveBeenCalled()

    // 実APIクライアントの送信ヘッダとエンドポイントをfetchスパイで検証
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }),
    )
    const actualMod = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
    await actualMod.api.mileage.resumeReward('rw-1')
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/mileage/rewards/rw-1'),
      expect.objectContaining({ body: expect.stringContaining('"status":"published"') }),
    )
    await actualMod.api.actionScores.adjust(
      { friendId: 'f-1', accountId: 'acc-1', delta: 5, reason: '手動調整' } as never,
      'idem-score-1',
    )
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/action-scores/adjustments'),
      expect.objectContaining({
        headers: expect.objectContaining({
          'X-Confirm-Irreversible': 'action-score-adjustment',
          'Idempotency-Key': 'idem-score-1',
        }),
      }),
    )
  })
})
