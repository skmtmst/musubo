import { api } from '@/lib/api'
import { PRIORITY_MAX, type OrderedRule } from './order'

/** お店のルールの並びの、いちばん下になる値。すでにあるルールの順番は変えない。 */
export function bottomPriority(rules: readonly Pick<OrderedRule, 'priority' | 'lineAccountId'>[]): number {
  const values = rules.filter((rule) => rule.lineAccountId && Number.isFinite(rule.priority)).map((rule) => rule.priority)
  return values.length === 0 ? 0 : Math.min(PRIORITY_MAX, Math.max(...values) + 1)
}

const decided = new Map<string, number>()

/**
 * 新しく作るルールの順番を、作る直前の一覧から決める。
 * 送り直し（同じ作成の鍵）では初めに決めた値を返す。中身が変わると、1回目が届いていた時に別の作成と見なされるため。
 * 一覧を読めない時は順番を決められないので、作らずに知らせる。
 */
export async function readBottomPriority(accountId: string, createKey: string): Promise<number> {
  const known = decided.get(createKey)
  if (known !== undefined) return known
  const result = await api.autoReplies.list({ accountId })
  if (!result.success || !Array.isArray(result.data)) throw new Error('いまの順番を読めなかったため、保存していません。時間をおいて、もう一度お試しください。')
  const priority = bottomPriority(result.data)
  decided.set(createKey, priority)
  return priority
}

/** 作り終えた鍵の控えを捨てる。 */
export function forgetBottomPriority(createKey: string) { decided.delete(createKey) }
