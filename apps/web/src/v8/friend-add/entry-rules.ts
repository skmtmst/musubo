import type { FriendAddRule, FriendAddRuleKind, FriendAddRuleOptions } from '@/lib/api'
import { formatDate, formatNumber } from '@/lib/format'
import { parseFriendConditionJson } from './editor-model'
import { conditionSummary, resendSuppressionText } from './text'

/*
 * ある入口から来た人に、どの決まりが動くか。
 * 送る側（Worker の loadPublishedFriendAddCandidates）と同じ順・同じ絞り方で、画面に見せるためだけに使う。
 * 同じ組み合わせ表（test-utils/entry-rule-cases.json）を、この関数と送る側の両方の試験が読む。
 */

export const ENTRY_KINDS: readonly FriendAddRuleKind[] = ['first_time', 'returning']
export const ENTRY_KIND_LABEL: Record<FriendAddRuleKind, string> = { first_time: 'はじめての人', returning: '戻ってきた人' }

/** 選ぶのに要る項目だけ。 */
type SelectableRule = Pick<FriendAddRule, 'id' | 'friendKind' | 'priority' | 'isFallback' | 'status'> & {
  definition: { routeIds: string[]; allRoutes?: boolean; activeFrom: string | null; activeUntil: string | null }
}

export type EntrySelection<T> = {
  /** 上から順に見て、条件が合う最初の1つだけが動く。期間の外の物も、期間が来れば動くので含める。 */
  routed: T[]
  /** どの決まりにも当てはまらない人の受け皿。 */
  fallback: T | null
  /** いま受け皿が動くか。期間内の決まりが1つでもあれば動かない。 */
  usesFallback: boolean
}

/** 日本時間の「今」。保存されている期間と同じ YYYY-MM-DDTHH:mm の形。 */
export function jstMinute(now: Date): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 16)
}

export function withinPeriod(rule: SelectableRule, now: Date): boolean {
  const minute = jstMinute(now)
  const { activeFrom, activeUntil } = rule.definition
  return (!activeFrom || activeFrom <= minute) && (!activeUntil || activeUntil >= minute)
}

/** entryId が null なら、入口が分からない人。 */
export function selectEntryRules<T extends SelectableRule>(rules: readonly T[], entryId: string | null, kind: FriendAddRuleKind, now = new Date()): EntrySelection<T> {
  const live = rules
    .filter((rule) => rule.friendKind === kind && rule.status === 'published')
    .sort((left, right) => left.priority - right.priority)
  const routed = live.filter((rule) => !rule.isFallback && (rule.definition.allRoutes === true || (entryId !== null && rule.definition.routeIds.includes(entryId))))
  return {
    routed,
    fallback: live.find((rule) => rule.isFallback) ?? null,
    usesFallback: !routed.some((rule) => withinPeriod(rule, now)),
  }
}

/** この入口の画面で見せる決まり。受け皿は動く時だけ入れる。 */
export function shownRules<T extends SelectableRule>(selection: EntrySelection<T>): T[] {
  return selection.usesFallback && selection.fallback ? [...selection.routed, selection.fallback] : selection.routed
}

const quoted = (value: string, limit = 24) => {
  const text = value.replace(/\s+/g, ' ').trim()
  return `「${text.length > limit ? `${text.slice(0, limit)}…` : text}」`
}

/** この決まりが動いた時に、メッセージとして届くもの。届かないなら null。 */
export function ruleMessage(rule: FriendAddRule): string | null {
  const { definition } = rule
  if (rule.friendKind === 'returning' && definition.returningMode === 'none') return null
  // 本文を書く形では、本文だけが届く。選んであるシナリオは始まらない。
  if (definition.messageType === 'text') return definition.messageText.trim() ? `あいさつ${quoted(definition.messageText)}` : null
  return definition.scenarioId ? `シナリオ「${rule.scenarioName ?? '名前を確認できません'}」` : null
}

export const ruleActionsText = (rule: FriendAddRule): string =>
  rule.definition.actions.length === 0 ? 'なし' : rule.definition.actions.map((action) => action.label || '内容を確認できません').join('・')

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']
export function ruleScheduleText(rule: FriendAddRule): string {
  const { activeFrom, activeUntil, weekdays, timeWindows } = rule.definition
  const day = (value: string) => formatDate(`${value.slice(0, 16)}:00+09:00`, { style: 'list', fallback: value })
  const parts: string[] = []
  if (activeFrom || activeUntil) parts.push(`${activeFrom ? day(activeFrom) : ''}〜${activeUntil ? day(activeUntil) : ''}`)
  if (weekdays && weekdays.length > 0 && weekdays.length < 7) parts.push([...weekdays].sort((a, b) => a - b).map((value) => WEEKDAYS[value]).join('・'))
  if (timeWindows && timeWindows.length > 0) parts.push(timeWindows.map((window) => `${window.start}〜${window.end}`).join('、'))
  return parts.length > 0 ? parts.join('・') : 'いつでも'
}

export function ruleConditionText(rule: FriendAddRule, tags: FriendAddRuleOptions['tags']): string {
  const raw = rule.definition.friendCondition ?? ''
  const parsed = parseFriendConditionJson(raw)
  if (raw.trim() && !parsed) return '条件を確認できません（いまは届きません）'
  return conditionSummary(parsed, tags).replace(/^友だち条件：/, '')
}

export const ruleResendText = (rule: FriendAddRule): string => resendSuppressionText(rule.definition.resendSuppressionHours)

/**
 * この入口に関わるのに、下書きか停止中でいまは動いていない決まり。
 * 有効な決まりを直して下書きに保存すると、有効にし直すまで前の中身も届かないので、隠さずに見せる。
 */
export const pausedRules = (rules: readonly FriendAddRule[], entryId: string | null, kind: FriendAddRuleKind): FriendAddRule[] =>
  rules.filter((rule) => rule.friendKind === kind && (rule.status === 'draft' || rule.status === 'stopped')
    && (rule.isFallback || rule.definition.allRoutes === true || (entryId !== null && rule.definition.routeIds.includes(entryId))))
    .sort((left, right) => left.priority - right.priority)

/** 同じ決まりを使っている、ほかの入口の名前。 */
export function sharedEntryNames(rule: FriendAddRule, entryId: string | null, routes: FriendAddRuleOptions['routes']): string[] {
  return rule.definition.routeIds.filter((id) => id !== entryId).map((id) => routes.find((route) => route.id === id)?.name ?? '名前を確認できない入口')
}

/** 変えるとどこまで効くか。この入口だけなら null。 */
export function sharedRuleNotice(rule: FriendAddRule, entryId: string | null, routes: FriendAddRuleOptions['routes']): string | null {
  if (rule.isFallback) return '入口が分からない人と、どの決まりにも当てはまらない入口の全部で使う設定です。変えると全部に効きます。'
  if (rule.definition.allRoutes === true) return 'どこから追加した人にも使う共通の設定です。変えると全部の入口に効きます。'
  const names = sharedEntryNames(rule, entryId, routes)
  if (names.length === 0) return null
  const shown = names.slice(0, 3).join('・')
  const rest = names.length > 3 ? `ほか${formatNumber(names.length - 3)}件` : ''
  return entryId === null
    ? `${shown}${rest}で使う設定です。変えると全部に効きます。`
    : `${shown}${rest}と同じ設定です。変えると全部に効きます。`
}

/** 決まりごとに値が違う時も、どれか1つに見せない。 */
export function combinedText(selections: Record<FriendAddRuleKind, EntrySelection<FriendAddRule>>, read: (rule: FriendAddRule) => string): string {
  const perKind = ENTRY_KINDS.map((kind) => {
    const values = [...new Set(shownRules(selections[kind]).map(read))]
    return { kind, text: values.length === 0 ? '決まりなし' : values.length === 1 ? values[0] : `決まりごとに違います（${formatNumber(values.length)}通り）` }
  })
  if (perKind[0].text === perKind[1].text) return perKind[0].text
  return perKind.map(({ kind, text }) => `${ENTRY_KIND_LABEL[kind]}：${text}`).join('／')
}

/** 共通・決まりから届くメッセージの1行。何も届かないことも隠さない。 */
export const entryMessageText = (selections: Record<FriendAddRuleKind, EntrySelection<FriendAddRule>>): string =>
  combinedText(selections, (rule) => ruleMessage(rule) ?? '届きません')

export const entrySelections = (rules: readonly FriendAddRule[], entryId: string | null, now = new Date()): Record<FriendAddRuleKind, EntrySelection<FriendAddRule>> => ({
  first_time: selectEntryRules(rules, entryId, 'first_time', now),
  returning: selectEntryRules(rules, entryId, 'returning', now),
})

/** 共通だけを使っているか（この入口を選んだ決まりが1つも無い）。 */
export const usesOnlyCommon = (selections: Record<FriendAddRuleKind, EntrySelection<FriendAddRule>>): boolean =>
  ENTRY_KINDS.every((kind) => selections[kind].routed.every((rule) => rule.definition.allRoutes === true))

/** 有効な決まりが1つも無い時に、送る側がすること。 */
export const NO_RULE_DELIVERY = '友だち追加がきっかけの有効なシナリオ（動く決まりが無いため）'

export type EntryOwnDelivery = { message?: string | null; scenario?: string | null; coupon?: boolean }

/** 届く順に並べる（共通・決まり → この入口のメッセージ → シナリオ → クーポン）。共通と入口の両方がある時は、両方届くと書く。 */
export function deliveryLines(selections: Record<FriendAddRuleKind, EntrySelection<FriendAddRule>> | null, runsCommon: boolean, own: EntryOwnDelivery): string[] {
  const ownParts = [own.message ? `最初のメッセージ「${own.message}」` : null, own.scenario ? `シナリオ「${own.scenario}」` : null, own.coupon ? 'クーポン' : null].filter((part): part is string => part !== null)
  const lines = ENTRY_KINDS.map((kind) => {
    const rules = selections && runsCommon ? shownRules(selections[kind]) : []
    const messages = [...new Set(rules.map((rule) => ruleMessage(rule) ?? '届きません'))]
    const common = !selections && runsCommon ? '共通のあいさつ・シナリオ（中身は確認できません）'
      : selections && runsCommon && rules.length === 0 ? NO_RULE_DELIVERY
      : messages.length === 0 || (messages.length === 1 && messages[0] === '届きません') ? null
        : messages.length === 1 ? messages[0] : `決まりに合った${messages.filter((text) => text !== '届きません').join('か')}`
    const parts = [...(common ? [common] : []), ...ownParts]
    return { kind, text: parts.length === 0 ? '何も届きません' : `${parts.join(' → ')}${common && ownParts.length > 0 ? '（共通と、この入口の両方が届きます）' : ''}` }
  })
  return lines[0].text === lines[1].text ? [`来た人に届くもの：${lines[0].text}`] : lines.map(({ kind, text }) => `${ENTRY_KIND_LABEL[kind]}に届くもの：${text}`)
}
