import type { QuestionAnswer } from './answer-types'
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
const LOWEST_SCORE = 0.15
const GRAM_WEIGHTS = new Map([[2, 1], [3, 1.5], [4, 1.7]])

interface Phrase {
  row: number
  weight: number
  grams: Map<string, number>
  norm: number
}

function gramsOf(words: string): Map<string, number> {
  const grams = new Map<string, number>()
  const add = (gram: string, weight: number) => grams.set(gram, (grams.get(gram) ?? 0) + weight)
  for (const part of words.split(WORD_BREAK)) {
    for (const [size, weight] of GRAM_WEIGHTS) {
      for (let start = 0; start + size <= part.length; start += 1) add(part.slice(start, start + size), weight)
    }
    if (part.length === 1) add(part, 1)
  }
  return grams
}

const damp = (count: number) => 1 + Math.log(count)

/**
 * 質問に近い回答を、言葉の似かたで選ぶ。文章は作らず、用意した回答だけを返す。
 * 回答は数百件なので、開いた時に1度だけ索引を作る。
 */
export class AnswerFinder {
  private readonly phrases: Phrase[] = []
  private readonly rarity: (gram: string) => number
  private readonly index = new Map<string, Array<{ phrase: number; value: number }>>()
  private readonly featureWords: string[]
  private readonly askedWords: Array<Set<string>>

  constructor(private readonly rows: readonly QuestionAnswer[]) {
    rows.forEach((row, position) => {
      const asked = [row.question, ...row.alternatives]
      const add = (text: string, weight: number) => this.phrases.push({ row: position, weight, grams: gramsOf(searchWords(text)), norm: 1 })
      for (const text of asked) add(text, 1)
      add(row.feature + asked.join(WORD_BREAK), 0.8)
      add(row.feature + row.question + row.answer, 0.62)
    })
    const seen = new Map<string, number>()
    for (const phrase of this.phrases) for (const gram of phrase.grams.keys()) seen.set(gram, (seen.get(gram) ?? 0) + 1)
    const total = this.phrases.length
    this.rarity = (gram) => Math.log(1 + total / (seen.get(gram) ?? 0.4))
    this.phrases.forEach((phrase, position) => {
      let sum = 0
      for (const [gram, count] of phrase.grams) sum += (damp(count) * this.rarity(gram)) ** 2
      phrase.norm = Math.sqrt(sum) || 1
      for (const [gram, count] of phrase.grams) {
        const entry = this.index.get(gram) ?? []
        entry.push({ phrase: position, value: (damp(count) * this.rarity(gram)) / phrase.norm })
        this.index.set(gram, entry)
      }
    })
    this.askedWords = rows.map((row) => new Set([row.question, ...row.alternatives].map(plainWords)))
    this.featureWords = rows.map((row) => plainWords(row.feature.replace('統括：', '')))
  }

  /** 近い順。`feature` は、いま開いている画面の名前。 */
  find(question: string, feature: string | null, limit = 6): FoundAnswer[] {
    const plain = plainWords(question)
    const wanted = gramsOf(searchWords(question))
    const hits = new Float64Array(this.phrases.length)
    let sum = 0
    for (const [gram, count] of wanted) {
      const value = damp(count) * this.rarity(gram)
      sum += value * value
      for (const entry of this.index.get(gram) ?? []) hits[entry.phrase] += value * entry.value
    }
    const norm = Math.sqrt(sum) || 1
    const best = new Map<number, { top: number; all: number }>()
    hits.forEach((hit, position) => {
      if (!hit) return
      const phrase = this.phrases[position]
      const value = (hit / norm) * phrase.weight
      const current = best.get(phrase.row) ?? { top: 0, all: 0 }
      best.set(phrase.row, { top: Math.max(current.top, value), all: current.all + value })
    })
    const asksHeadOffice = /統括|本部|全店|各店|店舗/.test(question)
    return [...best]
      .map(([position, { top, all }]) => {
        const answer = this.rows[position]
        const words = this.featureWords[position]
        let score = top * 0.8 + Math.min(0.35, all * 0.11)
        if (words.length > 1 && plain.includes(words)) score += 0.1
        if (answer.feature.startsWith('統括') && !asksHeadOffice) score -= 0.06
        if (feature && answer.feature === feature) score += 0.1
        const same = this.askedWords[position].has(plain)
        const here = feature !== null && answer.feature === feature
        const clear = same && (here || plain === plainWords(answer.question) || (words.length > 1 && plain.includes(words)))
        return { answer, score, same, here, clear }
      })
      .sort((a, b) => Number(b.same) - Number(a.same) || Number(b.here) - Number(a.here) || Number(b.clear) - Number(a.clear) || b.score - a.score)
      .slice(0, limit)
  }
}

export type FinderDecision = 'answer' | 'choose' | 'none'

/**
 * 答える・候補を見せて選んでもらう・分からないと言う、のどれにするか。
 * 言葉の近さだけでは取り違えるので、用意した質問と同じ言葉の時しか言い切らない。
 * 同じ言葉でも、どの画面の話か決まらない時は、選んでもらう。
 */
export function decideFrom(found: readonly FoundAnswer[]): FinderDecision {
  const [first, second] = found
  if (!first || (!first.same && first.score < LOWEST_SCORE)) return 'none'
  return first.clear && (!second?.same || (first.here && !second.here)) ? 'answer' : 'choose'
}
