import type { AccountStyle } from '@line-crm/shared'
import type { QuestionAnswer } from './answer-types'

const pathOf = (href: string) => href.split(/[?#]/)[0]

function sharedDepth(screen: string, path: string): number {
  if (path === '/') return screen === '/' ? 1 : 0
  return screen === path || screen.startsWith(`${path}/`) ? path.split('/').length : 0
}

/** いまの画面の名前。その画面を案内先に持つ回答が多い名前を選ぶ。 */
export function featureOfScreen(rows: readonly QuestionAnswer[], screen: string): string | null {
  const votes = new Map<string, { depth: number; count: number }>()
  for (const row of rows) {
    if (!row.href) continue
    const depth = sharedDepth(screen, pathOf(row.href))
    if (depth === 0) continue
    const vote = votes.get(row.feature)
    if (!vote || depth > vote.depth) votes.set(row.feature, { depth, count: 1 })
    else if (depth === vote.depth) vote.count += 1
  }
  const [best] = [...votes].sort(([, a], [, b]) => b.depth - a.depth || b.count - a.count)
  return best?.[0] ?? null
}

/** 回答の案内先が、いまの画面と違うか。同じ画面でも、別のタブなら違うとみなす。 */
export function leadsElsewhere(row: QuestionAnswer, screen: string, search = ''): row is QuestionAnswer & { href: string } {
  if (!row.href) return false
  if (pathOf(row.href) !== screen) return true
  const wanted = new URLSearchParams(row.href.split('?')[1] ?? '')
  const current = new URLSearchParams(search)
  return [...wanted].some(([name, value]) => current.get(name) !== value)
}

/** 飲食店の型だけで使う画面と、飲食店の型では使わない画面。同じ「予約」でも、使う画面が型で違う。 */
const ONLY_RESTAURANT = new Set(['予約台帳', '座席・卓管理', '予約枠・休業日', 'メニュー管理', 'デリバリー受注', 'LINE来店フォロー'])
const NOT_RESTAURANT = new Set(['予約管理', '予約設定', '自分の勤務'])

/** その店の型では、ふだん使わない画面の回答か。型が分からない時は、どれも使うものとして扱う。 */
export function isForOtherStyle(feature: string, style: AccountStyle | null): boolean {
  if (style === null) return false
  return (style === 'restaurant' ? NOT_RESTAURANT : ONLY_RESTAURANT).has(feature)
}
