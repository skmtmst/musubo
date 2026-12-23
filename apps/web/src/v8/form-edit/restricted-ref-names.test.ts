import { describe, expect, it } from 'vitest'
import { EMPTY_REFS, missingRefName, refCandidatesStatus, type FormRefs } from '@/components/forms/form-refs'
import { describeAfterAction } from './model'
import { describeAction } from '@/components/forms/form-update-summary'
import { formActionTitle } from '@/components/forms/action-editor'

const restricted: FormRefs = { ...EMPTY_REFS, restricted: { tags: true, friendFields: true, scenarios: true, reminders: true, templates: true } }

describe('候補に無い値の呼び方は、見る権限が無い種類だけ消えたと言わない', () => {
  it('行うことの1行の文', () => {
    expect(describeAfterAction({ kind: 'tag', op: 'add', tagIds: ['t1'] }, restricted)).toBe('タグ「見る権限のないタグ」を付ける')
    expect(describeAfterAction({ kind: 'friend_field', fieldId: 'f1', value: 'x' }, restricted)).toBe('友だち情報「見る権限のない項目」に書く')
    expect(describeAfterAction({ kind: 'scenario', op: 'start', scenarioId: 's1' }, restricted)).toBe('シナリオ「見る権限のないシナリオ」を始める')
    expect(describeAfterAction({ kind: 'reminder', reminderId: 'r1' }, restricted)).toBe('リマインダ「見る権限のないリマインダ」に登録')
    expect(describeAfterAction({ kind: 'send_template', templateId: 'p1' }, restricted)).toBe('テンプレート「見る権限のないテンプレート」を送る')
    expect(describeAfterAction({ kind: 'tag', op: 'add', tagIds: ['t1'] }, EMPTY_REFS)).toBe('タグ「消えたタグ」を付ける')
  })
  it('選択肢の行うこと一覧の行の題', () => {
    expect(formActionTitle({ kind: 'friend_field', fieldId: 'f1', value: 'x' }, restricted)).toBe('（見る権限がありません）')
    expect(formActionTitle({ kind: 'tag', op: 'add', tagIds: ['t1'] }, restricted)).toBe('（見る権限がありません）')
    expect(formActionTitle({ kind: 'send_template', templateId: 'p1' }, restricted)).toBe('（見る権限がありません）')
    expect(formActionTitle({ kind: 'friend_field', fieldId: 'f1', value: 'x' }, EMPTY_REFS)).toBe('（見つかりません）')
  })
  it('更新の要約の文', () => {
    expect(describeAction({ kind: 'scenario', op: 'start', scenarioId: 's1' }, restricted)).toContain('見る権限のないシナリオ')
    expect(describeAction({ kind: 'scenario', op: 'start', scenarioId: 's1' }, EMPTY_REFS)).toContain('消えたシナリオ')
  })
  it('選ぶ欄へ渡す状態', () => {
    expect(refCandidatesStatus(restricted, 'tags')).toBe('forbidden')
    expect(refCandidatesStatus(EMPTY_REFS, 'tags')).toBeUndefined()
    expect(missingRefName(EMPTY_REFS, 'friendFields', '消えた項目')).toBe('消えた項目')
  })
})
