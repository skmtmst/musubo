import { describe, expect, it } from 'vitest'
import {
  findConditionDraftIssue,
  isEmptyCondition,
  isStructurallyEmpty,
  isRuleComplete,
  pruneCondition,
} from './segment-condition'

describe('行動スコアの共通絞り込み', () => {
  it('片側だけの整数境界を受け入れる', () => {
    expect(isRuleComplete({ type: 'score_range', value: { min: 70, max: null } })).toBe(true)
    expect(isRuleComplete({ type: 'score_range', value: { min: null, max: 29 } })).toBe(true)
  })

  it('空・小数・上下逆転を保存対象から外す', () => {
    expect(isRuleComplete({ type: 'score_range', value: { min: null, max: null } })).toBe(false)
    expect(isRuleComplete({ type: 'score_range', value: { min: 1.5, max: 29 } })).toBe(false)
    expect(isRuleComplete({ type: 'score_range', value: { min: 70, max: 30 } })).toBe(false)
    expect(pruneCondition({
      operator: 'AND',
      rules: [{ type: 'score_range', value: { min: 70, max: 30 } }],
    })).toBeNull()
  })
})

describe('シナリオ購読の共通絞り込み', () => {
  it('シナリオを選ぶ前は保存せず、選択後だけ保存する', () => {
    expect(isRuleComplete({ type: 'scenario_subscribed', value: '' })).toBe(false)
    expect(isRuleComplete({ type: 'scenario_subscribed', value: 'scenario-1' })).toBe(true)
  })
})

/*
 * S4-OR: 空のかたまりは「下書き」として残るが、保存の意味は「絞り込みなし」。
 * 中身のある入れ子は支える（保存に残る）。空のまま広い一致へ黙って
 * 落とさないよう、下書きの不足は保存時に案内する。
 */
describe('S4-OR 空のかたまりと中身のある入れ子', () => {
  const emptyGroup = { operator: 'OR' as const, rules: [] }
  const scoreRule = { type: 'score_range', value: { min: 30, max: 69 } }

  it('素の空と実質空を見分ける', () => {
    expect(isStructurallyEmpty(null)).toBe(true)
    expect(isStructurallyEmpty({ operator: 'AND', rules: [] })).toBe(true)
    // 空のかたまりを足した下書きは、素の空ではない（編集表示を残す）。
    expect(isStructurallyEmpty({ operator: 'AND', rules: [], groups: [emptyGroup] })).toBe(false)
    // 実質空としては「絞り込みなし」と同じ（保存・数え上げの意味）。
    expect(isEmptyCondition({ operator: 'AND', rules: [], groups: [emptyGroup] })).toBe(true)
    expect(isEmptyCondition({ operator: 'AND', rules: [scoreRule], groups: [emptyGroup] })).toBe(false)
  })

  it('中身のある入れ子は保存に残し、空のかたまりは落とす', () => {
    // 支える入れ子：中身のある or かたまりは残る。
    expect(
      pruneCondition({ operator: 'AND', rules: [], groups: [{ ...emptyGroup, rules: [scoreRule] }] }),
    ).toEqual({ operator: 'AND', rules: [], groups: [{ operator: 'OR', rules: [scoreRule], groups: [] }] })
    // 空のかたまりだけの下書きは null（＝全員対象）になる。黙って保存せず案内する。
    expect(pruneCondition({ operator: 'AND', rules: [], groups: [emptyGroup] })).toBeNull()
  })

  it('下書きの不足は保存時に案内する（空のまま通さない）', () => {
    expect(findConditionDraftIssue(null)).toBeNull()
    expect(findConditionDraftIssue({ operator: 'AND', rules: [] })).toBeNull()
    // 空のかたまりだけでも案内する（広い一致へ黙って落ちない）。
    expect(
      findConditionDraftIssue({ operator: 'AND', rules: [], groups: [emptyGroup] }),
    ).toContain('空の')
    expect(
      findConditionDraftIssue({ operator: 'AND', rules: [scoreRule], groups: [emptyGroup] }),
    ).toContain('空の')
    // 未完成の行も案内する。
    expect(
      findConditionDraftIssue({
        operator: 'AND',
        rules: [{ type: 'tag_exists', value: '' }],
      }),
    ).toContain('未完成')
    // 入れ子の奥の不足も見つける。完成した入れ子は通す。
    expect(
      findConditionDraftIssue({
        operator: 'AND',
        rules: [],
        groups: [{ operator: 'OR', rules: [], groups: [emptyGroup] }],
      }),
    ).toContain('空の')
    expect(
      findConditionDraftIssue({
        operator: 'AND',
        rules: [],
        groups: [{ ...emptyGroup, rules: [scoreRule] }],
      }),
    ).toBeNull()
  })
})

import { isRuleComplete as isRuleCompleteB5 } from './segment-condition'
import { describe as describeB5, expect as expectB5, it as itB5 } from 'vitest'

describeB5('来店・購入・会員ランクの条件（fmToi）', () => {
  itB5('回数・金額は下限か上限のどちらかがあれば書けている。逆転は書けていない', () => {
    expectB5(isRuleCompleteB5({ type: 'visit_count', value: { min: 3 } } as never)).toBe(true)
    expectB5(isRuleCompleteB5({ type: 'purchase_amount', value: { max: 5000 } } as never)).toBe(true)
    expectB5(isRuleCompleteB5({ type: 'visit_count', value: {} } as never)).toBe(false)
    expectB5(isRuleCompleteB5({ type: 'visit_count', value: { min: 5, max: 3 } } as never)).toBe(false)
  })
  itB5('会員ランクは段を選ぶまで、最後の来店・購入の日は日付が入るまで、書きかけ', () => {
    expectB5(isRuleCompleteB5({ type: 'member_tier', value: '' } as never)).toBe(false)
    expectB5(isRuleCompleteB5({ type: 'member_tier', value: '   ' } as never)).toBe(false)
    expectB5(isRuleCompleteB5({ type: 'member_tier', value: 't1' } as never)).toBe(true)
    expectB5(isRuleCompleteB5({ type: 'private_memo', value: '   ' } as never)).toBe(false)
    expectB5(isRuleCompleteB5({ type: 'status_message', value: '   ' } as never)).toBe(false)
    expectB5(isRuleCompleteB5({ type: 'ref_code', value: '   ' } as never)).toBe(false)
    expectB5(isRuleCompleteB5({ type: 'private_memo', value: 'メモ' } as never)).toBe(true)
    expectB5(isRuleCompleteB5({ type: 'status_message', value: 'ひとこと' } as never)).toBe(true)
    expectB5(isRuleCompleteB5({ type: 'ref_code', value: 'REF1' } as never)).toBe(true)
    expectB5(findConditionDraftIssue({ operator: 'AND', rules: [{ type: 'member_tier', value: '  ' } as never] })).toContain('未完成')
    expectB5(isRuleCompleteB5({ type: 'last_activity_at', value: { from: '', to: '' } } as never)).toBe(false)
    expectB5(isRuleCompleteB5({ type: 'last_activity_at', value: { from: '2026-10-01', to: '' } } as never)).toBe(true)
  })
})

import { ApiError } from './api/transport/errors'
import { describeApiFailure } from '@/components/shared/api-error-message'

describe('条件の参照エラー（422）の画面表示', () => {
  it('サーバーが返した日本語の理由をそのまま運用者向けの案内文に含める', () => {
    const crossErr = new ApiError(
      422,
      '別のLINEアカウントのタグは条件に使えません。このアカウントのタグを選び直してください。',
      'CONDITION_REFERENCE_INVALID',
    )
    expect(describeApiFailure(crossErr, '保存')).toBe(
      '入力を直してください。別のLINEアカウントのタグは条件に使えません。このアカウントのタグを選び直してください。',
    )

    const emptyTierErr = new ApiError(
      422,
      '条件の会員ランクを選んでください。',
      'CONDITION_REFERENCE_INVALID',
    )
    expect(describeApiFailure(emptyTierErr, '保存')).toBe(
      '入力を直してください。条件の会員ランクを選んでください。',
    )
  })
})
