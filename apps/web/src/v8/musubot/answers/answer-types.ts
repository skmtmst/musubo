/** 使い方の質問への、用意した回答。 */
export interface QuestionAnswer {
  id: string
  /** 画面の名前（例：一斉配信）。いま開いている画面の回答を先に出すために使う。 */
  feature: string
  question: string
  /** 同じことを聞く別の言い方。 */
  alternatives: string[]
  answer: string
  /** 回答の中で「」で引いている画面の文字。画面から消えた時に気づくために持つ。 */
  labels: string[]
  /** 操作する画面。 */
  href?: string
  /** 開く画面の名前。`feature` と違う時だけ書く。 */
  destination?: string
  /** 取り消せない操作や、お客さまに届く操作が入る回答。 */
  caution?: boolean
}

/** 画面のボタン1つの、用意した説明。 */
export interface ButtonAnswer {
  id: string
  revision: string
  /** ボタンの文字。名前や件数が入る所は「〇」。 */
  label: string
  /** 画面に出る文字が、説明に書いた文字と違う時の、画面の文字。 */
  alias?: string
  /** 画面の中の場所（例：一斉配信の一覧）。 */
  place: string
  what: string
  after?: string
  undo?: string
  /** お客さまに届く・お客さまの画面が変わる、など。 */
  reach?: string
  warning?: string
}

export interface ButtonSource {
  /** このボタンが出る画面の道。どの画面にも出る物は `*`。 */
  screens: string[] | '*'
  buttons: ButtonAnswer[]
}

/** 画面にあるが、まだ説明の無いボタン。 */
export interface UnexplainedButton {
  label: string
  screens: string[] | '*'
}

export type Answer =
  | { kind: 'question'; item: QuestionAnswer }
  | { kind: 'button'; item: ButtonAnswer }

export function answerKey(answer: Answer): string {
  return `${answer.kind}:${answer.item.id}`
}

/** 候補を並べる時の文字。 */
export function answerTitle(answer: Answer): string {
  return answer.kind === 'question' ? answer.item.question : `「${answer.item.label}」ボタンのこと（${answer.item.place}）`
}
