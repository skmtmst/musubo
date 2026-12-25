/** 質問の書き方のゆれ（送り仮名・言いかえ・かな）をそろえる。 */

/** お店の人がよく使う言い方 → 画面の言葉。 */
const SYNONYMS: ReadonlyArray<readonly [string, string]> = [
  ['消す', '削除'],
  ['けす', '削除'],
  ['消し', '削除'],
  ['やめたい', '止める'],
  ['とめる', '止める'],
  ['停止', '止める'],
  ['ストップ', '止める'],
  ['直す', '変更'],
  ['なおす', '変更'],
  ['編集', '変更'],
  ['修正', '変更'],
  ['変える', '変更'],
  ['一斉送信', '一斉配信'],
  ['まとめて送', '一斉配信'],
  ['全員に送', '一斉配信'],
  ['メルマガ', '一斉配信'],
  ['ステップ配信', 'シナリオ配信'],
  ['割引券', 'クーポン'],
  ['パスワード忘れ', 'パスワードを忘れた'],
  ['アンケート', '回答フォーム'],
  ['申込フォーム', '回答フォーム'],
  ['下のメニュー', 'リッチメニュー'],
  ['写真', '画像'],
  ['領収', '請求'],
  ['スタッフ', '担当'],
  ['従業員', '担当'],
  ['お客さん', 'お客さま'],
  ['客', 'お客さま'],
  ['定休日', '休み'],
  ['ラベル', 'タグ'],
  ['ポイント', 'マイル'],
  ['スタンプカード', '来店スタンプ'],
  ['自動返信', '自動応答'],
  ['とどかない', '届かない'],
  ['おくれない', '送れない'],
  ['ログインできない', 'ログイン できない'],
  ['入れない', 'ログイン できない'],
]

/** 聞き方だけを表し、答えを選ぶ手がかりにならない言葉。 */
const ASKING_WORDS = /(です|ます|ました|ません|ください|したい|のですが|んですが|教えて|どうやって|どうすれば|どうしたら|いいですか|いい|の?方法|やり方|って|とは|なに|何|かな|けど|どこ|でしょうか|できますか|んだけど|ですか|ますか)/g

/** 語の切れ目。質問の文字には出てこない印を使う。 */
export const WORD_BREAK = '\u0001'

function toHiragana(text: string): string {
  return text.replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 96))
}

/** 全角・半角、かな、記号のゆれを無くした形。 */
export function plainWords(text: string): string {
  return toHiragana(text.normalize('NFKC').toLowerCase()).replace(/[\s、。？?！!「」『』（）()・,.…〜~"'’：:／/\-]/g, '')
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
