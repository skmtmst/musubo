import type { AiField, AiScreen, AiValue, AiValues } from './types.js'

/** 店ごとに違う選択肢。出どころの名前 → 呼び名の並び。 */
export type AiChoices = Partial<Record<string, readonly string[]>>
export interface AiCheckResult { values: AiValues; problems: string[] }

type Read = { value: AiValue } | { problems: string[] }
const ok = (value: AiValue): Read => ({ value })
const fail = (...problems: string[]): Read => ({ problems })

/** 画面に渡す前に落とす文字。制御文字と、文の向きを変える見えない文字。 */
const UNSAFE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g
const DATE = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE.test(value)) return false
  // 2月30日のような、暦に無い日を断る。
  const [year, month, date] = value.split('-').map(Number) as [number, number, number]
  const day = new Date(Date.UTC(year, month - 1, date))
  return day.getUTCMonth() === month - 1 && day.getUTCDate() === date
}

function readText(field: Extract<AiField, { kind: 'text' }>, raw: unknown): Read {
  if (typeof raw !== 'string') return fail(`「${field.label}」は文字で渡してください`)
  const text = raw.replace(/\r\n?/g, '\n').replace(UNSAFE, '').trim()
  if (!field.multiline && text.includes('\n')) return fail(`「${field.label}」は1行で渡してください`)
  const length = [...text].length
  return length > field.max ? fail(`「${field.label}」は${field.max}文字までです（今${length}文字）`) : ok(text)
}

function readNames(field: AiField, raw: unknown, allowed: readonly string[], many: boolean): Read {
  const names: unknown = many ? raw : [raw]
  if (!Array.isArray(names) || !names.every((name): name is string => typeof name === 'string')) return fail(`「${field.label}」は選べるものの名前で渡してください`)
  const unknown = names.filter((name) => !allowed.includes(name))
  if (unknown.length) return fail(`「${field.label}」に「${unknown.join('」「')}」はありません。選べるもの：${allowed.join('、') || 'まだ何も作っていません'}`)
  return ok(many ? names : names[0]!)
}

function readWords(field: Extract<AiField, { kind: 'words' }>, raw: unknown): Read {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > field.max) return fail(`「${field.label}」は1〜${field.max}個の文字の並びで渡してください`)
  const words = raw.map((word) => readText({ key: field.key, label: field.label, kind: 'text', max: field.maxLength }, word))
  const problems = words.flatMap((word) => 'problems' in word ? word.problems : word.value === '' ? [`「${field.label}」に空のものがあります`] : [])
  return problems.length ? fail(...new Set(problems)) : ok([...new Set(words.flatMap((word) => 'value' in word ? [word.value as string] : []))])
}

function readList(field: Extract<AiField, { kind: 'list' }>, raw: unknown, choices: AiChoices): Read {
  const least = field.min ?? 1
  if (!Array.isArray(raw) || raw.length < least || raw.length > field.max) return fail(`「${field.label}」は${least}〜${field.max}個で渡してください`)
  const rows = raw.map((row) => readFields(field.fields, row, choices))
  const problems = rows.flatMap((row, index) => row.problems.map((problem) => `${field.label}の${index + 1}つ目：${problem}`))
  return problems.length ? fail(...problems) : ok(rows.map((row) => row.values))
}

/** 1つの欄を確かめる。直せる言葉で理由を返し、AIがお店の人に聞き直せるようにする。 */
function readField(field: AiField, raw: unknown, choices: AiChoices): Read {
  switch (field.kind) {
    case 'text': return readText(field, raw)
    case 'number':
      return typeof raw === 'number' && Number.isInteger(raw) && raw >= field.min && raw <= field.max
        ? ok(raw) : fail(`「${field.label}」は${field.min}〜${field.max}の数で渡してください`)
    case 'choice': return readNames(field, raw, field.options, false)
    case 'source': return readNames(field, raw, choices[field.source] ?? [], field.many === true)
    case 'words': return readWords(field, raw)
    case 'date': return isDate(raw) ? ok(raw) : fail(`「${field.label}」は 2027-01-31 の形で渡してください`)
    case 'dates':
      return Array.isArray(raw) && raw.length > 0 && raw.length <= field.max && raw.every(isDate)
        ? ok([...new Set(raw)].sort()) : fail(`「${field.label}」は 2027-01-31 の形の並びで、${field.max}日までです`)
    case 'time': return typeof raw === 'string' && TIME.test(raw) ? ok(raw) : fail(`「${field.label}」は 09:30 の形で渡してください`)
    case 'datetime': {
      const [day, time = '', ...rest] = typeof raw === 'string' ? raw.split('T') : []
      return isDate(day) && TIME.test(time) && !rest.length ? ok(`${day}T${time}`) : fail(`「${field.label}」は 2027-01-31T18:00 の形で渡してください（日本時間）`)
    }
    case 'list': return readList(field, raw, choices)
  }
}

function readFields(fields: readonly AiField[], raw: unknown, choices: AiChoices): AiCheckResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { values: {}, problems: ['欄の名前と中身の組で渡してください'] }
  const given = new Map(Object.entries(raw))
  const problems = [...given.keys()].filter((key) => !fields.some((field) => field.key === key)).map((key) => `「${key}」という欄はありません`)
  const values: Record<string, AiValue> = {}
  for (const field of fields) {
    const value = given.get(field.key)
    if (value === undefined || value === null || value === '') {
      if (field.required) problems.push(`「${field.label}」が足りません。お店の人に聞いてください`)
      continue
    }
    const read = readField(field, value, choices)
    if ('problems' in read) problems.push(...read.problems)
    else values[field.key] = read.value
  }
  return { values, problems }
}

/** これからの日だけを受ける欄に、過ぎた日が入っているか。`today` は日本の日付。 */
export function aiInputIsPast(screen: AiScreen, values: AiValues, today: string): boolean {
  return screen.fields.some((field) => {
    if (!('future' in field) || !field.future) return false
    const value = values[field.key]
    return [value].flat().some((day) => typeof day === 'string' && day.slice(0, 10) < today)
  })
}

/** AIが渡した1件を、画面の決まりで確かめる。 */
export function checkAiInput(screen: AiScreen, raw: unknown, choices: AiChoices, today: string): AiCheckResult {
  const result = readFields(screen.fields, raw, choices)
  if (result.problems.length) return result
  if (aiInputIsPast(screen, result.values, today)) return { ...result, problems: [`過ぎた日付は入れられません。今日は${today}です`] }
  const problem = screen.check?.(result.values)
  return problem ? { ...result, problems: [problem] } : result
}

/** 入った欄の数。記録に残すのは数だけで、中身は残さない。 */
export const countAiFields = (values: AiValues): number => Object.keys(values).length
