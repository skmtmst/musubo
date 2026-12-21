// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findInvalidRangeIssue } from '@/lib/segment-condition'
import QuestionEditor, {
  clearDeadAnswerSettings,
  deadAnswerSettings,
  emptyQuestion,
  mergeChoice,
  newChoiceKey,
  planChoiceActionRemap,
  withChoiceKeys,
} from './question-editor'
import ConditionBuilder from '@/components/shared/condition-builder'

const stableAccount = { selectedAccountId: 'acc-1', accounts: [] }
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ status: 'ready' as const, features: {}, enabled: () => true }),
}))
vi.mock('./scenario-reference-data', () => ({
  scenarioReferenceData: {
    tags: async () => ({ success: true as const, data: [] }),
    friendFields: async () => ({ success: true as const, data: [] }),
    supportMarks: async () => ({ success: true as const, data: [] }),
    scenarios: async () => ({ success: true as const, data: [] }),
    commonVars: async () => ({ success: true as const, data: [] }),
    templates: async () => ({ success: true as const, data: [] }),
    reminders: async () => ({ success: true as const, data: [] }),
    events: async () => ({ success: true as const, data: [] }),
  },
}))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: async () => ({ success: true as const, data: [] }) },
      friendFields: { ...actual.api.friendFields, list: async () => ({ success: true as const, data: [] }) },
      supportMarks: { ...actual.api.supportMarks, list: async () => ({ success: true as const, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: async () => ({ success: true as const, data: [] }) },
      segments: { ...actual.api.segments, count: async () => ({ success: true as const, data: { count: 0 } }) },
    },
  }
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('選択肢の鍵と削除・追加・並べ替えの対応維持', () => {
  it('鍵の無い選択肢に振り、ある鍵は変えず、重複した鍵は振り直す', () => {
    const keyed = withChoiceKeys(emptyQuestion())
    expect(keyed.choices[0].key).toBeTruthy()
    expect(keyed.choices[0].key).not.toBe(keyed.choices[1].key)
    expect(withChoiceKeys(keyed)).toBe(keyed)

    const question = emptyQuestion()
    question.choices[1].key = question.choices[0].key
    const fixed = withChoiceKeys(question)
    expect(fixed.choices[0].key).not.toBe(fixed.choices[1].key)
    expect(newChoiceKey()).not.toBe(newChoiceKey())
  })

  it('先頭・末尾削除・新規追加・並べ替え・鍵なし旧行でも動作の対応を正しく計算する', () => {
    const oldChoices = [{ key: 'a' }, { key: 'b' }]
    const rows = [
      { id: 'row-a', choiceIndex: 0 },
      { id: 'row-b', choiceIndex: 1 },
    ]
    expect(planChoiceActionRemap(oldChoices, [{ key: 'b' }], rows)).toEqual({
      removeIds: ['row-a'],
      moveTo: [{ id: 'row-b', choiceIndex: 0 }],
    })
    expect(planChoiceActionRemap(oldChoices, [{ key: 'a' }], rows)).toEqual({
      removeIds: ['row-b'],
      moveTo: [],
    })
    expect(planChoiceActionRemap(oldChoices, [...oldChoices, { key: 'c' }], rows)).toEqual({
      removeIds: [],
      moveTo: [],
    })
    expect(planChoiceActionRemap(oldChoices, [{ key: 'b' }, { key: 'a' }], rows)).toEqual({
      removeIds: [],
      moveTo: [{ id: 'row-a', choiceIndex: 1 }, { id: 'row-b', choiceIndex: 0 }],
    })
    expect(planChoiceActionRemap([{}, {}], [{}, {}], rows)).toEqual({ removeIds: [], moveTo: [] })
  })

  it('QuestionEditor で選択肢を追加すると新しい鍵が付与される', () => {
    const onChange = vi.fn()
    render(React.createElement(QuestionEditor, {
      value: withChoiceKeys(emptyQuestion()),
      onChange,
      accountId: 'acc-1',
    }))
    fireEvent.click(screen.getByRole('button', { name: /選択肢を追加/ }))
    expect(onChange).toHaveBeenCalled()
    const next = onChange.mock.calls[0][0]
    expect(next.choices).toHaveLength(3)
    expect(next.choices[2].key).toBeTruthy()
    expect(next.choices[2].key).not.toBe(next.choices[0].key)
  })
})

describe('実行されない回答設定の消去と上下限逆転の警告', () => {
  const filled = {
    key: 'a',
    label: '案内',
    behavior: 'url' as const,
    url: 'https://example.com',
    reply: '返信文',
    repeatReply: '二度押し文',
    userMessage: '利用者文',
    addTagIds: ['tag-1'],
    removeTagIds: ['tag-2'],
    field: { fieldId: 'field-1', value: '3' },
  }

  it('消去を部分マージにかけると不要項目だけ消え、ラベル・挙動・URL・鍵は残る', () => {
    expect(deadAnswerSettings(filled)).toHaveLength(5)
    const cleared = mergeChoice(filled, clearDeadAnswerSettings(filled))
    expect(deadAnswerSettings(cleared)).toEqual([])
    expect(cleared.reply).toBeUndefined()
    expect(cleared.field).toBeUndefined()
    expect(cleared.addTagIds).toEqual(['tag-1'])
    expect(cleared.label).toBe('案内')
    expect(cleared.behavior).toBe('url')
    expect(cleared.url).toBe('https://example.com')
    expect(cleared.key).toBe('a')
  })

  it('数値条件の上下限逆転を検出し、ConditionBuilder の alert で案内する', () => {
    expect(findInvalidRangeIssue({ operator: 'AND', rules: [{ type: 'score_range', value: { min: 80, max: 20 } }] })).toContain('下限')
    expect(findInvalidRangeIssue({ operator: 'AND', rules: [{ type: 'score_range', value: { min: 30, max: 69 } }] })).toBeNull()
    expect(findInvalidRangeIssue({ operator: 'AND', rules: [{ type: 'score_range', value: { min: 80, max: null } }] })).toBeNull()
    expect(findInvalidRangeIssue(null)).toBeNull()
    expect(findInvalidRangeIssue({
      operator: 'AND',
      rules: [],
      groups: [{ operator: 'OR', rules: [{ type: 'score_range', value: { min: 80, max: 20 } }] }],
    })).toContain('下限')

    render(React.createElement(ConditionBuilder, {
      value: { operator: 'AND', rules: [{ type: 'score_range', value: { min: 80, max: 20 } }] },
      onChange: vi.fn(),
      showCount: false,
    }))
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('下限')
  })
})
