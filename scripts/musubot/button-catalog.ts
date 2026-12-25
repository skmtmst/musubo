import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { EVERY_SCREEN, type ButtonItem } from './button-inventory.js'

/** ボタン1つの説明。人が書くのは what から下で、id と revision は表示された物を写す。 */
export type ButtonAnswer = {
  id: string
  revision: string
  label: string
  place?: string
  what: string
  after?: string
  undo?: string
  reach?: string
  warning?: string
}

type AnswerSource = { screens: string[] | '*'; buttons: ButtonAnswer[] }

export type QuestionAnswer = {
  id: string
  feature: string
  question: string
  alternatives: string[]
  answer: string
  labels: string[]
  href?: string
  caution?: boolean
}

/** id → 説明しない理由。 */
export type Exclusions = Record<string, string>

const DATA_ROOT = 'apps/web/src/v8/musubot/answers/data'
export const BUTTONS_ROOT = DATA_ROOT + '/buttons'
export const SCREENS_FILE = DATA_ROOT + '/button-screens.json'
export const QUESTIONS_FILE = DATA_ROOT + '/questions.json'
export const UNEXPLAINED_FILE = DATA_ROOT + '/unexplained-buttons.json'
export const SOURCES_FILE = 'scripts/musubot/button-sources.json'
export const EXCLUSIONS_FILE = 'scripts/musubot/button-exclusions.json'

// これより多い画面で使う物は「どの画面にもある」とみなし、画面の名前を並べない。
const COMMON_SCREEN_COUNT = 60
const FIELD_ORDER = ['id', 'revision', 'label', 'alias', 'place', 'what', 'after', 'undo', 'reach', 'warning']

/** 説明をしまうファイルの名前。道の先頭2つのフォルダから決める。 */
export function chunkOf(file: string): string {
  const folders = file.split('/').slice(0, -1).slice(0, 2)
  return folders.map(name => name.toLowerCase().replace(/[^a-z0-9-]/g, '')).filter(Boolean).join('-') || 'root'
}

export const buttonFile = (chunk: string): string => `${BUTTONS_ROOT}/${chunk}.json`

function readJson<T>(root: string, path: string, missing: T): T {
  const target = join(root, path)
  if (!existsSync(target)) return missing
  try {
    return JSON.parse(readFileSync(target, 'utf8')) as T
  } catch (error) {
    throw new Error(`${path} を読めません。カンマやかっこの書きまちがいを確かめてください。${error instanceof Error ? error.message : ''}`)
  }
}

const chunkFiles = (root: string): string[] => {
  const folder = join(root, BUTTONS_ROOT)
  return existsSync(folder) ? readdirSync(folder).filter(name => name.endsWith('.json')).sort().map(name => `${BUTTONS_ROOT}/${name}`) : []
}

/** 今ある説明を id で引けるように読む。どのファイルのどこに書いてあってもよい。 */
export function readAnswers(root: string): Map<string, ButtonAnswer> {
  const answers = new Map<string, ButtonAnswer>()
  for (const path of chunkFiles(root)) {
    for (const source of readJson<{ sources: AnswerSource[] }>(root, path, { sources: [] }).sources) {
      for (const answer of source.buttons) {
        if (answers.has(answer.id)) throw new Error(`同じボタンの説明が2つあります。1つにしてください：${answer.id}「${answer.label}」（${basename(path)}）`)
        answers.set(answer.id, answer)
      }
    }
  }
  return answers
}

export const readExclusions = (root: string): Exclusions => readJson<Exclusions>(root, EXCLUSIONS_FILE, {})
export const readQuestions = (root: string): QuestionAnswer[] => readJson<QuestionAnswer[]>(root, QUESTIONS_FILE, [])

/** 空の項目を落とし、項目の順をそろえた1行にする。 */
export function answerLine(answer: ButtonAnswer): string {
  const entries = Object.entries(answer).filter(([name, value]) => name === 'what' || value !== '' && value !== undefined)
  const place = (name: string): number => FIELD_ORDER.includes(name) ? FIELD_ORDER.indexOf(name) : FIELD_ORDER.length
  return JSON.stringify(Object.fromEntries(entries.sort(([a], [b]) => place(a) - place(b))))
}

function chunkText(sources: AnswerSource[]): string {
  const blocks = sources.map(source => `{"screens":${JSON.stringify(source.screens)},"buttons":[\n${source.buttons.map(answerLine).join(',\n')}\n]}`)
  return `{"sources":[\n${blocks.join(',\n')}\n]}\n`
}

function linePerKey(entries: Array<[string, unknown]>): string {
  if (!entries.length) return '{}\n'
  return `{\n${entries.map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`).join(',\n')}\n}\n`
}

/**
 * 今のコードに合わせた置き場一式を、道 → 中身の形で作る。
 * コードに無いボタンの説明は入らない。説明文と revision は渡された物をそのまま使う。
 */
export function renderCatalog(buttons: ButtonItem[], answers: Map<string, ButtonAnswer>, exclusions: Exclusions): Map<string, string> {
  const chunks = new Map<string, Array<AnswerSource & { file: string }>>()
  const common = new Set<string>(), screens = new Map<string, Set<string>>(), excluded: Array<[string, string]> = []
  const unexplained: Array<{ label: string; screens: string[] | '*' }> = []
  for (const button of buttons) {
    const screensOf = button.routes.includes(EVERY_SCREEN) || button.routes.length > COMMON_SCREEN_COUNT ? '*' : button.routes
    if (Object.hasOwn(exclusions, button.id)) excluded.push([button.id, exclusions[button.id]])
    const answer = answers.get(button.id)
    // 説明の無い物も画面の側へ伝える。同じ文字の別のボタンの説明を、言い切ってしまわないため。
    if (!answer?.what && button.label && !Object.hasOwn(exclusions, button.id)) unexplained.push({ label: button.label, screens: screensOf })
    if (!answer) continue
    const chunk = chunkOf(button.file)
    const sources = chunks.get(chunk) ?? []
    chunks.set(chunk, sources)
    let source = sources.find(item => item.file === button.file)
    if (!source) {
      source = { file: button.file, screens: screensOf, buttons: [] }
      sources.push(source)
    }
    source.buttons.push(answer)
    if (source.screens === '*') common.add(chunk)
    else for (const route of source.screens) screens.set(route, (screens.get(route) ?? new Set()).add(chunk))
  }

  const names = [...chunks.keys()].sort()
  const files = new Map(names.map(chunk => [buttonFile(chunk), chunkText(chunks.get(chunk)!)]))
  const byScreen = [...screens].sort(([a], [b]) => a < b ? -1 : 1).flatMap(([route, used]): Array<[string, string[]]> => {
    const own = [...used].filter(chunk => !common.has(chunk)).sort()
    return own.length ? [[route, own]] : []
  })
  files.set(SCREENS_FILE, linePerKey([['*', [...common].sort()], ...byScreen]))
  files.set(UNEXPLAINED_FILE, `[${unexplained.map(item => `\n${JSON.stringify(item)}`).join(',')}\n]\n`)
  files.set(SOURCES_FILE, JSON.stringify(Object.fromEntries(names.map(chunk => [chunk, chunks.get(chunk)!.map(source => source.file)])), null, 2) + '\n')
  files.set(EXCLUSIONS_FILE, JSON.stringify(Object.fromEntries(excluded), null, 2) + '\n')
  return files
}

/** 置き場と、あるべき中身のちがい。null は、もう要らないファイル。 */
export function catalogChanges(root: string, files: Map<string, string>): Map<string, string | null> {
  const changes = new Map<string, string | null>()
  for (const [path, text] of files) {
    const target = join(root, path)
    if (!existsSync(target) || readFileSync(target, 'utf8') !== text) changes.set(path, text)
  }
  for (const path of chunkFiles(root)) if (!files.has(path)) changes.set(path, null)
  return changes
}

export function writeCatalog(root: string, changes: Map<string, string | null>): void {
  for (const [path, text] of changes) {
    const target = join(root, path)
    if (text === null) rmSync(target)
    else {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, text)
    }
  }
}
