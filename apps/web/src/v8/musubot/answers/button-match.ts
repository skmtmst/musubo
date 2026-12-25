import type { ButtonAnswer, UnexplainedButton } from './answer-types'

/** 見た目だけの違い（空白・矢印・件数の丸）を落とす。 */
function plainLabel(text: string): string {
  return text.normalize('NFKC').replace(/\.{3}|[\s「」『』、。？?！!…›‹>]/g, '')
}

/** 名前や件数が入る所。「〇（友だちの名前）」のように、何が入るかの説明が付くこともある。 */
const CHANGING_PART = /[〇○](?:\([^)]*\))?/

/** 名前や件数が何であっても、同じボタンとみなす。 */
function labelPattern(label: string): RegExp {
  const parts = plainLabel(label).split(CHANGING_PART).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`^${parts.join('.*')}$`)
}

/** 業種や選んだ物で文字が替わるボタンは「予約を入れる／面談を入れる」のように並べてある。どれでも同じボタンとみなす。 */
function labelsOf(button: ButtonAnswer): string[] {
  const choices = button.label.split('／')
  return [button.label, ...(choices.length > 1 ? choices : []), ...(button.alias ? [button.alias] : [])]
}

/** 名前や件数を除いた、いつも同じ文字。 */
function fixedWords(label: string): string {
  return plainLabel(label).split(CHANGING_PART).join('')
}

export interface PressedMatch {
  buttons: ButtonAnswer[]
  /** 言い切ってよい。名前が入る所ばかりで一致した時は、選んでもらう。 */
  sure: boolean
}

const FEWEST_FIXED_WORDS = 2
const SURE_SHARE = 0.5

/** `pressed` は見た目の違いを落とした文字。名前が入る所だけでは一致とみなさない。 */
function matchesLabel(label: string, pressed: string): boolean {
  return plainLabel(label) === pressed || (fixedWords(label).length >= FEWEST_FIXED_WORDS && labelPattern(label).test(pressed))
}

/** 名前や件数が入らない、決まった文字のボタンか。 */
export function hasFixedLabel(label: string): boolean {
  return fixedWords(label) === plainLabel(label)
}

/**
 * 画面で押したボタンの文字に合う説明を、近い順に返す。
 * `around` は、そのボタンを囲む窓や欄の題。同じ文字が何か所にもある時の手がかりにする。
 */
export function findPressedButton(buttons: readonly ButtonAnswer[], label: string, around: readonly string[] = [], unexplained: readonly UnexplainedButton[] = []): PressedMatch {
  const pressed = plainLabel(label)
  if (!pressed) return { buttons: [], sure: false }
  // 同じ文字で説明の無いボタンもこの画面にある時は、どちらを押したか決められない。
  const doubtful = unexplained.some((button) => matchesLabel(button.label, pressed))
  const near = around.map(plainLabel).filter((text) => text.length > 1)
  const nearness = (button: ButtonAnswer) => near.filter((text) => plainLabel(button.place).includes(text)).length
  const exact = buttons.filter((button) => labelsOf(button).some((words) => plainLabel(words) === pressed))
  if (exact.length > 0) return { buttons: uniqueMeanings(nearest(exact, nearness)), sure: !doubtful }
  const fixedShare = (button: ButtonAnswer) => Math.max(0, ...labelsOf(button)
    .filter((words) => matchesLabel(words, pressed))
    .map((words) => fixedWords(words).length / pressed.length))
  const matched = buttons.filter((button) => fixedShare(button) > 0).sort((a, b) => fixedShare(b) - fixedShare(a))
  return { buttons: uniqueMeanings(nearest(matched, nearness)), sure: !doubtful && matched.length > 0 && fixedShare(matched[0]) >= SURE_SHARE }
}

/** 囲んでいる窓の題に合う物があれば、それだけに絞る。 */
function nearest(buttons: ButtonAnswer[], nearness: (button: ButtonAnswer) => number): ButtonAnswer[] {
  const closest = Math.max(...buttons.map(nearness))
  return closest > 0 ? buttons.filter((button) => nearness(button) === closest) : buttons
}

/** ボタンの働きではなく、困りごと（押せない・押してしまった・戻したい）を聞いている。働きの説明では答えにならない。 */
const TROUBLE = /(?<!わから|分から|知ら)な[いくかけ]|見つから|消え|グレー|灰色|反応し|てしま|ちゃっ|ちゃう|のに|エラー|失敗|まちが|間違|戻し|もどし|取り消|とりけ|押した|おした|たい/

/** ボタンの働きを聞く言い方。 */
const ASKS_MEANING = /何(?!度|回|も)|なに(?!も)|なん(?!ども|かい)|意味|どうなる|どうなり|どんな|働き|役目|使い方|教えて|説明|[?？]\s*$/

/**
 * 「〇〇ボタンは何」「〇〇を押すとどうなる」のように、ボタンの名前をはっきり言っている時だけ拾う。
 * 文の中に同じ言葉があるだけでは、ボタンのことを聞いているとは限らない。
 */
export function findNamedButtons(buttons: readonly ButtonAnswer[], question: string): ButtonAnswer[] {
  if (TROUBLE.test(question) || !ASKS_MEANING.test(question)) return []
  const quoted = [...question.matchAll(/[「『"]([^」』"]+)[」』"]/g)].map((match) => plainLabel(match[1]))
  const asked = plainLabel(question)
  const isNamed = (label: string) => {
    const words = plainLabel(label)
    if (fixedWords(label) !== words || words.length < 2) return false
    if (quoted.includes(words)) return true
    const after = asked.startsWith(words) ? asked.slice(words.length) : ''
    return /^(?:という|って|の)?(?:ボタン|を?押)/.test(after)
  }
  return uniqueMeanings(buttons.filter((button) => labelsOf(button).some(isNamed)))
}

/** 同じ文字・同じ説明は1つにまとめる。 */
function uniqueMeanings(buttons: readonly ButtonAnswer[]): ButtonAnswer[] {
  const seen = new Set<string>()
  return buttons.filter((button) => {
    const key = [button.label, button.what, button.after].join('\n')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
