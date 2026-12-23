import type { FriendAddRuleConflictData } from '@/lib/api'

/** 自分の設定に関わる重なりだけを、どちらが先に送られるかが分かる文にする。 */
export function overlapNotesFor(data: FriendAddRuleConflictData, ruleId: string | null): string[] {
  if (!ruleId) return []
  const byId = new Map(data.rules.map((item) => [item.id, item]))
  const own = byId.get(ruleId)
  return data.conflicts
    .filter((item) => item.ruleIds.length === 0 || item.ruleIds.includes(ruleId))
    .map((item) => {
      const other = byId.get(item.ruleIds.find((id) => id !== ruleId) ?? '')
      if (!own || !other) return item.message
      const otherLabel = `「${other.name}」（${other.priority}番目）`
      if (item.code === 'same_route' && own.priority !== other.priority) {
        return own.priority < other.priority
          ? `${otherLabel}と対象が重なります。重なった人には、順番が小さいこの設定だけが送られます。`
          : `${otherLabel}と対象が重なります。重なった人には、順番が小さい「${other.name}」だけが送られ、この設定は送られません。`
      }
      return `${otherLabel}：${item.message}`
    })
}

/** 有効にできるか。重なりは知らせるだけで止めない（公開の画面と同じ）。 */
export function canEnableRule(input: {
  ruleId: string | null
  canEdit: boolean
  testOk: boolean
  validateChecks: Array<{ status: string }> | null
  overlapNotes: string[]
  busy: boolean
}): boolean {
  const checksOk = input.validateChecks === null || input.validateChecks.every((check) => check.status === 'passed')
  return Boolean(input.ruleId && input.canEdit && input.testOk && checksOk && !input.busy)
}
