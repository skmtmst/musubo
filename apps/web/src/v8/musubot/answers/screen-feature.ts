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

/** 回答の案内先が、いまの画面と違うか。 */
export function leadsElsewhere(row: QuestionAnswer, screen: string): row is QuestionAnswer & { href: string } {
  return Boolean(row.href) && pathOf(row.href as string) !== screen
}
