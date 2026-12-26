/**
 * いつもの画面の欄へ、人が打つのと同じ形で値を入れる。画面ごとの作りは変えない。
 * 探すのは見えている欄の名前だけ。見つからない時は、その欄を空のまま残す。
 */

const WAIT_MS = 12_000
const STEP_MS = 60
/** 欄が見つからない時は、空のまま次へ進む。長くは待たせない。 */
const FIELD_MS = 4000

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })
const squash = (text: string) => text.replace(/\s+/g, '')

export function visible(element: Element): element is HTMLElement {
  if (!(element instanceof HTMLElement) || element.closest('[hidden],[aria-hidden="true"],[inert]')) return false
  return element.getClientRects().length > 0
}

/** 開いている窓があれば窓の中、無ければ本文。後ろの画面の同じ名前の欄へ入れない。 */
export function scope(): HTMLElement {
  const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]:not([hidden]),[role="alertdialog"]:not([hidden])')].filter(visible)
  return dialogs.at(-1) ?? document.querySelector<HTMLElement>('main') ?? document.body
}

export function find(selector: string, match: (element: HTMLElement) => boolean = () => true, root: ParentNode = scope()): HTMLElement | null {
  return [...root.querySelectorAll(selector)].filter(visible).find(match) ?? null
}

let guard: (() => boolean) | null = null
/** 画面を離れたら、残りの欄へ入れるのをやめる。移った先の似た欄に入れないため。 */
export function setDriverGuard(next: (() => boolean) | null): void { guard = next }
const assertHere = () => { if (guard && !guard()) throw new Error('ai_input_left_screen') }

export async function waitFor<T>(read: () => T | null | undefined | false, ms = WAIT_MS): Promise<T> {
  const until = Date.now() + ms
  for (;;) {
    assertHere()
    const value = read()
    if (value) return value
    if (Date.now() > until) throw new Error('ai_input_field_not_found')
    await pause(STEP_MS)
  }
}

/** ボタンや選ぶ欄の名前。札と補足が続く時は、頭が合えばよい。 */
const nameOf = (element: Element): string => squash(element.getAttribute('aria-label') ?? element.textContent ?? '')
const PRESSED = new Set(['button', 'radio'])
const pressable = (match: (name: string) => boolean, root?: ParentNode) =>
  find('button,[role]', (element) => (element instanceof HTMLButtonElement || PRESSED.has(element.getAttribute('role') ?? '')) && match(nameOf(element)), root)
export const button = (name: string, root?: ParentNode): HTMLElement | null =>
  pressable((label) => label === squash(name), root) ?? pressable((label) => label.startsWith(squash(name)), root)

export async function press(name: string): Promise<void> {
  const target = await waitFor(() => button(name))
  target.click()
  await pause(STEP_MS)
}

const labelText = (element: HTMLElement): string => {
  const ids = element.getAttribute('aria-labelledby')?.split(/\s+/) ?? []
  const labels = 'labels' in element ? [...((element as HTMLInputElement).labels ?? [])] : []
  return squash([element.getAttribute('aria-label') ?? '', ...ids.map((id) => document.getElementById(id)?.textContent ?? ''), ...labels.map((label) => label.textContent ?? '')].join(' '))
}
const NOT_TYPED = new Set(['radio', 'checkbox', 'hidden', 'file'])
const typed = (name: (label: string) => boolean, root?: ParentNode) =>
  find('input,textarea', (element) => !NOT_TYPED.has((element as HTMLInputElement).type) && name(labelText(element)), root)

/** 名前か id で、打ち込む欄を探す。 */
export const field = (name: string, root?: ParentNode): HTMLElement | null => name.startsWith('#')
  ? find(name, undefined, root)
  : typed((label) => label.startsWith(squash(name)), root) ?? typed((label) => label.includes(squash(name)), root)

function setNative(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

async function typeInto(name: string, value: unknown, root?: ParentNode): Promise<void> {
  if (value === undefined || value === null) return
  const element = await waitFor(() => field(name, root), FIELD_MS) as HTMLInputElement
  if (element.disabled || element.readOnly) return
  element.focus({ preventScroll: true })
  setNative(element, String(value))
  await pause(STEP_MS)
  element.blur()
}

/** 言葉の札の欄。1つずつ入れて Enter で決める。 */
async function wordsInto(name: string, values: readonly string[] | undefined): Promise<void> {
  for (const value of values ?? []) {
    const element = await waitFor(() => field(name), FIELD_MS) as HTMLInputElement
    element.focus({ preventScroll: true })
    setNative(element, value)
    await pause(STEP_MS)
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
    await pause(STEP_MS)
  }
}

/** 文の欄。差し込みの札が入る作りなので、貼り付けと同じ道を通す。 */
async function writeInto(value: unknown, how: 'replace' | 'append' = 'replace', name = '本文'): Promise<void> {
  if (typeof value !== 'string') return
  const editor = await waitFor(() => find('[contenteditable="true"],textarea', (element) => labelText(element).includes(squash(name))) ?? find('[contenteditable="true"]'), FIELD_MS)
  if (editor instanceof HTMLTextAreaElement) {
    setNative(editor, how === 'append' && editor.value ? `${editor.value}\n${value}` : value)
    return
  }
  editor.focus({ preventScroll: true })
  const range = document.createRange()
  range.selectNodeContents(editor)
  if (how === 'append') range.collapse(false)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  const text = how === 'append' && editor.textContent?.trim() ? `\n${value}` : value
  const data = new DataTransfer()
  data.setData('text/plain', text)
  const handled = !editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  if (!handled) document.execCommand('insertText', false, text)
  await pause(STEP_MS)
  editor.blur()
}

/** 丸や四角の選択。選択肢の頭が同じ物を選ぶ。 */
async function chooseInto(name: unknown): Promise<void> {
  if (typeof name !== 'string') return
  const wanted = squash(name)
  const target = await waitFor(() => {
    const radio = find('input[type="radio"]', (element) => labelText(element).startsWith(wanted)) ?? [...scope().querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((element) => labelText(element).startsWith(wanted))
    return radio ?? button(name)
  })
  target.click()
  await pause(STEP_MS)
}

/** 押すと候補が開く欄から、同じ名前の物を1つ選ぶ。合う物が無い時は、閉じて空のまま残す。 */
async function pickInto(label: string, option: unknown): Promise<void> {
  if (typeof option !== 'string') return
  const opener = await waitFor(() => find('button', (element) => !nameOf(element).endsWith('の説明') && (labelText(element).startsWith(squash(label)) || nameOf(element).startsWith(squash(label)))), FIELD_MS)
  opener.click()
  const list = await waitFor(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')].filter(visible).length ? document : null, FIELD_MS)
  const row = [...list.querySelectorAll<HTMLElement>('[role="option"]')].filter(visible).find((element) => nameOf(element).startsWith(squash(option)))
  if (row) (row.querySelector<HTMLElement>('button') ?? row).click()
  else opener.click()
  await pause(STEP_MS * 2)
}

const dateLabel = (value: string): string => {
  const [year, month, day] = value.split('-').map(Number)
  return `${year}年${month}月${day}日`
}

/** 開いた暦で、その日が出るまで月を送って押す。 */
async function dayInCalendar(value: string): Promise<void> {
  for (let month = 0; month < 36; month += 1) {
    assertHere()
    const day = find('button', (element) => nameOf(element).startsWith(dateLabel(value)) || nameOf(element) === value, document)
    if (day && !(day as HTMLButtonElement).disabled) { day.click(); await pause(STEP_MS); return }
    const next = find('button', (element) => nameOf(element) === '次の月', document)
    if (!next) break
    next.click()
    await pause(STEP_MS)
  }
  throw new Error('ai_input_field_not_found')
}

async function dateInto(name: string, value: unknown): Promise<void> {
  if (typeof value !== 'string') return
  const opener = await waitFor(() => name.startsWith('#') ? find(name) : find('button', (element) => labelText(element).startsWith(squash(name))), FIELD_MS)
  opener.click()
  await waitFor(() => find('button', (element) => nameOf(element) === '次の月', document), FIELD_MS)
  await dayInCalendar(value)
  find('button', (element) => nameOf(element) === '確定', document)?.click()
  await pause(STEP_MS * 2)
}

/** 日を何日も選ぶ暦（窓の中）。 */
export async function days(values: readonly string[]): Promise<void> {
  for (const value of values) await dayInCalendar(value)
}

/** 入れられない欄は空のまま残し、ほかの欄は続ける。 */
const orSkip = <A extends unknown[]>(fill: (...args: A) => Promise<void>) => (...args: A): Promise<void> => fill(...args).catch(() => {})
export const type = orSkip(typeInto)
export const words = orSkip(wordsInto)
export const write = orSkip(writeInto)
export const choose = orSkip(chooseInto)
export const pick = orSkip(pickInto)
export const date = orSkip(dateInto)
export const time = type
export { pause }
