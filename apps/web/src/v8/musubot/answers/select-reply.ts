import type { AccountStyle } from '@line-crm/shared'
import type { Answer, ButtonAnswer, QuestionAnswer } from './answer-types'
import { findNamedButtons } from './button-match'
import { decideFrom, type AnswerFinder } from './finder'
import { readMeanings } from './meanings'
import { isAbout, type Topic } from './topics'
import { namesNothing } from './words'

export type Reply =
  | { type: 'answer'; answer: Answer; others: Answer[] }
  | { type: 'choose'; candidates: Answer[] }
  | { type: 'none' }

const asQuestion = (item: QuestionAnswer): Answer => ({ kind: 'question', item })
const asButton = (item: ButtonAnswer): Answer => ({ kind: 'button', item })

export interface ReplyContext {
  finder: AnswerFinder
  /** いま開いている画面のボタン。 */
  buttons: readonly ButtonAnswer[]
  feature: string | null
  /** その店の型。分からなければ渡さない。 */
  style?: AccountStyle | null
}

/** それだけでは、どの回答の話かを決められない印。 */
const LOOSE_ACTS: ReadonlySet<string> = new Set(['できない', '違い', '意味', '見る'])

/** 話の印も、はっきりした動きの印も無く、ぼかした言葉だけの文か。 */
function asksNothing(question: string): boolean {
  if (!namesNothing(question)) return false
  const { things, acts } = readMeanings(question)
  return things.size === 0 && [...acts].every((act) => LOOSE_ACTS.has(act))
}

/** 用意した回答の中から返事を1つ決める。無ければ作らずに「無い」と返す。 */
export function selectReply(question: string, { finder, buttons, feature, style = null }: ReplyContext): Reply {
  const found = finder.find(question, feature, style)
  const near = found.slice(0, 3).map((hit) => asQuestion(hit.answer))
  const named = findNamedButtons(buttons, question)
  if (named.length === 1) return { type: 'answer', answer: asButton(named[0]), others: near.slice(0, 2) }
  if (named.length > 1) return { type: 'choose', candidates: named.slice(0, 3).map(asButton) }
  // 何の話かを表す言葉が無い時は、近い文字だけで答えを決めず、何の話かを聞く。
  if (!found[0]?.same && asksNothing(question)) return { type: 'none' }
  const decision = decideFrom(found)
  if (decision === 'none') return { type: 'none' }
  if (decision === 'choose') return { type: 'choose', candidates: near }
  return { type: 'answer', answer: near[0], others: near.slice(1) }
}

/** 話のまとまりを選んでもらった後に見せる数。 */
const ABOUT_LIMIT = 5

/** 選んだ話の中で、質問に近い順の回答。もう見せた物は出さない。 */
export function answersAbout(topic: Topic, question: string, { finder, feature, style = null }: Omit<ReplyContext, 'buttons'>, shown: readonly Answer[]): Answer[] {
  const seen = new Set(shown.map((answer) => answer.item.id))
  return finder.find(question, feature, style, Infinity)
    .filter(({ answer }) => isAbout(topic, answer) && !seen.has(answer.id))
    .slice(0, ABOUT_LIMIT)
    .map((hit) => asQuestion(hit.answer))
}
