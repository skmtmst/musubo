/** 質問の書き方のゆれ（送り仮名・言いかえ・かな）をそろえる。お店の人が打つ言葉の一覧は data/spoken-words.json。 */
import spokenWords from './data/spoken-words.json'

/** お店の人がよく使う言い方 → 画面の言葉。 */
const SYNONYMS = spokenWords.synonyms as unknown as ReadonlyArray<readonly [string, string]>

/** 聞き方だけを表し、答えを選ぶ手がかりにならない言葉。 */
const ASKING_WORDS = /(です|ます|ました|ません|ください|したい|のですが|んですが|教えて|どうやって|どうすれば|どうしたら|いいですか|いい|の?方法|やり方|って|とは|なに|何|かな|けど|どこ|でしょうか|できますか|んだけど|ですか|ますか)/g

/** 語の切れ目。質問の文字には出てこない印を使う。 */
export const WORD_BREAK = '\u0001'

/** ひらがなや変換まちがいで書かれた言葉 → ふつうの書き方。長い言葉から当てる。 */
const SPELLINGS = spokenWords.spellings as unknown as ReadonlyArray<readonly [string, string]>

function toHiragana(text: string): string {
  return text.replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 96))
}

const foldText = (text: string): string => toHiragana(text.normalize('NFKC').toLowerCase()).replace(/[\s、。？?！!「」『』（）()・,.…〜~"'’：:／/\-○〇◯]/g, '')

const PLAIN_SPELLINGS = new Map(SPELLINGS.map(([kana, usual]) => [foldText(kana), foldText(usual)]))
const SPELLED = new RegExp([...PLAIN_SPELLINGS.keys()].join('|'), 'g')

/** 全角・半角、かな、記号、ひらがな書きのゆれを無くした形。 */
export function plainWords(text: string): string {
  return foldText(text).replace(SPELLED, (kana) => PLAIN_SPELLINGS.get(kana) ?? kana)
}

const PLAIN_SYNONYMS = SYNONYMS.map(([spoken, screen]) => [plainWords(spoken), plainWords(screen)] as const)

function screenWordsIn(plain: string): string {
  return PLAIN_SYNONYMS.filter(([spoken, screen]) => plain.includes(spoken) && !plain.includes(screen))
    .map(([, screen]) => WORD_BREAK + screen)
    .join('')
}

/** 点を付けるための形。聞き方の言葉を落とし、画面の言葉を足す。 */
export function searchWords(text: string): string {
  const plain = plainWords(text)
  const topic = plain.replace(ASKING_WORDS, WORD_BREAK)
  const enough = topic.split(WORD_BREAK).join('').length > 1
  return (enough ? topic : plain) + screenWordsIn(plain)
}
