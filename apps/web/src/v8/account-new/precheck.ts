/* ===== ①事前確認（LINE登録フロー改善_v01.pen・2026-11-30承認／UoKDa）の小さな計算 =====
 *
 * もとは logic.ts にあった。行数の関所（apps/web/scripts/v8-guard/code-size.mjs・
 * 1ファイル400行）を越えたので切り出した。中身・判定は変えていない。
 * 読む側の import を変えないよう、logic.ts からそのまま出し直している。
 *
 * ①は答え終えた質問を残したまま、次の質問を下に足していく。新料金の事前確認で友だち人数を尋ねるため、
 * 旧Q3の50万人確認はこのウィザードでは尋ねない。
 */

export type PrecheckKey = 'q1' | 'q2' | 'q4' | 'q5'
export type PrecheckYesNo = 'yes' | 'no'
export type PrecheckUse = 'both' | 'switch' | 'try'
export interface PrecheckAnswers {
  q1?: PrecheckYesNo; q2?: PrecheckYesNo; q4?: PrecheckYesNo; q5?: PrecheckUse
}
/** ①で今出している面。全部答え終わると 'done'（チェック結果・①-7）。 */
export type PrecheckAt = PrecheckKey | 'done'

export const PRECHECK_PAGE_TITLE = 'LINEについて教えてください'

export const PRECHECK_ORDER: readonly PrecheckKey[] = ['q1', 'q2', 'q4', 'q5']

export const PRECHECK_TITLES: Record<PrecheckKey, string> = {
  q1: 'お店のLINE公式アカウントはありますか？',
  q2: 'いまの友だちを、musuboでもそのまま使いますか？',
  q4: 'LINEの配信ツールを、ほかに使っていますか？',
  q5: 'そのツールは、これからどうしますか？',
}
export interface PrecheckChoice { value: string; title: string; note?: string }
const YES_NO: readonly PrecheckChoice[] = [{ value: 'yes', title: 'はい' }, { value: 'no', title: 'いいえ' }]
export const PRECHECK_CHOICES: Record<PrecheckKey, readonly PrecheckChoice[]> = {
  q1: YES_NO, q2: YES_NO, q4: YES_NO,
  q5: [{ value: 'both', title: '両方使う' }, { value: 'switch', title: 'musuboに切り替える' }, { value: 'try', title: 'まず試す' }],
}

/** 最後のツールの使い方は、ほかのツールを使う場合だけ尋ねる。 */
export function precheckAsked(key: PrecheckKey, answers: PrecheckAnswers): boolean {
  if (key === 'q5') return answers?.q4 === 'yes'
  return true
}

/**
 * 次に出す面。未回答のときと、行き止まり（Q1=いいえ）では null を返す。
 * null のあいだは「次へ」を押せない＝②へ進めない。
 */
export function precheckNext(at: PrecheckAt, answers: PrecheckAnswers): PrecheckAt | null {
  if (at === 'done' || !answers || typeof answers !== 'object') return null
  const index = PRECHECK_ORDER.indexOf(at)
  if (index < 0) return null
  if (answers[at] === undefined) return null
  if (at === 'q1' && answers.q1 === 'no') return null
  const rest = PRECHECK_ORDER.slice(index + 1).filter((key) => precheckAsked(key, answers))
  return rest[0] ?? 'done'
}

/** すべて答えたあとに出す「つなぐ前に知っておくこと」の3行。 */
export const PRECHECK_RESULT: readonly string[] = [
  'LINE側の「あいさつメッセージ」と「応答メッセージ」はオフにします。',
  'リッチメニューとあいさつメッセージは、musuboで作り直します。',
  'かかる時間は10〜15分です。',
]

/** いま画面に出す質問。答え終えた質問も残し、今の質問までを上から並べる。 */
export function precheckVisible(at: PrecheckAt, answers: PrecheckAnswers): PrecheckKey[] {
  const asked = PRECHECK_ORDER.filter((key) => precheckAsked(key, answers ?? {}))
  if (at === 'done') return asked
  const index = asked.indexOf(at)
  return index < 0 ? asked.slice(0, 1) : asked.slice(0, index + 1)
}

/** 前の質問の答えを変えたとき、その下の質問の答えを消す（選び直してもらう）。 */
export function precheckAnswersAfterChange(answers: PrecheckAnswers, key: PrecheckKey, value: string): PrecheckAnswers {
  const next: PrecheckAnswers = {}
  for (const candidate of PRECHECK_ORDER) {
    if (candidate === key) break
    if (answers?.[candidate] !== undefined) (next as Record<string, string>)[candidate] = answers[candidate] as string
  }
  ;(next as Record<string, string>)[key] = value
  return next
}

/** ①-9 の確かめる印。これにチェックが付くまで Q2=はい からは先へ進めない。 */
export const PRECHECK_VERIFIED_ACK = 'precheckVerifiedAccount'

/**
 * 答えに応じて質問の下に出す案内（①-1／①-2／①-9／①-4〜6）。
 * `link.href` に `external` が無いものは管理画面の中の画面。
 */
export interface PrecheckNote {
  tone: 'info' | 'warn'
  /** 見出し。いまの案内は見出しを持たない。 */
  title: string
  body: string
  link?: { label: string; href: string; note: string; external?: boolean }
  ack?: { key: string; label: string }
}
export function precheckNote(at: PrecheckAt, answers: PrecheckAnswers): PrecheckNote | null {
  if (at === 'q1' && answers.q1 === 'no') {
    return {
      tone: 'info', title: '',
      body: '先に、無料のLINE公式アカウントを作ってください。作ったら「はい」を選択すると続けられます。',
      link: { label: 'LINE公式アカウントを作る', href: 'https://manager.line.biz/', note: '', external: true },
    }
  }
  if (at === 'q2' && answers.q2 === 'yes') {
    return {
      tone: 'warn', title: '',
      body: '友だちをそのまま使えるのは「認証済みアカウント」だけです。認証済みでない場合は「いいえ」を選択してください。',
      link: { label: '認証済みか確かめる', href: 'https://www.lycbiz.com/jp/service/line-official-account/account-type/', note: '', external: true },
      ack: { key: PRECHECK_VERIFIED_ACK, label: '認証済みアカウントです' },
    }
  }
  return null
}

/** ①を抜けられるか。行き止まり・未回答・①-9の印の未チェックで止める。 */
export function precheckBlocked(at: PrecheckAt, answers: PrecheckAnswers, acks: Record<string, boolean>): boolean {
  if (at === 'done') return false
  if (precheckNext(at, answers) === null) return true
  const note = precheckNote(at, answers)
  return note?.ack ? !acks?.[note.ack.key] : false
}

export function precheckContinueReason(at: PrecheckAt, answers: PrecheckAnswers): string | null {
  if (at === 'done') return null
  if (answers.q1 === 'no') return 'LINE公式アカウントを作ると進めます'
  if (at === 'q2' && answers.q2 === 'yes') return 'チェックを入れると次の質問が出ます'
  return '質問に答えると押せます'
}

/** 下書きから戻した①の答え。知らない値は捨てる。 */
export function readPrecheckAnswers(value: unknown): PrecheckAnswers {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const raw = value as Record<string, unknown>
  const yesNo = (key: PrecheckKey): PrecheckYesNo | undefined =>
    raw[key] === 'yes' || raw[key] === 'no' ? raw[key] as PrecheckYesNo : undefined
  const use = raw.q5 === 'both' || raw.q5 === 'switch' || raw.q5 === 'try' ? raw.q5 as PrecheckUse : undefined
  const answers: PrecheckAnswers = {}
  for (const key of ['q1', 'q2', 'q4'] as const) {
    const answer = yesNo(key)
    if (answer) answers[key] = answer
  }
  if (use) answers.q5 = use
  return answers
}

/** 下書きから戻した①の面。尋ねない質問を指していたら先頭へ戻す。 */
export function readPrecheckAt(value: unknown, answers: PrecheckAnswers): PrecheckAt {
  if (value === 'done') return 'done'
  const key = PRECHECK_ORDER.find((candidate) => candidate === value)
  return key && precheckAsked(key, answers) ? key : 'q1'
}
