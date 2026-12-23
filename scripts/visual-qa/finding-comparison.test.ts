import { describe, it, expect } from 'vitest'
import type { Finding, ComparisonResult } from '../../apps/web/scripts/v8-guard/finding-comparison.mjs'
import { assess, assessAgainstBase } from '../../apps/web/scripts/v8-guard/finding-comparison.mjs'

const scope = { route: '/example?tab=settings', width: 1152 }
const finding = (kind = 'heading-secondary-count', measure: Record<string, unknown> = { count: 3 }, extra: Partial<Finding> = {}): Finding =>
  ({ kind, target: 'old > span', text: '', measure, comparisonKey: 'heading:設定', ...extra })
const failed = (result: ComparisonResult) => result.failures.length + result.needsReview.length > 0
const compare = (head: Finding[], base: Finding[]) => assessAgainstBase(head, base, scope)

describe('本線との比較は一意に識別した物の非悪化だけを通す', () => {
  it('DOMの外枠だけの変更・同値・改善を通す', () => {
    const base = finding()
    for (const count of [3, 2]) {
      const head = { ...base, target: 'new > div > span', measure: { count } }
      const result = compare([head], [base])
      expect(failed(result)).toBe(false)
      expect(result.existing).toEqual([head])
      expect(result.allowed).toEqual([])
    }
  })
  it('悪化・新規・別の鍵・鍵なしの移動・曖昧な鍵は失敗する', () => {
    const base = finding(), moved = { ...base, target: 'new > span' }
    const cases: [Finding[], Finding[]][] = [
      [[{ ...moved, measure: { count: 4 } }], [base]],
      [[moved], []],
      [[{ ...moved, comparisonKey: '別の題' }], [base]],
      [[{ ...moved, comparisonKey: null }], [{ ...base, comparisonKey: null }]],
      [[moved, { ...moved, target: 'another' }], [base]],
      [[moved], [base, { ...base, target: 'another' }]],
      [[moved, moved], [base, base]],
    ]
    for (const [head, baseline] of cases) expect(failed(compare(head, baseline))).toBe(true)
  })
  it('曖昧な鍵でも別々の対象の完全一致は従来どおり既存にする', () => {
    for (const extra of [{ comparisonAmbiguous: true, comparisonKey: null }, { comparisonKey: '重複名' }]) {
      const baseline = [1, 2].map(n => finding('table-unused-space', { spare: 140 }, { ...extra, target: `tr:nth-child(${n})` }))
      const result = compare(baseline.map(f => ({ ...f })), baseline)
      expect(result.existing).toHaveLength(2)
      expect(failed(result)).toBe(false)
      expect(failed(compare([...baseline, baseline[0]], baseline))).toBe(true)
    }
  })
  it('画面・幅がない比較では安定鍵を使わない', () => {
    const base = finding(), head = { ...base, target: 'moved' }
    expect(failed(assessAgainstBase([head], [base]))).toBe(true)
    expect(failed(assessAgainstBase([head], [base], { route: scope.route, width: NaN }))).toBe(true)
  })
  it.each([
    ['shadow-clip', { left: 0, right: 0, top: 61, bottom: 168 }, { left: 0, right: 0, top: 61, bottom: 0 }],
    ['scroll-window-clip', { left: 3, right: 4, top: 5, bottom: 6 }, { left: 2, right: 4, top: 5, bottom: 6 }],
    ['boxclip', { excess: 6 }, { excess: 5 }],
    ['card-control-overflow', { left: 3, right: 4 }, { left: 2, right: 4 }],
    ['heading-primary-count', { count: 3 }, { count: 2 }],
    ['heading-secondary-count', { count: 3 }, { count: 2 }],
    ['table-unused-space', { spare: 172 }, { spare: 140 }],
  ])('%s は各計測値が減る時だけ改善する', (kind, before, after) => {
    const base = finding(kind, before), head = finding(kind, after, { target: 'moved' })
    expect(failed(compare([head], [base]))).toBe(false)
    expect(failed(compare([base], [head]))).toBe(true)
    for (const key of Object.keys(before)) {
      expect(failed(compare([{ ...head, measure: { ...after, [key]: Number(before[key as keyof typeof before]) + 1 } }], [base]))).toBe(true)
    }
  })
  it('項目不足・未知の項目・不正な数値・補足情報の変更を通さない', () => {
    const base = finding()
    for (const measure of [{}, { count: 2, unknown: 1 }, { count: NaN }, { count: -1 }, { count: '2' }]) {
      expect(failed(compare([finding(undefined, measure)], [base]))).toBe(true)
    }
    expect(failed(compare([{ ...base, text: '別の説明', target: 'moved' }], [base]))).toBe(true)
  })
  it.each(['unknown-rule', 'constructor', '__proto__'])('%s は従来の完全一致だけで、値やtargetの変更は通さない', kind => {
    const base = finding(kind)
    expect(failed(compare([base], [base]))).toBe(false)
    expect(failed(compare([{ ...base, measure: { count: 2 } }], [base]))).toBe(true)
    expect(failed(compare([{ ...base, target: 'moved' }], [base]))).toBe(true)
  })
  it('古いJSONの完全一致・ハッシュ差・増殖検出・単独失敗を保つ', () => {
    const { comparisonKey, ...base } = finding()
    expect(failed(compare([base], [base]))).toBe(false)
    expect(failed(compare([{ ...base, comparisonKey: null }], [{ ...base, comparisonKey: null }]))).toBe(false)
    expect(failed(compare([{ ...base, target: '.name__Abcd12' }], [{ ...base, target: '.name__Zyx987' }]))).toBe(false)
    expect(failed(compare([base, base], [base]))).toBe(true)
    expect(assess([base]).failures).toEqual([base])
  })
  it('旧来の全件失敗スイッチを保つ', () => {
    process.env.V8_GUARD_NEW_ONLY = '0'
    try { expect(failed(compare([finding()], [finding()]))).toBe(true) }
    finally { delete process.env.V8_GUARD_NEW_ONLY }
  })
})
