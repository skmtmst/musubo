import ts from 'typescript'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { importsOf, moduleResolver, type SourceMap } from '../structure/audit.js'

/** 画面に出る「押せる物」1つ。file は apps/web/src からの道。お客さま側の部品を借りて出す物は liff/ から始まる。 */
export type ButtonItem = {
  id: string
  revision: string
  file: string
  line: number
  /** コードから文字を読み取れない物は null（印だけのボタンや、文字を外から受け取る部品）。 */
  label: string | null
  /** 使う画面。外枠の物は、どの画面にも出るので ['*'] になる。 */
  routes: string[]
}

export type ScreenInventory = {
  buttons: ButtonItem[]
  /** 画面に出うる文字。質問の回答に書いた言葉が今もあるかを調べるために使う。 */
  texts: Set<string>
}

type Pressable = { label: string | null; line: number; start: number; end: number; code: string }
type FileReading = { pressables: Pressable[]; texts: string[] }

const SOURCE_ROOT = 'apps/web/src/'
const APP_ROOT = SOURCE_ROOT + 'app/'
const LIFF_ROOT = 'apps/liff/src/'
// 選択肢の名前などは共有の型と一緒に置かれ、画面はそれを受け取って出す。
const SHARED_ROOT = 'packages/shared/src/'
// お店の人が開かない画面。運営の画面・見た目の点検・開発用。
const HIDDEN_ROUTE = /^\/(?:ops|visual-qa|dev|preview)(?:\/|$)/
// 外枠は運営の画面の枠も読み込む。お店の画面から使っていなければ、お店の人には出ない。
const OPERATOR_PART = /^apps\/web\/src\/(?:components|v8)\/ops\//
/** どの画面にも出る物の、画面の印。 */
export const EVERY_SCREEN = '*'
const PRESSABLE_TAG = /^(?:button|a|summary|Switch|Toggle|MenuItem|ActionMenuItem|.*(?:Button|Link|Toggle|Switch))$/
// 行や欄そのものに onClick が付いた物は、中のボタンと二重に数えない。
const CONTAINER_TAG = /^(?:div|span|li|tr|td|section)$/
const TAB_TAG = /Tab|Segment|SwitchBar/
const LABEL_PROPS = ['confirmLabel', 'actionLabel', 'primaryLabel', 'submitLabel', 'saveLabel', 'cancelLabel', 'buttonLabel', 'createLabel']
const MENU_ACTION = /^(?:onSelect|onClick|onPress|action|run)$/
const HANDLER_NAME = /^(?:on[A-Z]\w*|action|run)$/
const JAPANESE = /[ぁ-んァ-ヶ一-龠]/
const MAX_LABEL_LENGTH = 40

const digest = (text: string, length: number): string => createHash('sha256').update(text).digest('hex').slice(0, length)
const isLabel = (text: string): boolean => JAPANESE.test(text) && text.length <= MAX_LABEL_LENGTH
const codeOf = (node: ts.Node): string => node.getText().replace(/\s+/g, '')

const shortPath = (path: string): string => path.startsWith(LIFF_ROOT) ? 'liff/' + path.slice(LIFF_ROOT.length) : path.slice(SOURCE_ROOT.length)

/** 管理画面と、そこから使うお客さま側の部品・共有の文字の TypeScript を読む。通信も書き込みもしない。 */
export function readWebSources(root: string): SourceMap {
  const files: SourceMap = new Map()
  const walk = (folder: string): void => {
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const path = posix.join(folder, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.tsx?$/.test(entry.name) && !/\.(?:test|spec)\.tsx?$/.test(entry.name)) files.set(path, readFileSync(join(root, path), 'utf8'))
    }
  }
  for (const folder of [SOURCE_ROOT, LIFF_ROOT, SHARED_ROOT]) if (existsSync(join(root, folder))) walk(folder)
  return files
}

/** 式の中から、画面に出うる文字を集める。条件で変わる時は両方、差し込みは「〇」にする。 */
function displayedTexts(node: ts.Node | undefined): string[] {
  if (!node) return []
  if (ts.isStringLiteralLike(node)) return [node.text]
  if (ts.isJsxText(node)) {
    const text = node.text.replace(/\s+/g, ' ').trim()
    return text ? [text] : []
  }
  if (ts.isTemplateExpression(node)) return [templateText(node)]
  if (ts.isConditionalExpression(node)) return [...displayedTexts(node.whenTrue), ...displayedTexts(node.whenFalse)]
  if (ts.isParenthesizedExpression(node) || ts.isJsxExpression(node)) return displayedTexts(node.expression)
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind
    const fallback = operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken
    return [
      ...(fallback ? displayedTexts(node.left) : []),
      ...(operator === ts.SyntaxKind.EqualsEqualsEqualsToken ? [] : displayedTexts(node.right)),
    ]
  }
  if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return node.children.flatMap(displayedTexts)
  return []
}

function templateText(node: ts.TemplateExpression): string {
  return node.head.text + node.templateSpans.map(span => '〇' + span.literal.text).join('')
}

function attributeOf(attributes: ts.JsxAttributes, name: string): ts.JsxAttribute | undefined {
  return attributes.properties.find((property): property is ts.JsxAttribute => ts.isJsxAttribute(property) && property.name.getText() === name)
}

const attributeTexts = (attributes: ts.JsxAttributes, name: string): string[] => displayedTexts(attributeOf(attributes, name)?.initializer)

function childTexts(element: ts.JsxElement): string[] {
  const texts = element.children.flatMap(displayedTexts)
  // 「保存」「保存中」のように条件で入れ替わる文字は別々に、並んで出る文字は1つにつなぐ。
  const switches = element.children.some(child => ts.isJsxExpression(child) && !!child.expression && ts.isConditionalExpression(child.expression))
  return texts.length > 1 && !switches ? [texts.join('')] : texts
}

function elementTexts(node: ts.JsxElement | ts.JsxSelfClosingElement, attributes: ts.JsxAttributes): string[] {
  const spoken = attributeTexts(attributes, 'aria-label')
  if (spoken.length) return spoken
  const inside = ts.isJsxElement(node) ? childTexts(node) : []
  return inside.length ? inside : [...attributeTexts(attributes, 'label'), ...attributeTexts(attributes, 'title')]
}

function propertyOf(node: ts.ObjectLiteralExpression, name: RegExp): ts.PropertyAssignment | undefined {
  return node.properties.find((property): property is ts.PropertyAssignment => ts.isPropertyAssignment(property) && name.test(property.name.getText()))
}

function bindsName(name: ts.BindingName, wanted: string): boolean {
  if (ts.isIdentifier(name)) return name.text === wanted
  return name.elements.some(element => ts.isBindingElement(element) && bindsName(element.name, wanted))
}

const isFunction = (node: ts.Node | undefined): node is ts.ArrowFunction | ts.FunctionExpression => !!node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node))

/** 名前が指す関数を、使っている場所から外側へ向かって探す。引数や分割代入なら、外から来た物なので追わない。 */
function functionNamed(from: ts.Node, name: string): ts.Node | undefined {
  for (let scope: ts.Node | undefined = from.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some(parameter => bindsName(parameter.name, name))) return undefined
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue
    for (const statement of scope.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement
      if (!ts.isVariableStatement(statement)) continue
      const declaration = statement.declarationList.declarations.find(item => bindsName(item.name, name))
      if (!declaration) continue
      const value = declaration.initializer
      // useCallback などで包んだ関数も、中身は同じファイルにある。
      const wrapped = !!value && ts.isCallExpression(value) && value.arguments.some(isFunction)
      return ts.isIdentifier(declaration.name) && (isFunction(value) || wrapped) ? value : undefined
    }
  }
  return undefined
}

/** `save` と、`() => void save()` のように呼ぶだけの書き方から、呼び先の名前を取り出す。 */
function calledName(node: ts.Node | undefined): ts.Identifier | undefined {
  if (!node) return undefined
  if (ts.isIdentifier(node)) return node
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return calledName(node.expression)
  if (!isFunction(node)) return undefined
  let body: ts.Node | undefined = node.body
  if (ts.isBlock(body)) {
    const only: ts.Statement | undefined = body.statements.length === 1 ? body.statements[0] : undefined
    body = only && (ts.isExpressionStatement(only) || ts.isReturnStatement(only)) ? only.expression : undefined
  }
  while (body && (ts.isVoidExpression(body) || ts.isAwaitExpression(body) || ts.isParenthesizedExpression(body))) body = body.expression
  return body && ts.isCallExpression(body) && ts.isIdentifier(body.expression) ? body.expression : undefined
}

function handlerCode(owner: ts.JsxAttributes | ts.ObjectLiteralExpression): string {
  const codes = new Set<string>()
  for (const property of owner.properties) {
    if (!ts.isJsxAttribute(property) && !ts.isPropertyAssignment(property)) continue
    if (!HANDLER_NAME.test(property.name.getText())) continue
    const target = calledName(property.initializer)
    const found = target && functionNamed(target, target.text)
    if (found) codes.add(codeOf(found))
  }
  return [...codes].join('\n')
}

function readFile(file: string, source: string): FileReading {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const pressables: Pressable[] = []
  const texts: string[] = []

  /** span の文字と、押した時に動く関数の中身を合わせた物が、見直しの目印になる。 */
  const add = (labels: string[], span: ts.Node, owner: ts.JsxAttributes | ts.ObjectLiteralExpression, keepUnlabeled = false): void => {
    const usable = labels.filter(isLabel).map(label => label.trim())
    if (!usable.length && !keepUnlabeled) return
    const start = span.getStart()
    const base = { line: ast.getLineAndCharacterOfPosition(start).line + 1, start, end: span.end, code: codeOf(span) + handlerCode(owner) }
    for (const label of usable.length ? usable : [null]) pressables.push({ ...base, label })
  }

  const addTabs = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) add(displayedTexts(propertyOf(node, /^(?:label|title)$/)?.initializer), node, node)
    ts.forEachChild(node, addTabs)
  }

  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node) || ts.isStringLiteralLike(node)) texts.push(...displayedTexts(node))
    else if (ts.isTemplateExpression(node)) texts.push(templateText(node))

    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node
      const attributes = opening.attributes
      const tag = opening.tagName.getText().split('.').at(-1)!
      if (PRESSABLE_TAG.test(tag) || attributeOf(attributes, 'onClick') && !CONTAINER_TAG.test(tag)) add(elementTexts(node, attributes), node, attributes, true)
      if (TAB_TAG.test(tag)) addTabs(attributes)
      // 窓の「決定」などは、窓の本文が変わっただけで見直しにならないよう、書き出しのタグだけを見る。
      for (const name of LABEL_PROPS) add(attributeTexts(attributes, name), opening, attributes)
    }
    if (ts.isObjectLiteralExpression(node)) {
      const label = propertyOf(node, /^label$/)
      const acts = node.properties.some(property => !!property.name && MENU_ACTION.test(property.name.getText()))
      if (label && (acts || propertyOf(node, /^href$/))) add(displayedTexts(label.initializer), node, node)
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return { pressables, texts }
}

function routeOf(page: string): string {
  const folders = page.slice(APP_ROOT.length).split('/').slice(0, -1)
  return '/' + folders.filter(name => !name.startsWith('(')).join('/')
}

/** 入口のファイルが出る画面。お店の人が開かない入口なら無し。 */
function screensOfEntry(path: string, pages: string[]): string[] {
  const entry = path.startsWith(APP_ROOT) ? /\/(page|layout|not-found)\.tsx$/.exec(path)?.[1] : undefined
  if (!entry) return []
  const route = routeOf(path)
  if (HIDDEN_ROUTE.test(route)) return []
  if (entry === 'page') return [route]
  // 途中のフォルダの外枠は、その下の画面にだけ出る。
  return route === '/' ? [EVERY_SCREEN] : pages.filter(page => page === route || page.startsWith(route + '/'))
}

/**
 * 画面と外枠（layout・「ページが見つかりません」）の入口から import をたどり、そのファイルを使う画面を集める。
 * 外枠から届くファイルは、どの画面にも出る物として扱う。
 */
function screensByFile(files: SourceMap): Map<string, Set<string>> {
  const resolveModule = moduleResolver(files)
  const links = new Map<string, string[]>()
  const linksOf = (file: string): string[] => {
    let found = links.get(file)
    if (!found) {
      found = importsOf(file, files.get(file)!).flatMap(edge => edge.typeOnly ? [] : resolveModule(file, edge.specifier) ?? [])
      links.set(file, found)
    }
    return found
  }
  const isPage = (path: string): boolean => path.startsWith(APP_ROOT) && path.endsWith('/page.tsx')
  const pageFiles = [...files.keys()].filter(isPage)
  const pages = pageFiles.map(routeOf).filter(route => !HIDDEN_ROUTE.test(route))
  const screens = new Map<string, Set<string>>()
  // 運営用の部品を見分けるため、画面から届く物を先に全部調べてから、外枠をたどる。
  for (const entry of [...pageFiles, ...[...files.keys()].filter(path => !isPage(path))]) {
    const routes = screensOfEntry(entry, pages)
    if (!routes.length) continue
    const seen = new Set<string>(), waiting = [entry]
    while (waiting.length) {
      const file = waiting.pop()!
      if (seen.has(file) || !isPage(entry) && !screens.has(file) && OPERATOR_PART.test(file)) continue
      seen.add(file)
      const used = screens.get(file) ?? new Set()
      for (const route of routes) used.add(route)
      screens.set(file, used)
      waiting.push(...linksOf(file))
    }
  }
  return screens
}

function buttonsOf(file: string, routes: string[], pressables: Pressable[]): ButtonItem[] {
  const groups = new Map<string, Pressable[]>()
  for (const item of pressables) {
    const key = item.label ?? '?' + digest(item.code, 8)
    const group = groups.get(key) ?? []
    // 同じ物が「切り替え」と「行き先」の両方の形で見つかることがある。
    if (!group.some(other => other.start === item.start && other.end === item.end)) group.push(item)
    groups.set(key, group)
  }
  return [...groups.values()].map(group => {
    const { label, line } = group[0]
    const revision = digest(label === null ? group[0].code : group.map(item => item.code).join('\n'), 8)
    return { id: 'b' + digest(`${file}|${label ?? '?' + revision}`, 10), revision, file, line, label, routes }
  })
}

/** 画面に出る押せる物の一覧。ファイルの中身だけで決まり、行が動いただけでは id も revision も変わらない。 */
export function buttonInventory(files: SourceMap): ScreenInventory {
  const buttons: ButtonItem[] = [], texts = new Set<string>()
  const screens = [...screensByFile(files)].sort(([a], [b]) => a < b ? -1 : 1)
  for (const [path, routes] of screens) {
    const reading = readFile(path, files.get(path)!)
    for (const text of reading.texts) texts.add(text)
    buttons.push(...buttonsOf(shortPath(path), routes.has(EVERY_SCREEN) ? [EVERY_SCREEN] : [...routes].sort(), reading.pressables))
  }
  for (const [path, source] of files) {
    if (path.startsWith(SHARED_ROOT)) for (const text of readFile(path, source).texts) texts.add(text)
  }
  return { buttons, texts }
}
