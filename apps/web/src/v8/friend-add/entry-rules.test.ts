/* 画面に出す「来た人に届くもの」が、送る側と同じ結果になる。表は Worker の試験（entry-rule-deliveries）と共通。 */
import { describe, expect, it } from 'vitest'
import type { FriendAddRule, FriendAddRuleKind } from '@/lib/api'
import cases from '@/test-utils/entry-rule-cases.json'
import { NO_RULE_DELIVERY, deliveryLines, entrySelections, pausedRules, selectEntryRules, sharedRuleNotice, shownRules, withinPeriod } from './entry-rules'

type Case = Omit<(typeof cases)[number], 'kind'> & { kind: FriendAddRuleKind }
const toRule = (rule: Case['rules'][number]): FriendAddRule => ({
  id: rule.id, accountId: 'account-1', friendKind: rule.kind, name: rule.id, folderName: null, priority: rule.priority,
  isFallback: rule.fallback, status: rule.status, version: 1, routeNames: [], scenarioName: null,
  definition: {
    routeIds: rule.routeIds, allRoutes: rule.allRoutes, scenarioId: null, messageType: rule.text ? 'text' : 'scenario', messageText: rule.text ?? '',
    timing: 'immediate', actions: [], friendCondition: '', activeFrom: rule.activeFrom, activeUntil: rule.activeUntil,
    weekdays: [], timeWindows: [], resendSuppressionHours: null, ...(rule.kind === 'returning' ? { returningMode: 'same' } : {}),
  },
} as unknown as FriendAddRule)
const all = cases as unknown as Case[]

describe('送る側と同じ組み合わせ表', () => {
  it.each(all)('$name：動く決まりが同じ', (item) => {
    const selection = selectEntryRules(item.rules.map(toRule), item.entry, item.kind)
    const winner = selection.routed.find((rule) => withinPeriod(rule, new Date())) ?? (selection.usesFallback ? selection.fallback : null)
    expect(item.runsCommon && !item.stopped ? winner?.id ?? null : null).toBe(item.expected.rule)
  })

  // 受付を止めた入口は、詳細が「何も届きません」を別に出す。
  it.each(all.filter((item) => !item.stopped))('$name：届くものの文が、実際に届いた物と順番を言い当てる', (item) => {
    const lines = deliveryLines(entrySelections(item.rules.map(toRule), item.entry), item.runsCommon, { message: item.ownMessage, scenario: item.ownScenario })
    const line = lines.length === 1 ? lines[0] : lines[item.kind === 'first_time' ? 0 : 1]
    if (item.expected.sent.length === 0) {
      expect(line).toContain('何も届きません')
      return
    }
    const places = item.expected.sent.map((text) => line.indexOf(text === '友だち追加のシナリオ1通目' ? NO_RULE_DELIVERY : text))
    expect(places.every((place) => place >= 0), line).toBe(true)
    expect([...places].sort((left, right) => left - right)).toEqual(places)
    expect(line.includes('両方が届きます')).toBe(item.expected.rule !== null && item.expected.sent.length > 1)
  })
})

const rule = (id: string, next: Partial<Case['rules'][number]> = {}) => toRule({
  id, kind: 'first_time', status: 'published', priority: 1, fallback: false, allRoutes: false, routeIds: ['insta'], text: id, activeFrom: null, activeUntil: null, ...next,
} as Case['rules'][number])

describe('いまは動いていない決まり', () => {
  it('この入口・共通・受け皿の下書きと停止中だけを拾い、ほかの入口と有効な物は混ぜない', () => {
    const rules = [rule('有効'), rule('下書き', { status: 'draft', priority: 3 }), rule('共通の停止中', { status: 'stopped', allRoutes: true, routeIds: [], priority: 2 }),
      rule('受け皿の下書き', { status: 'draft', fallback: true, routeIds: [], priority: 9999 }), rule('ほかの入口', { status: 'draft', routeIds: ['poster'] }), rule('戻ってきた人', { status: 'draft', kind: 'returning' })]
    expect(pausedRules(rules, 'insta', 'first_time').map((item) => item.id)).toEqual(['共通の停止中', '下書き', '受け皿の下書き'])
    expect(pausedRules(rules, null, 'first_time').map((item) => item.id)).toEqual(['共通の停止中', '受け皿の下書き'])
  })
})

describe('変えるとどこまで効くか', () => {
  const routes = ['insta', 'poster', 'flyer', 'card', 'mail'].map((id) => ({ id, name: `${id}の入口`, kind: 'QR' })) as never
  it.each([
    ['この入口だけ', rule('a'), null],
    ['ほかの入口と共有', rule('a', { routeIds: ['insta', 'poster'] }), 'posterの入口と同じ設定です。変えると全部に効きます。'],
    ['多くの入口と共有', rule('a', { routeIds: ['insta', 'poster', 'flyer', 'card', 'mail'] }), 'posterの入口・flyerの入口・cardの入口ほか1件と同じ設定です。変えると全部に効きます。'],
    ['共通', rule('a', { allRoutes: true, routeIds: [] }), 'どこから追加した人にも使う共通の設定です。変えると全部の入口に効きます。'],
  ])('%s', (_name, item, text) => {
    expect(sharedRuleNotice(item, 'insta', routes)).toBe(text)
  })
  it('受け皿は、動く時だけ並べる', () => {
    const fallback = rule('受け皿', { fallback: true, routeIds: [], priority: 9999 })
    expect(shownRules(selectEntryRules([rule('a'), fallback], 'insta', 'first_time')).map((item) => item.id)).toEqual(['a'])
    expect(shownRules(selectEntryRules([rule('a'), fallback], 'poster', 'first_time')).map((item) => item.id)).toEqual(['受け皿'])
  })
})
