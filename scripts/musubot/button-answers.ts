import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  answerLine, buttonFile, catalogChanges, chunkOf, readAnswers, readExclusions, readQuestions, renderCatalog, writeCatalog,
  type ButtonAnswer, type Exclusions, type QuestionAnswer,
} from './button-catalog.js'
import { buttonInventory, EVERY_SCREEN, readWebSources, type ButtonItem, type ScreenInventory } from './button-inventory.js'

type ReviewItem = { button: ButtonItem; answer: ButtonAnswer }
type QuestionReview = { id: string; question: string; missingLabels: string[] }

export type AnswerReport = {
  summary: { total: number; explained: number; missing: number; review: number; excluded: number; unused: number; questions: number; questionReview: number }
  missing: ButtonItem[]
  review: ReviewItem[]
  unused: ButtonAnswer[]
  questionReview: QuestionReview[]
}

const compact = (text: string): string => text.replace(/\s+/g, '')

/** 回答に書いた画面の文字が、今の画面のどこにも無い質問を探す。 */
function questionsToReview(questions: QuestionAnswer[], inventory: ScreenInventory): QuestionReview[] {
  const written = [...inventory.texts, ...inventory.buttons.flatMap(button => button.label ?? [])].map(compact).join('\n')
  return questions.flatMap(({ id, question, labels }) => {
    const missingLabels = labels.filter(label => !written.includes(compact(label)))
    return missingLabels.length ? [{ id, question, missingLabels }] : []
  })
}

/** 今のコードと説明をくらべる。説明が空のままの物も、もれに数える。 */
export function compareAnswers(inventory: ScreenInventory, answers: Map<string, ButtonAnswer>, exclusions: Exclusions, questions: QuestionAnswer[]): AnswerReport {
  const missing: ButtonItem[] = [], review: ReviewItem[] = []
  let explained = 0, excluded = 0
  for (const button of inventory.buttons) {
    const answer = answers.get(button.id)
    if (answer?.what) {
      if (answer.revision === button.revision) explained++
      else review.push({ button, answer })
    } else if (Object.hasOwn(exclusions, button.id)) excluded++
    else missing.push(button)
  }
  const living = new Set(inventory.buttons.map(button => button.id))
  const unused = [...answers.values()].filter(answer => !living.has(answer.id))
  const questionReview = questionsToReview(questions, inventory)
  return {
    summary: {
      total: inventory.buttons.length, explained, missing: missing.length, review: review.length, excluded,
      unused: unused.length, questions: questions.length, questionReview: questionReview.length,
    },
    missing, review, unused, questionReview,
  }
}

function placeOf(button: ButtonItem): string {
  const routes = button.routes.includes(EVERY_SCREEN) ? 'どの画面にも出る' : button.routes.slice(0, 3).join(' ') + (button.routes.length > 3 ? ` ほか${button.routes.length - 3}画面` : '')
  return `${button.file}:${button.line}「${button.label ?? '文字を読み取れない物'}」 画面：${routes}`
}

function reportLines(report: AnswerReport, synced: boolean): string[] {
  const { summary } = report
  const lines: string[] = []
  const section = (title: string, items: string[]): void => {
    if (items.length) lines.push(`■ ${title}：${items.length}件`, ...items, '')
  }
  section('もれ（説明の無いボタン。下の行を、書いてあるファイルへ足して what を書く）', report.missing.map(button => {
    const blank = answerLine({ id: button.id, revision: button.revision, label: button.label ?? '', what: '' })
    return `・${placeOf(button)}\n    ${buttonFile(chunkOf(button.file))}\n    ${blank}`
  }))
  section('見直し（押した時の動きか見た目の書き方が変わったボタン）', report.review.map(({ button, answer }) =>
    `・${placeOf(button)}\n    いまの説明：${answer.what}${answer.after ?? ''}\n    説明が正しければ revision を直す：${answer.id} ${answer.revision} → ${button.revision}`))
  section('見直し（回答に書いた文字が、画面から無くなった質問）', report.questionReview.map(item =>
    `・${item.id}「${item.question}」 見つからない文字：${item.missingLabels.map(label => `「${label}」`).join('')}`))
  section(`使われていない説明（コードから消えたか、文字が変わったボタン。${synced ? '片付けました' : '--sync で片付く'}）`, report.unused.map(answer =>
    `・${answer.id}「${answer.label}」${answer.what}`))
  lines.push(
    `ボタン 全部${summary.total}：説明あり${summary.explained}・もれ${summary.missing}・見直し${summary.review}・説明しない物${summary.excluded}`,
    `使われていない説明${summary.unused} ／ 質問${summary.questions}（見直し${summary.questionReview}）`,
  )
  return lines
}

/** 戻り値は終了番号。 */
export function run(root: string, options: string[], print: (text: string) => void): number {
  const inventory = buttonInventory(readWebSources(root))
  // 読む場所をまちがえたまま片付けると、説明を全部消してしまう。
  if (!inventory.buttons.length) throw new Error('ボタンが1つも見つかりません。リポジトリの一番上で実行してください。')
  const answers = readAnswers(root), exclusions = readExclusions(root)
  const report = compareAnswers(inventory, answers, exclusions, readQuestions(root))
  const changes = catalogChanges(root, renderCatalog(inventory.buttons, answers, exclusions))
  const sync = options.includes('--sync')
  if (sync) writeCatalog(root, changes)

  if (options.includes('--json')) print(JSON.stringify({ ...report, [sync ? 'synced' : 'outdatedFiles']: [...changes.keys()] }, null, 2))
  else {
    for (const line of reportLines(report, sync)) print(line)
    if (changes.size) print(sync ? `画面の一覧と対応表を直しました：${changes.size}ファイル` : `画面の一覧か対応表が今のコードとちがいます：${changes.size}ファイル（--sync で直ります）`)
  }
  const { missing, review, questionReview } = report.summary
  return options.includes('--strict') && missing + review + questionReview > 0 ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = run(process.cwd(), process.argv.slice(2), text => console.log(text))
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
