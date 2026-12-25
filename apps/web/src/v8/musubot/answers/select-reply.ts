import type { Answer, ButtonAnswer, QuestionAnswer } from './answer-types'
import { findNamedButtons } from './button-match'
import { decideFrom, type AnswerFinder } from './finder'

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
}

/** 用意した回答の中から返事を1つ決める。無ければ作らずに「無い」と返す。 */
export function selectReply(question: string, { finder, buttons, feature }: ReplyContext): Reply {
  const found = finder.find(question, feature)
  const near = found.slice(0, 3).map((hit) => asQuestion(hit.answer))
  const named = findNamedButtons(buttons, question)
  if (named.length === 1) return { type: 'answer', answer: asButton(named[0]), others: near.slice(0, 2) }
  if (named.length > 1) return { type: 'choose', candidates: named.slice(0, 3).map(asButton) }
  const decision = decideFrom(found)
  if (decision === 'none') return { type: 'none' }
  if (decision === 'choose') return { type: 'choose', candidates: near }
  return { type: 'answer', answer: near[0], others: near.slice(1) }
}
