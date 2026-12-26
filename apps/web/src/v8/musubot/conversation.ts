import type { Answer } from './answers/answer-types'
import { answerKey, answerTitle } from './answers/answer-types'
import { TOPICS, type Topic } from './answers/topics'

export type ChatAction =
  | { type: 'pick'; answer: Answer; others: Answer[] }
  | { type: 'solved' }
  | { type: 'unsolved'; answer: Answer; others: Answer[] }
  /** 見せた物の中に無い。`question` があれば、何の話かを聞く。 */
  | { type: 'none-of-these'; question?: string; shown: Answer[] }
  | { type: 'topic'; topic: Topic; question: string; shown: Answer[] }
  | { type: 'open-inquiry' }
  | { type: 'go'; href: string }

export interface ChatOption {
  label: string
  action: ChatAction
  primary?: boolean
}

export interface ChatMessage {
  id: number
  from: 'bot' | 'user'
  text?: string
  /** 問い合わせに書く時の言い方。画面の行を指した時の文字には、お客さまの名前が入ることがあるため。 */
  report?: string
  /** 写して使う文。 */
  copyable?: boolean
  answer?: Answer
  /** 選ぶ物の上に置く短い見出し。 */
  caption?: string
  options?: ChatOption[]
  /** 2つを横に並べる。 */
  pair?: boolean
}

export type NewMessage = Omit<ChatMessage, 'id'>

const SOLVED = { label: '解決した', action: { type: 'solved' } } as const
const UNSOLVED_LABEL = 'まだ解決しない'
const NONE_LABEL = 'どれもちがう'
/** 話の進め方のために押した物。聞いたことには数えない。 */
const MOVES = new Set([UNSOLVED_LABEL, NONE_LABEL, ...TOPICS.map((topic) => topic.label)])

/** 次の言葉が来たら、前の選ぶ物は片付ける（古い問いに後から答えられないようにする）。 */
export function addMessages(current: readonly ChatMessage[], added: readonly NewMessage[]): ChatMessage[] {
  const settled = current
    .filter((message) => message.text !== undefined || message.answer !== undefined)
    .map(({ id, from, text, report, copyable, answer }): ChatMessage => ({ id, from, text, report, copyable, answer }))
  let last = current.reduce((highest, message) => Math.max(highest, message.id), 0)
  return [...settled, ...added.map((message) => ({ ...message, id: (last += 1) }))]
}

export const pickOption = (answer: Answer, others: Answer[]): ChatOption => ({ label: answerTitle(answer), action: { type: 'pick', answer, others } })

/** 答えの後に続ける物。 */
export function answerMessages(answer: Answer, others: Answer[], elsewhere: { href: string; name: string } | null): NewMessage[] {
  const next: NewMessage[] = [{ from: 'bot', answer }]
  const options: ChatOption[] = [
    SOLVED,
    { label: 'まだ解決しない', action: { type: 'unsolved', answer, others } },
  ]
  if (elsewhere) next.push({ from: 'bot', options: [{ label: `「${elsewhere.name}」の画面を開く`, action: { type: 'go', href: elsewhere.href } }] })
  next.push({ from: 'bot', options, pair: true })
  return next
}

/** まだ見せていない近い回答。 */
export function remainingAnswers(answer: Answer, others: readonly Answer[]): Answer[] {
  const shown = answerKey(answer)
  return others.filter((other) => answerKey(other) !== shown).slice(0, 2)
}

export function chooseMessages(text: string, candidates: readonly Answer[], last: ChatOption): NewMessage[] {
  const options = candidates.map((candidate) => pickOption(candidate, candidates.filter((other) => other !== candidate)))
  return [{ from: 'bot', text, options: [...options, last] }]
}

/** 言葉だけでは決まらない時に、何の話かを選んでもらう。 */
export function topicMessages(text: string, question: string, shown: Answer[]): NewMessage[] {
  const topics = TOPICS.map((topic): ChatOption => ({ label: topic.label, action: { type: 'topic', topic, question, shown } }))
  return [{ from: 'bot', text, options: [...topics, { label: 'どれもちがう', action: { type: 'none-of-these', shown } }], pair: true }]
}

const SUBJECT_MAX = 100
const BODY_MAX = 4000

/** 問い合わせに書いておく内容。解決した話より後の、聞いたことと、見せた答えの題だけにする。 */
export function inquiryFrom(screenName: string, messages: readonly ChatMessage[]): { subject: string; body: string } {
  const solved = messages.findLastIndex((message) => message.from === 'user' && message.text === SOLVED.label)
  const asked: string[] = []
  const lines = messages.slice(solved + 1).flatMap((message) => {
    if (message.answer) return [`出た答え：${answerTitle(message.answer)}（解決せず）`]
    if (message.from === 'bot') return message.report ? [message.report] : []
    const words = message.report ?? message.text
    if (!words || MOVES.has(words)) return []
    asked.push(words)
    return [`聞いたこと：${words}`]
  })
  const body = [`開いていた画面：${screenName}`, ...lines].join('\n')
  return { subject: (asked.at(-1) ?? '使い方について').slice(0, SUBJECT_MAX), body: body.slice(0, BODY_MAX) }
}
