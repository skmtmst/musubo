// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ rules: vi.fn() }))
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
      actionScores: { ...actual.api.actionScores, rules: state.rules },
    },
  }
})

import { ApiError } from '@/lib/api'
import ActionScoreRulesPage, { scoreRuleErrorMessage } from '@/v8/mileage/score-rules'
import { mileageAdjustmentErrorMessage } from '@/v8/mileage/adjust-dialog'

const version = {
  id: 'draft-1',
  versionNumber: 1,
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
      currentDraftVersionId: 'draft-1',
      currentPublishedVersionId: 'published-1',
      editableVersion: version,
      publishedVersion: version,
    },
  })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('スコアのルール：失敗の文言', () => {
  it.each([400, 422])('入力理由%sは実関数で安全な日本語だけを残す', (status) => {
    expect(scoreRuleErrorMessage(new ApiError(status, '名前を直してください'))).toBe('名前を直してください')
    expect(scoreRuleErrorMessage(new ApiError(status, '名前の確認: D1_ERROR SELECT secret FROM tenant'))).not.toMatch(/D1_ERROR|SELECT|secret/)
  })

  it('置き換えた文言に番号や英語を混ぜない', () => {
    for (const status of [403, 404, 405, 409, 500]) {
      const message = scoreRuleErrorMessage(new ApiError(status, `API error: ${status}`))
      expect(message).not.toMatch(/API|error|status|\d/)
    }
  })

  it('通信そのものが失敗したときも日本語で出す', () => {
    expect(scoreRuleErrorMessage(new Error('Failed to fetch')))
      .toBe('通信に失敗しました。接続を確認してもう一度お試しください。')
  })

  it('手動マイル調整でも安全な入力理由と環境の拒否を残す', () => {
    expect(mileageAdjustmentErrorMessage(new ApiError(400, '理由を入力してください'))).toBe('理由を入力してください')
    expect(mileageAdjustmentErrorMessage(new ApiError(400, 'D1_ERROR SELECT secret FROM tenant'))).not.toMatch(/D1_ERROR|SELECT|secret/)
    expect(mileageAdjustmentErrorMessage(new ApiError(405))).toBe('この環境ではマイル変更を実行できません。')
  })
})

describe('スコアのルール：ダイアログ操作', () => {
  it('ルール編集と新規追加から共通ダイアログを開き、主要項目を編集できる', async () => {
    render(React.createElement(ActionScoreRulesPage))
    fireEvent.click(await screen.findByRole('button', { name: '来店を編集' }))
    const editDialog = await screen.findByRole('dialog', { name: 'できごとの設定を直す' })
    for (const label of ['きっかけ', '点数の変え方', '回数', '開始日時', '終了日時']) {
      expect(within(editDialog).getByText(label)).toBeTruthy()
    }
    fireEvent.click(within(editDialog).getByRole('button', { name: '閉じる' }))

    fireEvent.click(screen.getByRole('button', { name: 'できごとを足す' }))
    const newDialog = await screen.findByRole('dialog', { name: 'できごとの設定を直す' })
    expect((within(newDialog).getByLabelText('表示名') as HTMLInputElement).value).toBe('新しいルール')
  })

  it('1人で試す操作も共通ダイアログを開き、本番へ影響しない案内を出す', async () => {
    render(React.createElement(ActionScoreRulesPage))
    fireEvent.click(await screen.findByRole('button', { name: '1人で試す' }))
    const dialog = await screen.findByRole('dialog', { name: '1人でスコアのルールを試す' })
    expect(within(dialog).getByText('友だちの点数や履歴は変えません。')).toBeTruthy()
  })
})
