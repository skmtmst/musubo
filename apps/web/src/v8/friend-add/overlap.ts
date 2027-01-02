import type { FriendAddRuleConflictData } from '@/lib/api'

/** 自分の設定に関わる重なりだけを、どちらが先に送られるかが分かる文にする。 */
export function overlapNotesFor(data: FriendAddRuleConflictData, ruleId: string | null): string[] {
  if (!ruleId) return []
  const byId = new Map(data.rules.map((item) => [item.id, item]))
  const own = byId.get(ruleId)
  return data.conflicts
    // 曜日や時間帯が同じだけでは重ならない。同じ人が当てはまる時だけを知らせる。
    .filter((item) => item.code === 'same_route' && (item.ruleIds.length === 0 || item.ruleIds.includes(ruleId)))
    .map((item) => {
      const other = byId.get(item.ruleIds.find((id) => id !== ruleId) ?? '')
      if (!own || !other) return item.message
      const otherLabel = `「${other.name}」（${other.priority}番目）`
      if (own.priority !== other.priority) {
        return own.priority < other.priority
          ? `${otherLabel}と対象が重なります。重なった人には、順番が小さいこの設定だけが送られます。`
          : `${otherLabel}と対象が重なります。重なった人には、順番が小さい「${other.name}」だけが送られ、この設定は送られません。`
      }
      return `${otherLabel}：${item.message}`
    })
}
