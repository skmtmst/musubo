// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  rules: vi.fn(),
  saveDraft: vi.fn(),
  testRules: vi.fn(),
}))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', loading: false }) }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      actionScores: {
        ...actual.api.actionScores,
        rules: state.rules,
        saveDraft: state.saveDraft,
        testRules: state.testRules,
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import ActionScoreRulesPage from '@/v8/mileage/score-rules'

const version = {
  id: 'draft-42',
  versionNumber: 3,
  status: 'draft',
  createdAt: '2026-01-01',
  publishedAt: null,
  bands: { min: 0, max: 100, normalMin: 10, highMin: 30 },
  rules: [
    {
      id: 'rule-1',
      name: '来店',
      eventType: 'booking_created',
      source: 'booking',
      operation: 'delta',
      value: 1,
      frequency: { kind: 'per_day', limit: 1 },
      enabled: true,
    },
  ],
}

beforeEach(() => {
  state.rules.mockResolvedValue({
    success: true,
    data: {
      configured: true,
      status: 'published',
      currentDraftVersionId: 'draft-42',
      currentPublishedVersionId: 'published-1',
      editableVersion: version,
      publishedVersion: version,
    },
  })
  state.saveDraft.mockResolvedValue({
    success: true,
    data: {
      configured: true,
      status: 'published',
      currentDraftVersionId: 'draft-43',
      currentPublishedVersionId: 'published-1',
      editableVersion: { ...version, id: 'draft-43', versionNumber: 4 },
      publishedVersion: version,
    },
  })
  state.testRules.mockResolvedValue({
    success: true,
    data: { scoreBefore: 10, scoreAfter: 11, matched: [{ ruleName: '来店' }] },
  })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('行動スコアの編集反映・試算検証・競合保存', () => {
  it('編集窓の変更は閉じるで破棄し、設定を反映でだけ一覧へ出す', async () => {
    render(React.createElement(ActionScoreRulesPage))
    fireEvent.click(await screen.findByRole('button', { name: '来店を編集' }))
    const dialog = await screen.findByRole('dialog', { name: 'できごとの設定を直す' })
    fireEvent.change(within(dialog).getByLabelText('表示名'), { target: { value: '仮の変更' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
    expect(screen.queryByRole('button', { name: '仮の変更を編集' })).toBeNull()
    expect(screen.getByRole('button', { name: '来店を編集' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '来店を編集' }))
    const reopened = await screen.findByRole('dialog', { name: 'できごとの設定を直す' })
    fireEvent.change(within(reopened).getByLabelText('表示名'), { target: { value: '反映後の名前' } })
    fireEvent.click(within(reopened).getByRole('button', { name: '設定を反映' }))
    expect(screen.getByRole('button', { name: '反映後の名前を編集' })).toBeTruthy()
  })

  it('試算で422が返ったら窓の中で範囲の案内を出し、通信障害の文へ化けさせない', async () => {
    state.testRules.mockRejectedValueOnce(new ApiError(422, '点数が範囲外です'))
    render(React.createElement(ActionScoreRulesPage))
    fireEvent.click(await screen.findByRole('button', { name: '1人で試す' }))
    const dialog = await screen.findByRole('dialog', { name: '1人でスコアのルールを試す' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'この条件をテスト' }))
    expect(await within(dialog).findByText('テストする点数は0〜100の整数で入力してください')).toBeTruthy()
    expect(within(dialog).queryByText(/時間をおいてもう一度/)).toBeNull()
  })

  it('下書き保存時は読んだ版のIDを送り、409競合では読み直しを促す', async () => {
    state.saveDraft.mockRejectedValueOnce(new ApiError(409, 'conflict'))
    render(React.createElement(ActionScoreRulesPage))
    fireEvent.click(await screen.findByRole('button', { name: '下書きを保存する' }))
    await waitFor(() => expect(state.saveDraft).toHaveBeenCalledTimes(1))
    expect(state.saveDraft.mock.calls[0][0]).toMatchObject({
      accountId: 'account-a',
      expectedDraftVersionId: 'draft-42',
    })
    expect(await screen.findByText(/ほかの人が先に保存しています/)).toBeTruthy()
  })
})
