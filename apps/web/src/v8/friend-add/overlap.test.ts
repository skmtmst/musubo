import { describe, expect, it } from 'vitest'
import type { FriendAddRuleConflictData } from '@/lib/api'
import { canEnableRule, overlapNotesFor } from './overlap'

const rule = (id: string, name: string, priority: number) => ({ id, name, priority, weekdays: [], timeWindows: [], friendCondition: null }) as unknown as FriendAddRuleConflictData['rules'][number]
const conflict = (code: string, ruleIds: string[], message = '対象が重なる設定があります。') => ({ code, ruleIds, message, matchedLast28Days: {} })
const data = (conflicts: FriendAddRuleConflictData['conflicts']): FriendAddRuleConflictData => ({
  conflicts,
  rules: [rule('all', '全員への案内', 3), rule('shop', '店頭QRの案内', 1), rule('flyer', 'チラシの案内', 2), rule('late', '後ろの案内', 5)],
} as FriendAddRuleConflictData)

describe('重なりの知らせ', () => {
  it('自分が関わらない設定どうしの重なりは出さない', () => {
    expect(overlapNotesFor(data([conflict('same_route', ['shop', 'flyer'])]), 'all')).toEqual([])
  })
  it('相手が先に動く時は、相手の名前と順番と、この設定は送られないことを出す', () => {
    expect(overlapNotesFor(data([conflict('same_route', ['all', 'shop'])]), 'all')).toEqual([
      '「店頭QRの案内」（1番目）と対象が重なります。重なった人には、順番が小さい「店頭QRの案内」だけが送られ、この設定は送られません。',
    ])
  })
  it('自分が先に動く時は、この設定だけが送られることを出す', () => {
    expect(overlapNotesFor(data([conflict('same_route', ['late', 'all'])]), 'all')).toEqual([
      '「後ろの案内」（5番目）と対象が重なります。重なった人には、順番が小さいこの設定だけが送られます。',
    ])
  })
  it('まだ保存していない設定には重なりを出さない', () => {
    expect(overlapNotesFor(data([conflict('same_route', ['all', 'shop'])]), null)).toEqual([])
  })
})

describe('有効にできるか', () => {
  const ready = { ruleId: 'all', canEdit: true, testOk: true, validateChecks: [{ status: 'passed' }], overlapNotes: [], busy: false }
  it('ほかの設定と重なっていても、テストと確認が通れば有効にできる', () => {
    expect(canEnableRule({ ...ready, overlapNotes: ['「店頭QRの案内」（1番目）と対象が重なります。'] })).toBe(true)
  })
  it('テスト・確認・権限・保存中のどれかが足りなければ有効にできない', () => {
    expect(canEnableRule({ ...ready, testOk: false })).toBe(false)
    expect(canEnableRule({ ...ready, validateChecks: [{ status: 'failed' }] })).toBe(false)
    expect(canEnableRule({ ...ready, canEdit: false })).toBe(false)
    expect(canEnableRule({ ...ready, ruleId: null })).toBe(false)
    expect(canEnableRule({ ...ready, busy: true })).toBe(false)
  })
})
