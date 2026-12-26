/**
 * 質問が「何の話で、何をしたいのか」を読み取る。
 * お店の人の言葉と画面の言葉が違っても、同じ意味なら同じ印になる。
 */
import spokenWords from './data/spoken-words.json'
import { plainWords } from './words'

type Rule = readonly [meaning: string, words: string]

/** 何の話か。上から順に当て、`!` の付いた印は、当たった言葉をほかの印に使わせない。 */
const THINGS = spokenWords.things as unknown as readonly Rule[]

/** 何をしたいか・何に困っているか。 */
const ACTS = spokenWords.acts as unknown as readonly Rule[]

interface Meaning { name: string; pattern: RegExp; act: boolean; only: boolean }

const compile = (rules: readonly Rule[], act: boolean): Meaning[] => rules.map(([name, words]) => ({
  name: name.replace('!', ''),
  only: name.endsWith('!'),
  act,
  pattern: new RegExp(toPlainPattern(words), 'g'),
}))

/** 読みやすさのため辞書は画面の書き方で持ち、当てる時だけ、かなと大小をそろえる。 */
function toPlainPattern(words: string): string {
  return words.replace(/[^()|?!<>=:{}.,+*\d[\]\\-]+/g, (part) => plainWords(part))
}

const MEANINGS = [...compile(THINGS, false), ...compile(ACTS, true)]

export interface Read {
  things: Set<string>
  acts: Set<string>
}

/** 記号とかなをそろえた文から、意味の印を取り出す。 */
export function readMeanings(text: string): Read {
  let rest = plainWords(text)
  const whole = rest
  const read: Read = { things: new Set(), acts: new Set() }
  for (const { name, pattern, act, only } of MEANINGS) {
    const source = act ? whole : rest
    pattern.lastIndex = 0
    if (!pattern.test(source)) continue
    ;(act ? read.acts : read.things).add(name)
    if (only) rest = rest.replace(pattern, '\u0001')
  }
  return read
}
