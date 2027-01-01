/*
 * 監査 WEB033：すぐ送るテンプレートだけを設定した経路を「動きが未設定」と数えない。
 */
import { describe, expect, it } from 'vitest'
import type { EntryRoute } from '@line-crm/shared'
import { buildRows, deliveredLines, deliveredTo, isUnconfigured, matchesFilter, routeStatus } from './rows'

const route = (overrides: Partial<EntryRoute>): EntryRoute => ({
  id: 'er-1', refCode: 'r1', genre: null, name: '経路', tagId: null, scenarioId: null,
  redirectUrl: null, poolId: null, introTemplateId: null, runAccountFriendAddScenarios: true, isActive: true,
  stoppedAt: null, stoppedReason: null, createdAt: '', updatedAt: '',
  ...overrides,
} as EntryRoute)

describe('流入経路の「動き」（WEB033）', () => {
  it('テンプレートだけの経路は未設定ではなく、最初のメッセージの名前を出す', () => {
    const [row] = buildRows([route({ introTemplateId: 'tpl-1' })], [], null)
    expect(isUnconfigured(row)).toBe(false)
    expect(deliveredLines(row, { template: 'ようこそ' }, null)).toEqual(['最初のメッセージ：ようこそ・共通', '付けるタグ：未設定'])
    expect(deliveredTo(row, null)).toBe('全員')
  })

  it('付けるタグの名前を2行目に出し、未設定と、名前を確かめられない時を区別する', () => {
    const [row] = buildRows([route({ tagId: 'tag-1' })], [], null)
    expect(deliveredLines(row, { tag: '来店あり' }, null)[1]).toBe('付けるタグ：来店あり')
    expect(deliveredLines(row, {}, null)[1]).toBe('付けるタグ：名前を確認できません')
    const [stopped] = buildRows([route({ tagId: 'tag-1', isActive: false })], [], null)
    expect(deliveredLines(stopped, { tag: '来店あり' }, null)).toEqual(['停止中（何も届きません）', '付けるタグ：来店あり'])
  })

  it('停止中の経路は、共通が動く設定でも届く物を並べない', () => {
    const [row] = buildRows([route({ isActive: false, introTemplateId: 'm1' })], [], null)
    expect(deliveredLines(row, { template: 'ようこそ' }, { ownRuleNames: [], actions: ['タグを付ける'], reaches: ['first_time'] }))
      .toEqual(['停止中（何も届きません）', '付けるタグ：未設定'])
    expect(deliveredTo(row, null)).toBeNull()
  })

  it('何も無い経路は今までどおり未設定（対照）', () => {
    const [row] = buildRows([route({})], [], null)
    expect(isUnconfigured(row)).toBe(true)
    expect(deliveredLines(row, {}, null)).toEqual(['共通と同じ', '付けるタグ：未設定'])
  })
})

it('集計を取得できたとき、記録のない経路は0人として絞り込む', () => {
  const [zero] = buildRows([route({})], [], { routes: [], totalFriends: 0, friendsWithRef: 0, friendsWithoutRef: 0 })
  expect(zero.stats).toBeUndefined()
  expect(matchesFilter(zero, 'no-friends', true)).toBe(true)
  expect(matchesFilter(zero, 'has-friends', true)).toBe(false)
})

it('集計を取得できない経路は追加ありにも追加なしにも含めない', () => {
  const [unknown] = buildRows([route({})], [], null)
  expect(matchesFilter(unknown, 'no-friends', false)).toBe(false)
  expect(matchesFilter(unknown, 'has-friends', false)).toBe(false)
  const stale = { ...unknown, stats: { refCode: 'r1', name: null, friendCount: 3, clickCount: 0, latestAt: null } }
  expect(matchesFilter(stale, 'has-friends', false)).toBe(false)
  expect(matchesFilter(stale, 'has-friends', true)).toBe(true)
  expect(matchesFilter(stale, 'no-friends', true)).toBe(false)
})


it('「届くもの」の最初のメッセージは、保存先が返した名前で出す', () => {
  const [named, unknown] = buildRows([route({ introTemplateId: 'm1', introTemplateName: 'ようこそ' }), route({ id: 'er-2', refCode: 'r2', introTemplateId: 'm2', introTemplateName: null })], [], null)
  expect(deliveredLines(named, { template: named.introTemplateName ?? undefined }, null)[0]).toContain('最初のメッセージ：ようこそ')
  expect(deliveredLines(unknown, { template: unknown.introTemplateName ?? undefined }, null)[0]).toContain('最初のメッセージ：名前を確認できません')
})

describe('受付と計測の状態表示', () => {
  it('計測記録のない有効経路は受付中、停止経路は停止中になる', () => {
    const [active, stopped] = buildRows([route({}), route({ id: 'er-2', refCode: 'r2', isActive: false })], [], null)
    expect(routeStatus(active)).toBe('active')
    expect(routeStatus(stopped)).toBe('stopped')
  })

  it('実績のある経路と未登録REFは受付中と混同しない', () => {
    const [active] = buildRows([route({})], [], null)
    expect(routeStatus({ ...active, stats: { refCode: 'r1', name: null, friendCount: 1, clickCount: 1, latestAt: null } })).toBe('measured')
    expect(routeStatus({ ...active, source: 'orphan', isActive: null })).toBe('unregistered')
    expect(routeStatus({ ...active, isActive: null })).toBeNull()
  })
})
