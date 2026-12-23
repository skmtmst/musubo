// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SegmentCondition } from '@/lib/segment-condition'

const fx = vi.hoisted(() => ({ tags: vi.fn(), fields: vi.fn(), marks: vi.fn(), scenarios: vi.fn(), tiers: vi.fn() }))
const acct = vi.hoisted(() => ({ id: 'account-a' as string | null }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: acct.id }) }))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ enabled: () => true }) }))
vi.mock('@/lib/api', () => ({
  api: {
    tags: { list: (...args: unknown[]) => fx.tags(...args) },
    friendFields: { list: (...args: unknown[]) => fx.fields(...args) },
    supportMarks: { list: (...args: unknown[]) => fx.marks(...args) },
    scenarios: { list: (...args: unknown[]) => fx.scenarios(...args) },
    segments: { count: vi.fn(async () => ({ success: true, count: 0 })) },
  },
}))
vi.mock('@/lib/api/helpers/gap3', () => ({ memberRanksApi: { program: (...args: unknown[]) => fx.tiers(...args) } }))

import ConditionBuilder from './condition-builder'

const ok = (data: unknown[]) => async () => ({ success: true, data })
const never = () => new Promise(() => {})
beforeEach(() => {
  acct.id = 'account-a'
  fx.tags.mockImplementation(ok([]))
  fx.fields.mockImplementation(ok([]))
  fx.marks.mockImplementation(ok([]))
  fx.scenarios.mockImplementation(ok([]))
  fx.tiers.mockImplementation(async () => ({ success: true, data: { tiers: [] } }))
})
afterEach(cleanup)

async function show(rule: Record<string, unknown>) {
  render(<ConditionBuilder value={{ operator: 'AND', rules: [rule], groups: [] } as unknown as SegmentCondition} onChange={() => undefined} showCount={false} />)
  for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
}
const field = (label: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector('button')?.getAttribute('aria-label') === label || el.querySelector(`[aria-label="${label}"]`))
  if (!found) throw new Error(`${label}の欄が見つかりません`)
  return found
}
const invalid = (el: HTMLElement) => el.querySelector('[aria-invalid="true"]') !== null

const cases = [
  { name: '友だち情報の項目', rule: { type: 'friend_field', value: { fieldId: 'f-1', op: 'contains', text: '' } }, noun: '友だち情報欄', api: 'fields' as const, other: [{ id: 'f-9', name: '血液型' }] },
  { name: '購読中のシナリオ', rule: { type: 'scenario_subscribed', value: 'sc-1' }, noun: 'シナリオ', api: 'scenarios' as const, other: [{ id: 'sc-9', name: '冬のフォロー' }] },
  { name: 'シナリオ', rule: { type: 'scenario_state', value: { scenarioId: 'sc-1', state: 'subscribed' } }, noun: 'シナリオ', api: 'scenarios' as const, other: [{ id: 'sc-9', name: '冬のフォロー' }] },
  { name: '条件のタグ', rule: { type: 'tag_exists', value: 'tg-1' }, noun: 'タグ', api: 'tags' as const, other: [{ id: 'tg-9', name: '常連' }] },
]

describe('条件の選ぶ欄は、候補の読み込みの状態を分けて出す', () => {
  for (const c of cases) {
    it(`${c.name}：読み込み中は赤くせず読み込み中と出す`, async () => {
      fx[c.api].mockImplementation(never)
      await show(c.rule)
      expect(field(c.name).textContent).toContain('読み込み中')
      expect(invalid(field(c.name))).toBe(false)
    })
    it(`${c.name}：読み込めず候補も無い時は、読み込めなかったと出す`, async () => {
      fx[c.api].mockImplementation(async () => ({ success: false, error: 'network' }))
      await show(c.rule)
      expect(field(c.name).textContent).toContain(`${c.noun}を読み込めませんでした`)
      expect(invalid(field(c.name))).toBe(false)
    })
    it(`${c.name}：読み込んだ候補に無い時は、選び直しを求める`, async () => {
      fx[c.api].mockImplementation(ok(c.other))
      await show(c.rule)
      expect(field(c.name).textContent).toContain(`${c.noun}は今は選べません`)
      expect(invalid(field(c.name))).toBe(true)
    })
  }
  it('会員ランク：読み込み中は赤くせず読み込み中と出す', async () => {
    fx.tiers.mockImplementation(never)
    await show({ type: 'member_tier', value: 'tier-1' })
    expect(field('会員ランク').textContent).toContain('読み込み中')
    expect(invalid(field('会員ランク'))).toBe(false)
  })
  it('会員ランク：読み込めなかった時は、読み込めなかったと出す', async () => {
    fx.tiers.mockImplementation(async () => { throw new Error('network') })
    await show({ type: 'member_tier', value: 'tier-1' })
    expect(field('会員ランク').textContent).toContain('会員ランクを読み込めませんでした')
    expect(invalid(field('会員ランク'))).toBe(false)
  })
  it('会員ランク：読み込んだ段に無い時は、選び直しを求める', async () => {
    fx.tiers.mockImplementation(async () => ({ success: true, data: { tiers: [{ id: 'tier-9', name: 'ゴールド' }] } }))
    await show({ type: 'member_tier', value: 'tier-1' })
    expect(field('会員ランク').textContent).toContain('会員ランクは今は選べません')
    expect(invalid(field('会員ランク'))).toBe(true)
  })
})

it('ほかの種類だけ読み込めなかった時も、読めた候補に無い物は選び直しを求める', async () => {
  fx.fields.mockImplementation(async () => ({ success: false, error: 'network' }))
  fx.scenarios.mockImplementation(ok([{ id: 'sc-9', name: '冬のフォロー' }]))
  await show({ type: 'scenario_subscribed', value: 'sc-1' })
  expect(field('購読中のシナリオ').textContent).toContain('シナリオは今は選べません')
})

const multiCases = [
  { name: '条件のタグ', rule: { type: 'tag_all', value: ['tg-1'] }, noun: 'タグ', api: 'tags' as const, other: [{ id: 'tg-9', name: '常連' }] },
  { name: '条件の対応マーク', rule: { type: 'support_mark', value: { markIds: ['mk-1'], exclude: false } }, noun: '対応マーク', api: 'marks' as const, other: [{ id: 'mk-9', name: '要折り返し' }] },
]

describe('複数を選ぶ条件の札も、候補の読み込みの状態を分けて出す', () => {
  for (const c of multiCases) {
    it(`${c.name}：読み込み中は札に読み込み中と出し、選べないとは言わない`, async () => {
      fx[c.api].mockImplementation(never)
      await show(c.rule)
      expect(field(c.name).textContent).toContain('読み込み中')
      expect(field(c.name).textContent).not.toContain('現在は選べません')
    })
    it(`${c.name}：読み込めず候補も無い時は、札に読み込めなかったと出す`, async () => {
      fx[c.api].mockImplementation(async () => ({ success: false, error: 'network' }))
      await show(c.rule)
      expect(field(c.name).textContent).toContain(`${c.noun}を読み込めませんでした`)
    })
    it(`${c.name}：読み込んだ候補に無い時は、札に今は選べないと出す`, async () => {
      fx[c.api].mockImplementation(ok(c.other))
      await show(c.rule)
      expect(field(c.name).textContent).toContain(`${c.noun}は今は選べません`)
    })
  }
})

describe('会員ランクの候補はアカウントごと', () => {
  it('アカウントを選んでいない時は、読み込み中のまま止まらない', async () => {
    acct.id = null
    await show({ type: 'member_tier', value: 'tier-1' })
    expect(fx.tiers).not.toHaveBeenCalled()
    expect(field('会員ランク').textContent).not.toContain('読み込み中')
  })
  it('別のアカウントへ切り替えて読めなかった時、前のアカウントのランクを候補に残さない', async () => {
    fx.tiers.mockImplementation(async (id: string) => id === 'account-a'
      ? { success: true, data: { tiers: [{ id: 'tier-1', name: 'ゴールド' }] } }
      : { success: false, error: 'network' })
    const condition = { operator: 'AND', rules: [{ type: 'member_tier', value: 'tier-1' }], groups: [] } as unknown as SegmentCondition
    const view = render(<ConditionBuilder value={condition} onChange={() => undefined} showCount={false} />)
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
    expect(field('会員ランク').textContent).toContain('ゴールドの人')
    acct.id = 'account-b'
    view.rerender(<ConditionBuilder value={condition} onChange={() => undefined} showCount={false} />)
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
    expect(field('会員ランク').textContent).toContain('会員ランクを読み込めませんでした')
    fireEvent.click(field('会員ランク').querySelector('button')!)
    expect(screen.queryByText('ゴールドの人')).toBeNull()
  })
})
