import type { AccountStyle } from '@line-crm/shared'
import type { QuestionAnswer } from './answer-types'
import { readMeanings } from './meanings'
import { isForOtherStyle } from './screen-feature'
import { WORD_BREAK, plainWords, searchWords } from './words'

export interface FoundAnswer {
  answer: QuestionAnswer
  score: number
  /** 用意した質問や言いかえと、同じ言葉で聞かれた。 */
  same: boolean
  /** いま開いている画面の回答。 */
  here: boolean
  /** その言葉だけで、どの画面の話かが決まる。いまの画面の話か、質問の題そのものか、画面の名前が入っている時。 */
  clear: boolean
}

/** これより低い点は、候補にも出さず「分からない」と言う。 */
const LOWEST_SCORE = 0.35
/** 言い切ってよい近さと、2番目との差。ここに届かない時は、選んでもらう。 */
const SURE_SCORE = 0.75
const SURE_LEAD = 1.3

/** 意味の印は、同じ文字が並ぶことより強い手がかりになる。 */
const THING_WEIGHT = 3
const ACT_WEIGHT = 1.8
/** 質問の題・答えの文に出てくる言葉の重み。言いかえは 1。 */
const TITLE_WEIGHT = 3
const ANSWER_WEIGHT = 1.2
/** 同じ手がかりが何度も出る時の伸びの抑えと、言いかえの多い回答が得をしすぎないための割り引き。 */
const REPEAT_LIMIT = 1
const LENGTH_SHARE = 0.6
/** 統括の話だと分からない質問では、店の回答を先にする。 */
const HEAD_OFFICE_SHARE = 0.9
/** その店の型で使わない画面の回答は、後ろへ回す。 */
const OTHER_STYLE_SHARE = 0.75
const HERE_BONUS = 0.15

type Clues = Map<string, number>

/** 文から手がかり（漢字1文字・2文字の並び・意味の印）を取り出す。 */
function cluesOf(text: string): Clues {
  const clues: Clues = new Map()
  for (const part of searchWords(text).split(WORD_BREAK)) {
    for (let start = 0; start < part.length; start += 1) {
      const letter = part[start]
      if (/[一-龠a-z0-9]/.test(letter)) clues.set(letter, (clues.get(letter) ?? 0) + 1)
      if (start + 2 <= part.length) {
        const pair = part.slice(start, start + 2)
        clues.set(pair, (clues.get(pair) ?? 0) + 1)
      }
    }
  }
  const { things, acts } = readMeanings(text)
  for (const thing of things) clues.set(`話:${thing}`, THING_WEIGHT)
  for (const act of acts) clues.set(`事:${act}`, ACT_WEIGHT)
  return clues
}

const atMostTwice = (clue: string, count: number) => clue[1] === ':' ? count : Math.min(count, 2)

/**
 * 質問に近い回答を選ぶ。文章は作らず、用意した回答だけを返す。
 * めずらしい手がかりが重なるほど高い点にする。回答は数百件なので、開いた時に1度だけ索引を作る。
 */
export class AnswerFinder {
  /** 手がかり → それが出てくる回答と、その強さ。 */
  private readonly index = new Map<string, Array<{ row: number; strength: number }>>()
  private readonly featureWords: string[]
  private readonly askedWords: Array<Set<string>>

  constructor(private readonly rows: readonly QuestionAnswer[]) {
    const totals = rows.map((row) => {
      const total: Clues = new Map()
      const add = (text: string, weight: number) => {
        for (const [clue, count] of cluesOf(text)) total.set(clue, (total.get(clue) ?? 0) + atMostTwice(clue, count) * weight)
      }
      add(row.question, TITLE_WEIGHT)
      for (const text of row.alternatives) add(text, 1)
      add(row.feature, 1)
      add(row.answer, ANSWER_WEIGHT)
      return total
    })
    const lengths = totals.map((total) => [...total.values()].reduce((sum, count) => sum + count, 0))
    const usual = lengths.reduce((sum, length) => sum + length, 0) / Math.max(1, lengths.length)
    totals.forEach((total, row) => {
      const limit = REPEAT_LIMIT * (1 - LENGTH_SHARE + (LENGTH_SHARE * lengths[row]) / usual)
      for (const [clue, count] of total) {
        const entry = this.index.get(clue) ?? []
        entry.push({ row, strength: (count * (REPEAT_LIMIT + 1)) / (count + limit) })
        this.index.set(clue, entry)
      }
    })
    this.askedWords = rows.map((row) => new Set([row.question, ...row.alternatives].map(plainWords)))
    this.featureWords = rows.map((row) => plainWords(row.feature.replace('統括：', '')))
  }

  private rarity(clue: string): number {
    const seen = this.index.get(clue)?.length ?? 0
    return Math.log(1 + (this.rows.length - seen + 0.5) / (seen + 0.5))
  }

  /** 近い順。`feature` は、いま開いている画面の名前。`style` は、その店の型（分からなければ null）。 */
  find(question: string, feature: string | null, style: AccountStyle | null = null, limit = 6): FoundAnswer[] {
    const plain = plainWords(question)
    const scores = new Float64Array(this.rows.length)
    let full = 0
    for (const [clue, count] of cluesOf(question)) {
      const worth = this.rarity(clue) * atMostTwice(clue, count)
      full += worth
      for (const { row, strength } of this.index.get(clue) ?? []) scores[row] += worth * strength
    }
    const asksHeadOffice = /統括|本部|全店|各店|店舗|どの店/.test(question)
    return this.rows
      .map((answer, position) => {
        const words = this.featureWords[position]
        const otherStyle = isForOtherStyle(answer.feature, style)
        const same = !otherStyle && this.askedWords[position].has(plain)
        const here = feature !== null && answer.feature === feature
        const clear = same && (here || plain === plainWords(answer.question) || (words.length > 1 && plain.includes(words)))
        let score = full > 0 ? scores[position] / full : 0
        if (answer.feature.startsWith('統括') && !asksHeadOffice) score *= HEAD_OFFICE_SHARE
        if (otherStyle) score *= OTHER_STYLE_SHARE
        if (here) score += HERE_BONUS
        return { answer, score, same, here, clear }
      })
      .sort((a, b) => Number(b.same) - Number(a.same) || Number(b.here && b.same) - Number(a.here && a.same) || Number(b.clear) - Number(a.clear) || b.score - a.score)
      .slice(0, limit)
  }
}

export type FinderDecision = 'answer' | 'choose' | 'none'

/**
 * 答える・候補を見せて選んでもらう・分からないと言う、のどれにするか。
 * 用意した質問と同じ言葉の時と、とても近くて2番目と差がある時だけ言い切る。
 * 同じ言葉でも、どの画面の話か決まらない時は、選んでもらう。
 */
export function decideFrom(found: readonly FoundAnswer[]): FinderDecision {
  const [first, second] = found
  if (!first || (!first.same && first.score < LOWEST_SCORE)) return 'none'
  if (second?.same) return first.clear && first.here && !second.here ? 'answer' : 'choose'
  if (first.clear) return 'answer'
  return first.score >= SURE_SCORE && first.score >= (second?.score ?? 0) * SURE_LEAD ? 'answer' : 'choose'
}
