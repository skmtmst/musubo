#!/usr/bin/env node
/**
 * 型の対応表（docs/v8-pattern-catalog.md）の機械の表 v8-pattern-catalog.json を読み、
 * 型ごとに「持ち主（正の部品）以外で同じ形を作っている所」を探す。
 *
 *   node scripts/visual-qa/v8-pattern-audit.mjs \
 *     --code /path/to/line-harness --pen ~/lh-work/design/v8/html \
 *     --out ~/lh-work/design/v8/review/pattern-audit-run [--only card,kpi-band] [--top 15]
 *
 * 型ごとに4つを数える。
 *   (a) 手書き：持ち主以外で同じ形を作っている所（コードの目印。file:line）
 *   (b) 上書き：画面が部品の見た目を上書きしている所
 *       - 部品に className / style を渡している（JSX）
 *       - 画面の .module.css が部品の中身を子孫・属性・:global で塗り直している
 *   (c) 直書き：画面の CSS に色・大きさ・角丸・影を変数なしで書いている所（型は selector の手がかりで割り当て、
 *       当たらない分は「（型なし）」）
 *   (d) Pen：板で持ち主の部品を切り離した・見た目を上書きした所（部品と同じ名前の写しどうしを比べ、一番多い値と違う所。
 *       部品の板の html は古いことがあるため。文字・件数・データの違いは数えない）、と手描きの目印（板 ID）
 * 効く範囲：持ち主の部品を読んでいる画面側のファイル数・機能の数、Pen は部品を置いている板の数。
 *
 * 出力：<out>/pattern-audit.json と <out>/pattern-audit.md。数は「候補」なので、直す前に目で確かめる。
 */
import { readFileSync, readdirSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import ts from 'typescript'
import { dirname, join, relative, resolve, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { cssConsumerIndex, selectorTargetsNative, selectorIsCoordinateOverlay } from './pattern-css-evidence.mjs'
import { clearSourceEvidence, sourceEvidence } from './pattern-source-evidence.mjs'

import { componentFile, componentImportMatches, componentMatches, componentCalls, createComponentScanCache } from './pattern-component-evidence.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_CATALOG = join(HERE, 'v8-pattern-catalog.json')

function nonInteractiveAttributes(opening, allowRef = false) {
  return opening.attributes.properties.every(attribute => ts.isJsxAttribute(attribute)
    && (allowRef && attribute.name.getText() === 'ref' || !/^(role|tabindex|ref|contenteditable|on)/i.test(attribute.name.getText())))
}

function nonInteractiveCall(opening) {
  return nonInteractiveAttributes(opening) && opening.attributes.properties.every(attribute => {
    if (/ref$/i.test(attribute.name.getText())) return false
    const expression = attribute.initializer && ts.isJsxExpression(attribute.initializer) ? attribute.initializer.expression : null
    return !expression || !ts.isArrowFunction(expression) && !ts.isFunctionExpression(expression)
  })
}

function staticFrameDeclaration(codeRoot, imported, fromFile, seen = new Set()) {
  const file = componentFile(codeRoot, imported, fromFile)
  if (!file || seen.has(`${file}:${imported.name}`)) return null
  seen.add(`${file}:${imported.name}`)
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  for (const declaration of source.statements) {
    if (ts.isFunctionDeclaration(declaration) && declaration.name?.text === imported.name) return { file, source, declaration }
    if (!ts.isExportDeclaration(declaration) || !declaration.moduleSpecifier || !ts.isStringLiteral(declaration.moduleSpecifier) || !declaration.exportClause || !ts.isNamedExports(declaration.exportClause)) continue
    const binding = declaration.exportClause.elements.find(element => element.name.text === imported.name)
    if (!binding) continue
    const result = staticFrameDeclaration(codeRoot, { path: declaration.moduleSpecifier.text, name: binding.propertyName?.text ?? binding.name.text }, file, seen)
    if (result) return result
  }
  return null
}

/** 正本の静的なdiv wrapperだけを認め、任意の操作部品へ例外を広げない。 */
function isStaticOwnerFrame(codeRoot, imported, owners, fromFile, callOpening) {
  if (!isRegisteredComponent(codeRoot, imported, owners, fromFile)) return false
  const resolved = staticFrameDeclaration(codeRoot, imported, fromFile)
  if (!resolved || !owners.files.includes(relative(codeRoot, resolved.file).replaceAll('\\', '/')) || !owners.components.includes(resolved.declaration.name?.text)) return false
  const { source, declaration } = resolved
  if (!declaration?.body || declaration.parameters.length !== 1 || !ts.isObjectBindingPattern(declaration.parameters[0].name)) return false
  const bindings = declaration.parameters[0].name.elements
  const childBindings = bindings.filter(binding => (binding.propertyName?.getText(source) ?? binding.name.getText(source)) === 'children')
  if (bindings.some(binding => binding.dotDotDotToken) || childBindings.length !== 1 || !ts.isIdentifier(childBindings[0].name)) return false
  const childName = childBindings[0].name.text
  const statements = declaration.body.statements
  if (statements.some(node => !ts.isVariableStatement(node) && !ts.isReturnStatement(node))) return false
  let activeInitializer = false
  const inspectInitializer = node => {
    if (ts.isCallExpression(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) activeInitializer = true
    ts.forEachChild(node, inspectInitializer)
  }
  statements.filter(ts.isVariableStatement).forEach(inspectInitializer)
  if (activeInitializer) return false
  const returns = statements.filter(ts.isReturnStatement)
  const root = returns.length === 1 ? returns[0].expression : null
  if (!root || !ts.isJsxElement(root) || root.openingElement.tagName.getText(source) !== 'div' || !nonInteractiveAttributes(root.openingElement, true)) return false
  const ref = root.openingElement.attributes.properties.find(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(source) === 'ref')
  if (ref) {
    const expression = ref.initializer && ts.isJsxExpression(ref.initializer) ? ref.initializer.expression : null
    if (!expression || !ts.isIdentifier(expression)) return false
    const binding = bindings.find(element => ts.isIdentifier(element.name) && element.name.text === expression.text && !element.initializer)
    if (!binding) return false
    const prop = binding.propertyName?.getText(source) ?? binding.name.getText(source)
    if (callOpening.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText() === prop)) return false
    let references = 0
    const inspectRef = node => { if (ts.isIdentifier(node) && node.text === expression.text) references++; ts.forEachChild(node, inspectRef) }
    inspectRef(declaration.body)
    if (references !== 1) return false
  }
  const children = root.children.filter(child => !ts.isJsxText(child) || child.text.trim())
  if (children.length !== 1 || !ts.isJsxExpression(children[0]) || !children[0].expression || !ts.isIdentifier(children[0].expression) || children[0].expression.text !== childName) return false
  let reads = 0, indirect = false
  const inspect = node => {
    if (ts.isIdentifier(node) && node.text === childName) reads++
    if (ts.isIdentifier(node) && node.text === 'arguments') indirect = true
    ts.forEachChild(node, inspect)
  }
  inspect(declaration.body)
  return reads === 1 && !indirect
}

// 実会話の入口は、登録された受信箱の会話枠へ描画を渡す。名前だけでスマホ見本としない。
function rendersInboxConversation(codeRoot, imported, owners, fromFile) {
  const file = componentFile(codeRoot, imported, fromFile)
  if (!file) return false
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node)
    && (imported.name === 'default' ? node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword) : node.name?.text === imported.name))
  if (!declaration?.body) return false
  const proof = sourceEvidence(relative(codeRoot, file), source.text, declaration.getStart(source))
  let unsafe = false
  const inspect = node => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && proof.returnTags.includes(node.tagName.getText(source))) {
      unsafe ||= node.attributes.properties.some(prop => ts.isJsxSpreadAttribute(prop)
        || ts.isJsxAttribute(prop) && ['className', 'style'].includes(prop.name.getText(source)))
    }
    if (ts.isIdentifier(node) && proof.returnTags.includes(node.text)
      && !((ts.isJsxOpeningElement(node.parent) || ts.isJsxClosingElement(node.parent) || ts.isJsxSelfClosingElement(node.parent)) && node.parent.tagName === node)) unsafe = true
    ts.forEachChild(node, inspect)
  }
  declaration.parameters.forEach(inspect)
  inspect(declaration.body)
  return !unsafe && proof.returnTags.length > 0 && proof.returnTags.every(tag => isRegisteredComponent(codeRoot, proof.imports[tag], owners, file))
}

function isRegisteredComponent(codeRoot, imported, owners, fromFile, seen = new Set(), staticAttribute) {
  const file = componentFile(codeRoot, imported, fromFile)
  if (!file || imported.members?.length || seen.has(`${file}:${imported.name}`)) return false
  seen.add(`${file}:${imported.name}`)
  const rel = relative(codeRoot, file).replaceAll('\\', '/')
  if (owners.files.includes(rel) && owners.components.includes(imported.name)) return true
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  for (const node of source.statements) {
    if (owners.files.includes(rel) && imported.name === 'default' && ts.isFunctionDeclaration(node)
      && owners.components.includes(node.name?.text) && node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword)) return true
    // 持ち主の同じファイルの入口がhelpを題へそのまま一度だけ渡す場合も、説明文字は操作ではない。
    // helpをボタンや処理にも使う入口、別ファイルの自作、JSXの操作そのものは対象にしない。
    if (staticAttribute === 'help' && owners.files.includes(rel) && ts.isFunctionDeclaration(node)
      && node.name?.text === imported.name && node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
      && node.body && node.parameters.length > 0 && ts.isObjectBindingPattern(node.parameters[0].name)) {
      const bindings = node.parameters[0].name.elements.filter(element => !element.dotDotDotToken && (element.propertyName?.getText(source) ?? element.name.getText(source)) === 'help')
      const binding = bindings[0]
      if (bindings.length === 1 && binding && ts.isIdentifier(binding.name)) {
        const name = binding.name.text
        const imports = sourceEvidence(rel, source.text, node.body.getStart(source))?.imports ?? {}
        let reads = 0, forwarded = false, indirect = false
        const visit = child => {
          if (ts.isIdentifier(child) && child.text === 'arguments') indirect = true
          if (ts.isIdentifier(child) && child.text === name && !(ts.isJsxAttribute(child.parent) && child.parent.name === child)) reads++
          if (ts.isJsxAttribute(child) && child.name.getText(source) === 'help' && child.initializer && ts.isJsxExpression(child.initializer)
            && child.initializer.expression && ts.isIdentifier(child.initializer.expression) && child.initializer.expression.text === name) {
            const tag = child.parent.parent.tagName.getText(source)
            let shadowed = false, interactive = false
            const checkTag = candidate => {
              if (ts.isIdentifier(candidate) && candidate.text === tag
                && !((ts.isJsxOpeningElement(candidate.parent) || ts.isJsxClosingElement(candidate.parent) || ts.isJsxSelfClosingElement(candidate.parent)) && candidate.parent.tagName === candidate)) shadowed = true
              ts.forEachChild(candidate, checkTag)
            }
            node.parameters.forEach(checkTag)
            checkTag(node.body)
            for (let ancestor = child.parent.parent.parent; ancestor && ancestor !== node; ancestor = ancestor.parent) {
              if (!ts.isJsxElement(ancestor)) continue
              const opening = ancestor.openingElement
              const ancestorTag = opening.tagName.getText(source)
              const staticHtml = ['div', 'section', 'main', 'article', 'header', 'footer', 'aside', 'span', 'p', 'ul', 'ol', 'li'].includes(ancestorTag)
              let ancestorShadowed = false
              const checkAncestor = candidate => {
                if (ts.isIdentifier(candidate) && candidate.text === ancestorTag
                  && !((ts.isJsxOpeningElement(candidate.parent) || ts.isJsxClosingElement(candidate.parent) || ts.isJsxSelfClosingElement(candidate.parent)) && candidate.parent.tagName === candidate)) ancestorShadowed = true
                ts.forEachChild(candidate, checkAncestor)
              }
              node.parameters.forEach(checkAncestor)
              checkAncestor(node.body)
              if (!nonInteractiveCall(opening) || !(staticHtml || !ancestorShadowed && isStaticOwnerFrame(codeRoot, imports[ancestorTag], owners, file, opening))) interactive = true
            }
            forwarded ||= !shadowed && !interactive && isRegisteredComponent(codeRoot, imports[tag], owners, file, new Set(seen))
          }
          ts.forEachChild(child, visit)
        }
        visit(node.body)
        if (forwarded && reads === 1 && !indirect) return true
      }
    }
    if (!ts.isExportDeclaration(node) || !node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier) || !node.exportClause || !ts.isNamedExports(node.exportClause)) continue
    const exported = node.exportClause.elements.find(binding => binding.name.text === imported.name)
    if (exported && isRegisteredComponent(codeRoot, { path: node.moduleSpecifier.text, name: exported.propertyName?.text ?? exported.name.text }, owners, file, seen, staticAttribute)) return true
  }
  return false
}

const CODE_ROOTS = ['apps/web/src', 'apps/liff/src']
const CODE_EXT = /\.(tsx?|css)$/
const SKIP_DIRS = new Set(['node_modules', '.next', 'out', 'dist', 'coverage', '.turbo'])
const VOID_TAGS = new Set(['img', 'br', 'hr', 'input', 'meta', 'link', 'source', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse', 'use', 'stop'])
const NO_TYPE = '（型なし）'

function expandHome(p) {
  return p && p.startsWith('~/') ? join(homedir(), p.slice(2)) : p
}

function rx(source, flags = '') {
  try {
    return new RegExp(source, flags)
  } catch (error) {
    throw new Error(`正規表現が読めない: /${source}/ (${error.message})`)
  }
}

export function loadCatalog(path = DEFAULT_CATALOG) {
  const catalog = JSON.parse(readFileSync(path, 'utf8'))
  return compileCatalog(catalog)
}

export function compileCatalog(catalog) {
  const g = catalog.global ?? {}
  catalog._global = {
    excludeFiles: (g.code?.excludeFiles ?? []).map((s) => rx(s)),
    excludeLine: (g.code?.excludeLine ?? []).map((s) => rx(s)),
    hardcodeExcludeFiles: (g.code?.hardcodeExcludeFiles ?? []).map((s) => rx(s)),
    penExcludeBoards: (g.pen?.excludeBoards ?? []).map((s) => rx(s)),
    penAncestorNot: (g.pen?.ancestorNot ?? []).map((s) => rx(s)),
    penCompare: g.pen?.compareProps ?? ['background-color', 'outline', 'box-shadow', 'border-radius'],
  }
  for (const pattern of catalog.patterns) compilePattern(pattern, catalog)
  return catalog
}

/** JSON の文字列を RegExp にしておく（読めない式はここで落とす）。 */
export function compilePattern(pattern, catalog = { _global: { excludeFiles: [], excludeLine: [], penExcludeBoards: [], penAncestorNot: [] } }) {
  const code = pattern.code ?? {}
  const owner = pattern.owner?.code ?? {}
  const glob = catalog._global
  const inboxOwner = catalog.patterns?.find(p => p.id === 'inbox-frame')?.owner?.code
  const components = owner.components ?? []
  pattern._code = {
    inboxConversationOwners: { files: inboxOwner?.files ?? [], components: (inboxOwner?.components ?? []).filter(name => name === 'InboxConversationPane') },
    inboxSearchOwners: { files: inboxOwner?.files ?? [], components: (inboxOwner?.components ?? []).filter(name => name === 'InboxListSearch') },
    choiceOwners: catalog.patterns?.find(p => p.id === 'action-list')?.owner?.code ?? { files: [], components: [] },
    headingOwners: catalog.patterns?.find(p => p.id === 'page-head')?.owner?.code ?? { files: [], components: [] },
    tableOwners: catalog.patterns?.find(p => p.id === 'table')?.owner?.code ?? { files: [], components: [] },
    excludeFiles: [...glob.excludeFiles, ...(code.excludeFiles ?? []).map((s) => rx(s)), ...(owner.files ?? []).map((f) => rx(`${escapeRe(f)}$`))],
    ownerFiles: (owner.files ?? []).map((f) => rx(`${escapeRe(f)}$`)),
    canonicalUse: code.canonicalUse ? rx(code.canonicalUse) : (components.length ? rx(`<(${components.map(escapeRe).join('|')})\\b|\\b(${components.map(escapeRe).join('|')})\\(`) : null),
    // 部品に className / style を渡す（JSX の中の => は通す）
    propOverride: components.length ? rx(`<(${components.map(escapeRe).join('|')})\\b(?:[^<>]|=>){0,800}?\\s(className|style)=`, 'gm') : null,
    overrideSelectors: (code.overrideSelectors ?? []).map((s) => rx(s, 'i')),
    selectorHint: code.selectorHint ? rx(code.selectorHint, 'i') : null,
    excludeLine: [...glob.excludeLine, ...(code.excludeLine ?? []).map((s) => rx(s))],
    signals: (code.signals ?? []).map((signal) => ({
      ...signal,
      _re: signal.re ? rx(signal.re, 'gm') : null,
      _file: signal.files ? rx(signal.files) : null,
      _all: (signal.css?.all ?? []).map((s) => rx(s, 'i')),
      _none: (signal.css?.none ?? []).map((s) => rx(s, 'i')),
    })),
  }
  const liffComponents = pattern.owner?.liff?.components ?? []
  pattern._liffPropOverride = liffComponents.length ? rx(`<(${liffComponents.map(escapeRe).join('|')})\\b(?:[^<>]|=>){0,800}?\\s(className|style)=`, 'gm') : null
  const pen = pattern.pen ?? {}
  pattern._pen = {
    excludeBoards: [...glob.penExcludeBoards, ...(pen.excludeBoards ?? []).map((s) => rx(s))],
    ancestorNot: [...glob.penAncestorNot, ...(pen.ancestorNot ?? []).map((s) => rx(s))],
    markers: (pen.markers ?? []).map((marker) => ({
      ...marker,
      _name: marker.name ? rx(marker.name) : null,
      _nameNot: marker.nameNot ? rx(marker.nameNot) : null,
      _style: (marker.style ?? []).map((s) => rx(s)),
      _styleNot: (marker.styleNot ?? []).map((s) => rx(s)),
      _text: marker.text ? rx(marker.text) : null,
      _textNot: marker.textNot ? rx(marker.textNot) : null,
      _ancestor: marker.ancestor ? rx(marker.ancestor) : null,
    })),
  }
  return pattern
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function walkFiles(root, test = CODE_EXT) {
  const out = []
  if (!existsSync(root)) return out
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) visit(path)
      else if (test.test(entry.name)) out.push(path)
    }
  }
  visit(root)
  return out.sort()
}

/** 置き場で分ける。shared＝持ち主の側（共通部品・型・外側・LIFF の部品）。 */
export function scopeOf(rel) {
  if (/\/components\/(shared|templates|layout|ui)\//.test(rel) || rel.startsWith('apps/liff/src/components/')) return rel.startsWith('apps/liff/') ? 'liff-shared' : 'shared'
  if (rel.startsWith('apps/liff/')) return 'liff'
  if (rel.includes('/src/v8/') || /-v8(\.module)?\.(tsx|css)$/.test(rel)) return 'v8'
  return 'other'
}

const isOwnerSide = (scope) => scope === 'shared' || scope === 'liff-shared'

/** 直すと効く画面のまとまり（機能）の名前。 */
export function featureOf(rel) {
  let m = rel.match(/apps\/web\/src\/v8\/([^/]+)/)
  if (m) return `v8/${m[1]}`
  m = rel.match(/apps\/web\/src\/app\/((?:\([^)]*\)\/)?[^/]+)/)
  if (m) return `app/${m[1]}`
  m = rel.match(/apps\/web\/src\/components\/([^/]+)/)
  if (m) return `components/${m[1]}`
  m = rel.match(/apps\/liff\/src\/([^/]+(?:\/[^/]+)?)/)
  if (m) return `liff/${m[1]}`
  return rel
}

function lineAt(content, index) {
  let line = 1
  for (let i = 0; i < index && i < content.length; i += 1) if (content.charCodeAt(i) === 10) line += 1
  return line
}

function ownedReturn(proof, pattern) {
  return proof?.returnTags?.length && proof.returnTags.every(tag => {
    const imported = proof.imports?.[tag]
    return imported?.path.startsWith('@/components/shared/') && pattern.owner?.code?.components?.includes(imported.name === 'default' ? tag : imported.name)
  })
}

const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|\{\s*\/\*)/

/** V8を固定した前後で、値を変えず範囲の印だけ外した規則を同一視する。 */
export function canonicalTheme(selector) {
  return selector.replace(/\[data-theme\s*=\s*(['"])v8\1\]/g, ':root').replace(/\s+/g, ' ').trim()
}

export function canonicalSelector(selector) {
  return canonicalTheme(selector)
    .replace(/^:global\(:root\)\s+/, '')
    .replace(/^:root\s+/, '')
    .replace(/:global\(:root\s+/g, ':global(')
}

/** 効かなくなった旧テーマと、V8が上書きしていた同じユーティリティを解く。 */
export function canonicalClassExpression(expression) {
  return expression.replace(/(['"])([^'"]*)\1/g, (_, quote, text) => {
    const tokens = text.split(/\s+/).filter(Boolean).filter(token => !/^v[3467]:/.test(token))
    const group = token => {
      const parts = token.split(':')
      const utility = parts.pop()
      const property = utility.match(/^(top|right|bottom|left|inset(?:-[xy])?|h|min-h|max-h|w|min-w|max-w|p[trblxy]?|m[trblxy]?|gap(?:-[xy])?)-/)?.[1]
      return property ? `${parts.join(':')}:${property}` : null
    }
    const v8 = tokens.filter(token => token.startsWith('v8:')).map(token => token.slice(3))
    const overrides = new Set(v8.map(group).filter(Boolean))
    const active = tokens.filter(token => !token.startsWith('v8:') && !overrides.has(group(token)))
    return `${quote}${[...active, ...v8].sort().join(' ')}${quote}`
  }).replace(/\s+/g, ' ').trim()
}

/** CSS を規則ごとに分ける（@media の中も拾う）。コメントは空白にして行の番号を保つ。 */
export function cssRules(content) {
  const clean = content.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  const rules = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = re.exec(clean))) {
    const selector = m[1].trim()
    if (!selector || selector.startsWith('@')) continue
    const lead = m[1].length - m[1].trimStart().length
    rules.push({ selector, body: m[2], index: m.index + lead, bodyIndex: m.index + m[1].length + 1 })
  }
  return rules
}

/** (a) 1つのファイルに型の目印を当てる。 */
export function scanCodeFile(pattern, rel, content, glob = { excludeFiles: [] }, codeRoot = null, consumers = null, bindings = null, componentMemo = createComponentScanCache()) {
  const p = pattern._code
  if (p.excludeFiles.some((re) => re.test(rel))) return []
  bindings ??= codeRoot ? componentCalls(rel, content, codeRoot, componentMemo) : []
  const usesCanonical = p.canonicalUse ? p.canonicalUse.test(content) : false
  const lines = content.split('\n')
  const hits = []
  const seen = new Set()
  for (const signal of p.signals) {
    if (signal._file && !signal._file.test(rel)) continue
    // ファイル内に正の部品が1つあっても、隣の手書きは消さない。
    // 旧分岐の未使用の部品を消しただけで、既存の候補が突然新規になるのも防ぐ。
    if (signal.css) {
      if (!rel.endsWith('.css')) continue
      for (const rule of cssRules(content)) {
        if (pattern.id === 'media-slot' && signal.id === 'dashed' && /position:\s*absolute\b/.test(rule.body) && selectorIsCoordinateOverlay(rule.selector, consumers)) continue
        const block = `${rule.selector}{${rule.body}}`
        if (!signal._all.every((re) => re.test(block))) continue
        if (signal._none.some((re) => re.test(block))) continue
        const line = lineAt(content, rule.index)
        if (seen.has(line)) continue
        seen.add(line)
        hits.push({ line, signal: signal.id, why: signal.why, identity: JSON.stringify([canonicalSelector(rule.selector), declarations(rule.body)]), text: rule.selector.replace(/\s+/g, ' ').slice(0, 180) })
      }
      continue
    }
    if (!signal._re) continue
    if (signal.ext && !rel.endsWith(signal.ext)) continue
    signal._re.lastIndex = 0
    // 検索欄は実装の宣言名ではなく公開元と束縛で認識する。既存の文字列候補も保持する。
    const signalBindings = signal.component && codeRoot
      ? bindings.filter(call => componentImportMatches(codeRoot, call.imported, signal.component, join(codeRoot, rel), new Set(), componentMemo))
        .map(call => ({ ...call, name: signal.component.name }))
      : bindings
    const nextMatch = componentMatches(signal._re, content, signalBindings)
    let m
    while ((m = nextMatch())) {
      if (m[0].length === 0) { signal._re.lastIndex += 1; continue }
      const len = m.actualLength ?? m[0].length
      const proof = sourceEvidence(rel, content, ['own-label', 'limit-text'].includes(signal.id) ? m.index + len - 1 : m.index, ['own-label', 'limit-text'].includes(signal.id) ? 1 : len)
      if (proof?.comment) continue
      // importは欄の定義ではない。呼出しと定義側のJSXは引き続き検査する。
      if (signal.id === 'two-panels' && proof?.importDeclaration) continue
      if (signal.id === 'raw-button' && (!rel.startsWith('apps/web/src/v8/') || proof?.tag !== 'button' || proof.searchString)) continue
      if (rel.startsWith('apps/liff/') && codeRoot && pattern.owner?.liff
        && isRegisteredComponent(codeRoot, proof?.imports?.[proof.tag], pattern.owner.liff, join(codeRoot, rel))) continue
      if (signal.id === 'limit-text' && proof?.attribute === 'hint' && codeRoot
        && isRegisteredComponent(codeRoot, proof.imports?.[proof.tag], pattern.owner?.code ?? { files: [], components: [] }, join(codeRoot, rel))) continue

      // searchSlot内の検索も正の道具列の中。実在する持ち主へのimportを照合し、隣の手書きは残す。
      if (signal.id === 'search-alone' && codeRoot && proof?.enclosingImports?.some(imported =>
        isRegisteredComponent(codeRoot, imported, pattern.owner?.code ?? { files: [], components: [] }, join(codeRoot, rel)))) continue
      // 受信箱の左列の検索枠も正の持ち主。検索欄から枠までの経路に上書きが無く、束縛が実importに解決する場合だけ認める。
      if (signal.id === 'search-alone' && codeRoot && proof?.cleanEnclosingImports?.some(imported =>
        isRegisteredComponent(codeRoot, imported, p.inboxSearchOwners, join(codeRoot, rel)))) continue
      // 題の型へ直接渡した説明の文字は、操作の手書きとは分ける。
      // help内のbuttonや偽の型は、この照合を通らない。
      if (signal.id === 'own-extra' && proof?.attribute === 'help' && proof.literalAttribute && codeRoot
        && isRegisteredComponent(codeRoot, proof.imports?.[proof.tag], p.headingOwners, join(codeRoot, rel), new Set(), 'help')) continue
      // 正の行うことの選択肢へ渡す label は、押したらの欄の手書きではない。
      // 実在する持ち主への import と JSX のデータの口を両方照合する。
      if (signal.id === 'own-extra' && proof?.literalProperty === 'label' && ['options', 'choices'].includes(proof.attribute) && codeRoot) {
        const imported = proof.imports?.[proof.tag]
        const ownerFile = imported?.path.startsWith('@/') ? 'apps/web/src/' + imported.path.slice(2) + '.tsx' : null
        const ownerName = imported?.name === 'default' ? proof.tag : imported?.name
        if (ownerFile && p.choiceOwners.files.includes(ownerFile) && p.choiceOwners.components.includes(ownerName) && existsSync(join(codeRoot, ownerFile))) continue
      }
      // 共通の欄・浮く面へ渡す読み上げ属性は、その面を画面が手書きした証拠ではない。
      if (proof?.imports?.[proof.tag]?.path.startsWith('@/components/') && codeRoot && existsSync(join(codeRoot, 'apps/web/src', proof.imports[proof.tag].path.slice(2) + '.tsx')) && ['role', 'aria-modal', 'aria-invalid'].includes(proof.attribute) && ['raw-dialog', 'raw-alert', 'own-invalid'].includes(signal.id)) continue
      // 必須・エラーのFieldで正の押したらの欄を包んでも、手書きの選択肢にはならない。
      if (signal.id === 'more' && pattern.owner?.code?.components?.includes(proof?.tag) && proof.imports?.[proof.tag]?.path.startsWith('@/components/shared/') && p.ownerFiles.some(re => re.test('apps/web/src/' + proof.imports[proof.tag].path.slice(2) + '.tsx'))) continue
      if (signal.id === 'own-label' && proof?.readOnlyText && !proof.ancestorTags.some(tag => ['label', 'fieldset'].includes(tag))
        && (['p', 'span'].includes(proof.tag) || codeRoot && (isRegisteredComponent(codeRoot, proof.imports?.[proof.tag], p.headingOwners, join(codeRoot, rel)) || isRegisteredComponent(codeRoot, proof.imports?.[proof.tag], p.tableOwners, join(codeRoot, rel))))) continue
      if (signal.id === 'own-label' && proof?.imports?.[proof.tag]?.path === '@/components/shared/form-controls' && proof.descendantTags?.some(tag => pattern.owner?.code?.components?.includes(tag) && proof.imports?.[tag]?.path.startsWith('@/components/shared/'))) continue
      // 固定の行うことの選択肢は、shared ActionListへ渡す設定。隣の手書きやeditor内のJSXは別に検査する。
      if (signal.id === 'own-extra' && proof?.tag && proof.attribute === 'options'
        && proof.imports?.[proof.tag]?.path === '@/components/shared/fixed-action-list' && codeRoot
        && existsSync(join(codeRoot, 'apps/web/src/components/shared/fixed-action-list.tsx'))) continue
      if (proof?.searchString && ['raw-grid', 'raw-dialog', 'raw-alert', 'raw-check', 'own-listbox'].includes(signal.id)) continue
      if (signal.id === 'own-phone' && proof && (!proof.returnsJsx || proof.declarationReturnsJsx === false)) continue
      if (signal.id === 'own-phone' && ownedReturn(proof, pattern)) continue
      if (signal.id === 'own-phone' && codeRoot && proof?.declarationTags?.length && !proof.declarationOverrides
        && proof.declarationTags.every(tag => rendersInboxConversation(codeRoot, proof.imports[tag], p.inboxConversationOwners, join(codeRoot, rel)))) continue
      // 共通部品だけを組み合わせた詳細パネルは、スマホ枠の自作ではない。
      // import先と正のプレビューを照合し、手書きタグ・見た目の上書き・spreadは残す。
      if (signal.id === 'own-phone' && codeRoot && proof?.declarationTags?.length && !proof.declarationOverrides
        && proof.declarationTags.every(tag => proof.imports?.[tag]?.path.startsWith('@/components/shared/')
          && componentFile(codeRoot, proof.imports[tag], join(codeRoot, rel)))
        && proof.declarationTags.some(tag => isRegisteredComponent(codeRoot, proof.imports[tag], pattern.owner.code, join(codeRoot, rel)))) continue
      if (signal.id === 'own-types' && proof?.payloadType) continue
      // 1行の補足は一括操作の帯ではない。件数の文字だけで判定しない。
      if (signal.id === 'own-bulk' && proof?.tag === 'Field' && proof.attribute === 'note' && /from\s+['"]@\/components\/shared\/form-controls['"]/.test(content)) continue
      if (!proof?.tag && ownedReturn(proof, pattern)) continue
      if (signal.id === 'aside' && proof?.emptyElement && proof.visualPropCount === 0 && ownedReturn(proof, pattern)) continue
      if (signal.id === 'undo' && proof) {
        const tagImport = proof.imports?.[proof.tag]
        if (tagImport?.path === '@/components/shared/button' || (['description', 'title', 'note'].includes(proof.attribute) && tagImport?.path.startsWith('@/components/shared/'))) continue
        if (proof.calls?.some(call => proof.imports?.[call]?.path === '@/components/shared/toast')) continue
      }
      // 共通部品が正式に受け取る「メニュー項目」の役割は、手書きの一覧ではない。
      if (signal.id === 'own-listbox' && proof?.tag && proof.attribute === 'role' && /menuitem/.test(m[0]) && codeRoot) {
        const imported = content.match(new RegExp(`import\\s+[^;\\n]*\\b${escapeRe(proof.tag)}\\b[^;\\n]*from\\s+['"](@/components/shared/[^'"]+)['"]`))
        const owner = imported && safeRead(join(codeRoot, 'apps/web/src', `${imported[1].slice(2)}.tsx`))
        if (owner && /role\?\s*:\s*['"]button['"]\s*\|\s*['"]menuitem['"]/.test(owner)) continue
      }
      if (signal.id === 'own-band' && proof && proof.attribute !== 'className' && !/\b(ViewerBand|ReadOnlyBand)\b/.test(m[0])) continue
      // 正の表の升にroleを指定するのは、手書きの表ではない。
      if (signal.id === 'raw-grid' && pattern.owner?.code?.components?.includes(proof?.tag)) {
        const imported = content.match(new RegExp(`import\\s+[^;\\n]*\\b${escapeRe(proof.tag)}\\b[^;\\n]*from\\s+['"]([^'"]+)['"]`))
        if (imported?.[1].startsWith('@/components/shared/')) continue
      }
      const line = lineAt(content, m.index)
      const raw = lines[line - 1] ?? ''
      const text = raw.trim().slice(0, 180)
      // LIFFは管理画面とは別の正の手順を持つ。名前だけでは許可せず、import先を照合する。
      if (signal.id === 'old-stepper' && m[1] === 'Stepper' && rel.startsWith('apps/liff/')) {
        const imported = content.match(/import\s+Stepper\s+from\s+['"]([^'"]+)['"]/)
        if (imported && imported[1].startsWith('.')) {
          const source = resolve('/', dirname(rel), imported[1]).slice(1).replace(/\.js$/, '.tsx')
          if (p.ownerFiles.some(re => re.test(source))) continue
        }
      }
      // 閲覧帯の外側に残すのは位置だけ。形を持つCSSは引き続き拾う。
      if (signal.id === 'own-band' && rel.endsWith('.css')) {
        const rule = cssRules(content).find((r) => m.index >= r.index && m.index < r.bodyIndex + r.body.length)
        if (rule && !declarations(rule.body).some((d) => LOOK_PROP.test(d.prop))) continue
      }
      // 共通部品を包むだけの配置用divは、手書きの帯ではない。
      if (signal.id === 'own-band' && /^\}\s*>\s*<ReadOnlyNotice\b/.test(content.slice(m.index + m[0].length))) continue
      if (signal.id === 'own-size' && /=\s*(STANDARD_PAGE_SIZES|PAGE_SIZE_SELECT_OPTIONS)\b/.test(raw)) continue
      // 共有の知らせの role は画面が欄の赤表示を手作りした証拠ではない。
      if (signal.id === 'raw-alert' && /^<(Notice|ReadOnlyNotice)\b/.test(content.slice(content.lastIndexOf('<', m.index), m.index))) continue
      if (COMMENT_LINE.test(raw)) continue
      if (p.excludeLine.some((re) => re.test(text))) continue
      const hitKey = proof?.jsxStart ?? m.index
      if (seen.has(hitKey)) continue
      seen.add(hitKey)
      const jsxShape = proof?.tag && /^(<|role=|aria-)/.test(m[0])
      const identity = signal.id === 'raw-dialog' && proof?.dialogIdentity ? proof.dialogIdentity : jsxShape ? proof.shapeIdentity : (signal.id === 'own-size' ? raw.trim() : m[0].split('\n')[0].replace(/\s+/g, ' ').trim())
      hits.push({ line, signal: signal.id, why: signal.why, ...(rel.endsWith('.css') ? { identity: canonicalSelector(raw) } : { identity, sourceUnits: proof?.units }), text })
    }
  }
  return hits.map((hit) => ({ ...hit, file: rel, scope: scopeOf(rel), usesCanonical }))
}

const LOOK_PROP = /^(color|background(-color|-image)?|border(-(top|right|bottom|left))?(-(color|style|width))?|border-radius|outline(-[a-z]+)?|box-shadow|font-(size|weight|family)|line-height|letter-spacing|opacity|fill|stroke|text-decoration)$/
const LOOK_TW = /^(?:[a-z0-9-]+:)*(bg-|text-(?!left\b|right\b|center\b|ellipsis\b|nowrap\b|wrap\b|balance\b|pretty\b)|border(?!-collapse)|rounded|shadow|font-|ring|outline|opacity-|leading-|tracking-|fill-|stroke-)/

/** CSS Modules の import を解く（./ と @/ だけ）。 */
function cssModuleOf(rel, content, codeRoot, read) {
  const m = content.match(/import\s+(\w+)\s+from\s+['"]([^'"]+\.module\.css)['"]/)
  if (!m || !codeRoot) return null
  const spec = m[2]
  const base = spec.startsWith('@/') ? join(codeRoot, 'apps/web/src', spec.slice(2)) : resolve(join(codeRoot, dirname(rel)), spec)
  const css = read(base)
  return css == null ? null : { name: m[1], css }
}

/** そのクラスの規則に見た目（色・枠・角丸・影・文字）を書いているか。幅・余白・並びだけなら見た目ではない（§5）。 */
export function classHasLook(css, className) {
  const re = new RegExp(`\\.${escapeRe(className)}(?![\\w-])`)
  return cssRules(css).some((rule) => re.test(rule.selector) && declarations(rule.body).some((d) => LOOK_PROP.test(d.prop)))
}

/** className / style の中身が見た目を足しているか。 */
export function overrideLooks(kind, expr, module) {
  if (kind === 'style') return /\b(color|background|border|borderRadius|boxShadow|outline|fontSize|fontWeight|opacity)\s*:/.test(expr)
  const tokens = [...expr.matchAll(/['"`]([^'"`]*)['"`]/g)].flatMap((m) => m[1].split(/\s+/)).filter(Boolean)
  if (tokens.some((t) => LOOK_TW.test(t))) return true
  if (module) {
    for (const m of expr.matchAll(new RegExp(`\\b${module.name}(?:\\.(\\w+)|\\[['"]([\\w-]+)['"]\\])`, 'g'))) {
      if (classHasLook(module.css, m[1] ?? m[2])) return true
    }
  }
  return false
}

function propExpression(content, start) {
  const ch = content[start]
  if (ch === '"' || ch === "'") return content.slice(start, content.indexOf(ch, start + 1) + 1)
  if (ch !== '{') return content.slice(start, start + 80)
  let depth = 0
  for (let i = start; i < content.length && i < start + 1200; i += 1) {
    if (content[i] === '{') depth += 1
    else if (content[i] === '}') { depth -= 1; if (depth === 0) return content.slice(start, i + 1) }
  }
  return content.slice(start, start + 400)
}

function classLookRules(expr, module) {
  if (!module) return []
  const classes = [...expr.matchAll(new RegExp(`\\b${module.name}(?:\\.(\\w+)|\\[['"]([\\w-]+)['"]\\])`, 'g'))]
    .map((match) => new RegExp(`\\.${escapeRe(match[1] ?? match[2])}(?![\\w-])`))
  return cssRules(module.css).filter((rule) => classes.some((re) => re.test(rule.selector)))
    .map((rule) => ({ selector: canonicalSelector(rule.selector), look: declarations(rule.body).filter((d) => LOOK_PROP.test(d.prop)) }))
    .filter((rule) => rule.look.length)
}

/** (b) JSX：持ち主の部品に見た目の className / style を渡している所（幅・余白・並びだけのものは数えない）。 */
export function scanPropOverrides(pattern, rel, content, codeRoot = null, read = safeRead, bindings = null) {
  const p = pattern._code
  const propOverride = rel.startsWith('apps/liff/') && pattern.owner?.liff ? pattern._liffPropOverride : p.propOverride
  if (!propOverride || !/\.tsx$/.test(rel) || isOwnerSide(scopeOf(rel))) return []
  bindings ??= codeRoot ? componentCalls(rel, content, codeRoot) : []
  const lines = content.split('\n')
  const module = cssModuleOf(rel, content, codeRoot, read)
  const hits = []
  propOverride.lastIndex = 0
  const nextMatch = componentMatches(propOverride, content, bindings)
  let m
  while ((m = nextMatch())) {
    const len = m.actualLength ?? m[0].length
    const at = m.index + len - m[2].length - 1
    const expr = propExpression(content, m.index + len)
    if (!overrideLooks(m[2], expr, module)) continue
    const line = lineAt(content, at + 1)
    // 行全体を比べると onOpen・detailKey・改行だけの変更も新規になる。
    // 部品・上書きの値・そのクラスの見た目を比べ、CSSの値の変更も見逃さない。
    const visualRules = m[2] === 'className' ? classLookRules(expr, module) : []
    // v7: の効かないクラスを除いただけなら、V8での値は変わらない。
    const value = m[2] === 'className' ? canonicalClassExpression(expr) : expr
    const identity = JSON.stringify([m[1], m[2], value.replace(/\s+/g, ' ').trim(), visualRules])
    hits.push({ file: rel, line, kind: `prop:${m[2]}`, component: m[1], identity, sourceUnits: sourceEvidence(rel, content, m.index)?.units, text: (lines[line - 1] ?? '').trim().slice(0, 180), scope: scopeOf(rel) })
  }
  return hits
}

const cache = new Map()
function safeRead(path) {
  if (cache.has(path)) return cache.get(path)
  let out = null
  try { out = readFileSync(path, 'utf8') } catch { out = null }
  cache.set(path, out)
  return out
}

// 部品の中身へ手を伸ばす書き方：:global(.x)・:global(*)・子の * ・子孫の要素・部品が付ける data-* と型の印
const OVERRIDE_SELECTOR = /:global\(\s*[.*]|>\s*\*|\s\*(?![\w-])|[\s>](button|input|select|textarea|table|thead|tbody|tr|th|td|label|svg|a|li|ul)(?![\w-])|\[data-(variant|tone|size|kind|surface|corner|state|selected|open|active|card-[a-z-]+|template-region|page-template|design-[a-z-]+)|\[(role|aria-[a-z-]+)=/

/** 先頭の範囲指定（見た目の切り替え・型の印・:has）は外して読む。 */
export function stripThemeScope(selector) {
  let s = canonicalTheme(selector)
  for (;;) {
    const next = s.replace(/^\s*:global\(\s*(:root|\[data-page-template[^\]]*\])\s*\)(:has\([^)]*\))?\s*/, '')
    if (next === s) return s.trim()
    s = next
  }
}

function declarations(body) {
  return body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
    const i = d.indexOf(':')
    return i < 0 ? null : { prop: d.slice(0, i).trim().toLowerCase(), value: d.slice(i + 1).trim() }
  }).filter(Boolean)
}

/** (b) CSS：画面の .module.css が部品の中身を塗り直している所。型は overrideSelectors で割り当てる。 */
export function scanCssOverrides(patterns, rel, content, consumers) {
  if (!rel.endsWith('.module.css') || isOwnerSide(scopeOf(rel))) return []
  const hits = []
  for (const rule of cssRules(content)) {
    const selector = stripThemeScope(rule.selector)
    if (selectorTargetsNative(selector, consumers)) continue
    if (!selector.split(',').some((part) => OVERRIDE_SELECTOR.test(` ${part.trim()}`))) continue
    const visual = declarations(rule.body).filter((d) => LOOK_PROP.test(d.prop))
    if (!visual.length) continue
    const owner = patterns.find((p) => p._code.overrideSelectors.some((re) => re.test(selector)))
    hits.push({ file: rel, line: lineAt(content, rule.index), kind: 'css', pattern: owner?.id ?? NO_TYPE, identity: JSON.stringify([canonicalTheme(selector), visual]), text: selector.replace(/\s+/g, ' ').slice(0, 160), scope: scopeOf(rel) })
  }
  return hits
}

const COLOR_VALUE = /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?)\(|\b(white|black|red|green|blue|gray|grey|orange|yellow)\b/i
const LENGTH_VALUE = /(^|[\s(,])-?\d*\.?\d+(px|rem|em)\b/
const HARD_PROPS = {
  color: /^(color|background(-color)?|border(-(top|right|bottom|left))?(-color)?|outline(-color)?|fill|stroke|text-decoration-color|caret-color|accent-color)$/,
  size: /^(font-size|height|min-height|max-height|width|min-width|max-width|line-height)$/,
  radius: /^border(-(top|bottom)-(left|right))?-radius$/,
  shadow: /^box-shadow$/,
}

/** 変数を読まずに書いた値か（var() の中の予備の値は数えない）。 */
export function hardcodedKind(prop, value) {
  const bare = value.replace(/var\([^()]*(\([^()]*\))?[^()]*\)/g, ' ').replace(/!important/g, '')
  if (HARD_PROPS.shadow.test(prop)) return /none|inherit|unset|initial/.test(bare.trim()) || !bare.trim() ? null : (COLOR_VALUE.test(bare) || LENGTH_VALUE.test(bare) ? 'shadow' : null)
  if (HARD_PROPS.radius.test(prop)) {
    if (!LENGTH_VALUE.test(bare)) return null
    return /^(0|0px)$/.test(bare.trim()) ? null : 'radius'
  }
  if (HARD_PROPS.color.test(prop)) return COLOR_VALUE.test(bare) ? 'color' : null
  if (HARD_PROPS.size.test(prop)) {
    if (/^(0|0px|1px|100%|auto|none|inherit|fit-content|max-content|min-content)$/.test(bare.trim())) return null
    if (prop === 'line-height' && !/px|rem|em/.test(bare)) return null
    return LENGTH_VALUE.test(bare) ? 'size' : null
  }
  return null
}

/** (c) 画面の CSS の直書き（色・大きさ・角丸・影）。 */
export function scanHardcoded(patterns, rel, content, glob) {
  if (!rel.endsWith('.css') || isOwnerSide(scopeOf(rel))) return []
  if (glob.hardcodeExcludeFiles.some((re) => re.test(rel))) return []
  const hits = []
  for (const rule of cssRules(content)) {
    const selector = stripThemeScope(rule.selector)
    if (/^(:root|html|body)\b/.test(selector)) continue
    const owner = patterns.find((p) => p._code.selectorHint && p._code.selectorHint.test(selector))
    let offset = 0
    for (const raw of rule.body.split(';')) {
      const at = rule.bodyIndex + offset
      offset += raw.length + 1
      const i = raw.indexOf(':')
      if (i < 0) continue
      const prop = raw.slice(0, i).trim().toLowerCase()
      const value = raw.slice(i + 1).trim()
      if (prop.startsWith('--')) continue
      const kind = hardcodedKind(prop, value)
      if (!kind) continue
      const lead = raw.length - raw.trimStart().length
      hits.push({ file: rel, line: lineAt(content, at + lead), kind, pattern: owner?.id ?? NO_TYPE, text: `${selector.replace(/\s+/g, ' ').slice(0, 80)} { ${prop}: ${value} }`.slice(0, 180), scope: scopeOf(rel) })
    }
  }
  return hits
}

export function scanCode(catalog, codeRoot, patterns = catalog.patterns) {
  cache.clear()
  clearSourceEvidence()
  const glob = catalog._global
  const files = CODE_ROOTS.flatMap((sub) => walkFiles(join(codeRoot, sub)))
  const a = Object.fromEntries(patterns.map((p) => [p.id, []]))
  const b = Object.fromEntries([...patterns.map((p) => [p.id, []]), [NO_TYPE, []]])
  const c = Object.fromEntries([...patterns.map((p) => [p.id, []]), [NO_TYPE, []]])
  const usage = Object.fromEntries(patterns.map((p) => [p.id, { files: new Set(), features: new Set() }]))
  const cssConsumers = cssConsumerIndex(files, path => readFileSync(path, 'utf8'), codeRoot)
  const componentMemo = createComponentScanCache()
  let scanned = 0
  for (const path of files) {
    clearSourceEvidence()
    const rel = relative(codeRoot, path).split('\\').join('/')
    if (glob.excludeFiles.some((re) => re.test(rel))) continue
    scanned += 1
    const content = readFileSync(path, 'utf8')
    const scope = scopeOf(rel)
    const bindings = componentCalls(rel, content, codeRoot, componentMemo)
    for (const pattern of patterns) {
      a[pattern.id].push(...scanCodeFile(pattern, rel, content, glob, codeRoot, cssConsumers.get(path), bindings, componentMemo))
      for (const hit of scanPropOverrides(pattern, rel, content, codeRoot, safeRead, bindings)) b[pattern.id].push({ ...hit, pattern: pattern.id })
      if (!isOwnerSide(scope) && /\.tsx?$/.test(rel) && pattern._code.canonicalUse?.test(content)) {
        usage[pattern.id].files.add(rel)
        usage[pattern.id].features.add(featureOf(rel))
      }
    }
    for (const hit of scanCssOverrides(patterns, rel, content, cssConsumers.get(path))) b[hit.pattern].push(hit)
    for (const hit of scanHardcoded(patterns, rel, content, glob)) c[hit.pattern].push(hit)
  }
  const reach = Object.fromEntries(Object.entries(usage).map(([id, u]) => [id, { files: u.files.size, features: u.features.size }]))
  return { files: scanned, a, b, c, reach }
}

function attrs(source) {
  const out = {}
  const re = /([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g
  let m
  while ((m = re.exec(source))) out[m[1]] = m[3] ?? m[4] ?? ''
  return out
}

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

/** 板の html を、名前・style・直下の文字・祖先の名前の並びにする（end＝子孫の終わりの番号）。 */
export function penNodes(html) {
  const nodes = []
  const stack = []
  const re = /<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g
  let m
  while ((m = re.exec(html))) {
    const [, closing, rawTag, rest, selfClose] = m
    const tag = rawTag.toLowerCase()
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].tag === tag) {
          for (let j = stack.length - 1; j >= i; j -= 1) if (stack[j].node != null) nodes[stack[j].node].end = nodes.length
          stack.length = i
          break
        }
      }
      continue
    }
    const a = attrs(rest)
    const next = html.indexOf('<', re.lastIndex)
    const text = decode(html.slice(re.lastIndex, next === -1 ? undefined : next).replace(/\s+/g, ' ').trim())
    const name = a['data-pencil-name'] != null ? decode(a['data-pencil-name']) : null
    let index = null
    if (name != null) {
      index = nodes.length
      nodes.push({ name, id: a['data-pencil-id'] ?? null, style: a.style ?? '', text, ancestors: stack.map((s) => s.name).filter(Boolean), end: index + 1 })
    }
    if (!selfClose && !VOID_TAGS.has(tag)) stack.push({ tag, name, node: index })
    else if (index != null) nodes[index].end = nodes.length
  }
  for (const s of stack) if (s.node != null) nodes[s.node].end = nodes.length
  return nodes
}

export function styleProps(style) {
  const out = {}
  for (const d of declarations(style)) out[d.prop] = d.value.replace(/\s+/g, ' ')
  return out
}

function descendantNames(nodes, index) {
  const names = new Set()
  for (let i = index + 1; i < nodes[index].end; i += 1) names.add(nodes[i].name)
  return names
}

/** 部品の板（components-*.html）から、持ち主の Pen 部品の形を読む。 */
export function loadPenComponents(penDir) {
  const defs = {}
  if (!penDir || !existsSync(penDir)) return defs
  for (const file of readdirSync(penDir).filter((f) => /^components-.*\.html$/.test(f))) {
    const nodes = penNodes(readFileSync(join(penDir, file), 'utf8'))
    nodes.forEach((node, index) => {
      if (!node.id) return
      defs[node.id] = { id: node.id, name: node.name, board: basename(file, '.html'), props: styleProps(node.style), names: descendantNames(nodes, index) }
    })
  }
  return defs
}

/** 板の中の、持ち主の部品と同じ名前の節（部品の写し）を集める。 */
export function collectPenInstances(pattern, board, nodes, defs) {
  const names = new Set((pattern.owner?.pen ?? []).map((o) => defs[o.id]?.name ?? o.instanceName).filter(Boolean))
  const out = []
  if (!names.size) return out
  nodes.forEach((node, index) => {
    if (!names.has(node.name)) return
    if (pattern._pen.ancestorNot.some((re) => node.ancestors.some((name) => re.test(name)))) return
    out.push({ board, name: node.name, props: styleProps(node.style), inner: [...descendantNames(nodes, index)] })
  })
  return out
}

function mode(values) {
  const count = new Map()
  for (const v of values) count.set(v, (count.get(v) ?? 0) + 1)
  return [...count.entries()].sort((x, y) => y[1] - x[1])[0]?.[0]
}

/**
 * (d) 写しを比べる。部品の板の html は古いことがあるので、同じ名前の写しで一番多い値を「部品の値」とみなし、
 * それと違う見た目（compareProps）を「上書き」、写しの 5% 以下にしか無い中身を「切り離し・手で足した中身」とする。
 * 文字・件数・データ（直下の文字・行の数）は比べない。空き・数字を含む名前（「タブ 会員一覧」「列 名前」など中身の差し込み口）も比べない。
 */
export function judgePenInstances(instances, compareProps, rare = 0.05) {
  const hits = []
  const byName = new Map()
  for (const inst of instances) {
    if (!byName.has(inst.name)) byName.set(inst.name, [])
    byName.get(inst.name).push(inst)
  }
  for (const [name, list] of byName) {
    const base = Object.fromEntries(compareProps.map((prop) => [prop, mode(list.map((i) => i.props[prop] ?? ''))]))
    const freq = new Map()
    for (const inst of list) for (const n of inst.inner) freq.set(n, (freq.get(n) ?? 0) + 1)
    const limit = Math.max(1, Math.floor(list.length * rare))
    for (const inst of list) {
      const changed = compareProps.filter((prop) => (inst.props[prop] ?? '') !== base[prop])
      if (changed.length) hits.push({ board: inst.board, kind: 'pen:look', name, detail: changed.map((prop) => `${prop}: ${inst.props[prop] || '—'}（多くは ${base[prop] || '—'}）`).join(' / ').slice(0, 220) })
      const odd = list.length >= 5 ? inst.inner.filter((n) => !/[\s\d]/.test(n) && (freq.get(n) ?? 0) <= limit) : []
      if (odd.length) hits.push({ board: inst.board, kind: 'pen:detached', name, detail: `ほかの写しに無い中身：${odd.slice(0, 6).join('・')}`.slice(0, 220) })
    }
  }
  return hits
}

export function scanPenBoard(pattern, board, nodes) {
  const p = pattern._pen
  if (p.excludeBoards.some((re) => re.test(board))) return []
  const hits = []
  for (const node of nodes) {
    if (p.ancestorNot.some((re) => node.ancestors.some((name) => re.test(name)))) continue
    for (const marker of p.markers) {
      if (marker._name && !marker._name.test(node.name)) continue
      if (marker._nameNot && marker._nameNot.test(node.name)) continue
      if (!marker._style.every((re) => re.test(node.style))) continue
      if (marker._styleNot.some((re) => re.test(node.style))) continue
      if (marker._text && !marker._text.test(node.text)) continue
      if (marker._textNot && marker._textNot.test(node.text)) continue
      if (marker._ancestor && !node.ancestors.some((name) => marker._ancestor.test(name))) continue
      hits.push({ board, kind: 'pen:hand', marker: marker.id, why: marker.why, name: node.name, text: node.text.slice(0, 80) })
      break
    }
  }
  return hits
}

export function scanPen(catalog, penDir, patterns = catalog.patterns) {
  const glob = catalog._global
  const hand = Object.fromEntries(patterns.map((p) => [p.id, []]))
  const inst = Object.fromEntries(patterns.map((p) => [p.id, []]))
  const reach = Object.fromEntries(patterns.map((p) => [p.id, { boards: 0, uses: 0 }]))
  const titles = {}
  if (!penDir || !existsSync(penDir)) return { boards: 0, hand, inst, reach, titles, defs: {} }
  const defs = loadPenComponents(penDir)
  const collected = Object.fromEntries(patterns.map((p) => [p.id, []]))
  const files = readdirSync(penDir).filter((f) => f.endsWith('.html')).sort()
  let boards = 0
  for (const file of files) {
    const board = basename(file, '.html')
    const nodes = penNodes(readFileSync(join(penDir, file), 'utf8'))
    titles[board] = nodes[0]?.name ?? ''
    if (glob.penExcludeBoards.some((re) => re.test(board))) continue
    boards += 1
    for (const pattern of patterns) {
      hand[pattern.id].push(...scanPenBoard(pattern, board, nodes))
      const found = collectPenInstances(pattern, board, nodes, defs)
      collected[pattern.id].push(...found)
      if (found.length) { reach[pattern.id].boards += 1; reach[pattern.id].uses += found.length }
    }
  }
  for (const pattern of patterns) inst[pattern.id] = judgePenInstances(collected[pattern.id], glob.penCompare)
  return { boards, hand, inst, reach, titles, defs }
}

function countBy(list, key) {
  const out = {}
  for (const item of list) out[item[key]] = (out[item[key]] ?? 0) + 1
  return out
}

/** 持ち主が決まっているか（コードの部品と Pen の部品の両方があるか）。 */
export function ownerStatus(pattern, defs = null) {
  const code = pattern.owner?.code ?? {}
  const pen = pattern.owner?.pen ?? []
  const missing = []
  if (!(code.files ?? []).length) missing.push('コード')
  if (!pen.length) missing.push('Pen')
  const notExported = defs ? pen.filter((o) => !defs[o.id]).map((o) => o.id) : []
  return { decided: missing.length === 0, missing, notExported, note: pattern.owner?.status ?? '' }
}

export function summarize(catalog, code, pen) {
  return catalog.patterns.map((pattern) => {
    const a = code.a?.[pattern.id] ?? []
    const b = code.b?.[pattern.id] ?? []
    const c = code.c?.[pattern.id] ?? []
    const hand = pen.hand?.[pattern.id] ?? []
    const inst = pen.inst?.[pattern.id] ?? []
    const nonOwner = a.filter((h) => !isOwnerSide(h.scope))
    return {
      id: pattern.id,
      name: pattern.name,
      owner: ownerStatus(pattern, pen.defs && Object.keys(pen.defs).length ? pen.defs : null),
      a: { total: nonOwner.length, all: a.length, byScope: countBy(a, 'scope'), files: new Set(nonOwner.map((h) => h.file)).size, bySignal: countBy(a, 'signal') },
      b: { total: b.length, byKind: countBy(b, 'kind'), files: new Set(b.map((h) => h.file)).size },
      c: { total: c.length, byKind: countBy(c, 'kind'), files: new Set(c.map((h) => h.file)).size },
      d: { hand: hand.length, handBoards: new Set(hand.map((h) => h.board)).size, instance: inst.length, instanceBoards: new Set(inst.map((h) => h.board)).size, byKind: countBy(inst, 'kind') },
      reach: { codeFiles: code.reach?.[pattern.id]?.files ?? 0, codeFeatures: code.reach?.[pattern.id]?.features ?? 0, penBoards: pen.reach?.[pattern.id]?.boards ?? 0, penUses: pen.reach?.[pattern.id]?.uses ?? 0 },
    }
  })
}

function mdEscape(s) {
  return String(s).replace(/\|/g, '\\|').replace(/`/g, "'")
}

function listHits(out, hits, top, fmt) {
  for (const hit of hits.slice(0, top)) out.push(`  - ${fmt(hit)}`)
  if (hits.length > top) out.push(`  - …ほか ${hits.length - top} 件（JSON に全部）`)
}

const byPlace = (a, b) => (a.scope === 'v8' ? 0 : 1) - (b.scope === 'v8' ? 0 : 1) || a.file.localeCompare(b.file) || a.line - b.line

export function renderMarkdown({ catalog, summary, code, pen, meta, top = 15 }) {
  const out = []
  const total = (k) => summary.reduce((s, r) => s + r[k].total, 0)
  const noTypeB = code.b?.[NO_TYPE]?.length ?? 0
  const noTypeC = code.c?.[NO_TYPE]?.length ?? 0
  out.push('# 型の対応表の点検（v8-pattern-audit）', '')
  out.push(`- 作成：${meta.at}（表 ${meta.catalog}）`)
  out.push(`- コード：${meta.code}（${code.files} ファイル）／ Pen：${meta.pen}（${pen.boards} 板・部品の板は除く）`)
  out.push('- 数は「候補」。理由のある例外も混ざるので、直す前に目で確かめる。')
  out.push('- (a) 手書き＝持ち主以外で同じ形（共通部品・型の中の当たりは除いた数）／(b) 上書き＝部品に className・style を渡す・画面の CSS で部品の中を塗り直す／(c) 直書き＝画面の CSS の色・大きさ・角丸・影／(d) Pen＝板の手描きの目印・部品の写しの見た目の上書きと切り離し')
  out.push('- 効く範囲＝持ち主を直すと変わる所（コードは持ち主の部品を読む画面側のファイル数・機能の数、Pen は部品の写しを置いた板の数）', '')
  out.push(`合計：(a) ${total('a')}・(b) ${summary.reduce((s, r) => s + r.b.total, 0) + noTypeB}（型なし ${noTypeB}）・(c) ${summary.reduce((s, r) => s + r.c.total, 0) + noTypeC}（型なし ${noTypeC}）・(d) 手描き ${summary.reduce((s, r) => s + r.d.hand, 0)}／写しの上書き・切り離し ${summary.reduce((s, r) => s + r.d.instance, 0)}`, '')
  out.push('| 型 | 持ち主 | (a) 手書き（v8） | (b) 上書き | (c) 直書き | (d) Pen 手描き（板） | (d) Pen 写しの上書き（板） | 効く範囲：コード ファイル／機能 | 効く範囲：Pen 板 |', '|---|---|---|---|---|---|---|---|---|')
  for (const row of summary) {
    const owner = row.owner.decided ? '決まっている' : `未定：${row.owner.missing.join('・')}`
    out.push(`| ${row.id} ${row.name} | ${owner} | ${row.a.total}（${row.a.byScope.v8 ?? 0}） | ${row.b.total} | ${row.c.total} | ${row.d.hand}（${row.d.handBoards}） | ${row.d.instance}（${row.d.instanceBoards}） | ${row.reach.codeFiles}／${row.reach.codeFeatures} | ${row.reach.penBoards} |`)
  }
  out.push(`| ${NO_TYPE} | — | — | ${noTypeB} | ${noTypeC} | — | — | — | — |`, '')
  const undecided = summary.filter((r) => !r.owner.decided)
  out.push('## 持ち主が決まっていない型', '')
  if (!undecided.length) out.push('- なし')
  for (const row of undecided) out.push(`- ${row.id} ${row.name}：${row.owner.missing.join('・')}が無い${row.owner.note ? `（${row.owner.note}）` : ''}`)
  const notExported = summary.filter((r) => r.owner.notExported.length)
  if (notExported.length) {
    out.push('', '持ち主の Pen 部品が部品の板の html に書き出されていない（(d) の写しの比べができない）：')
    for (const row of notExported) out.push(`- ${row.id}：${row.owner.notExported.join('・')}`)
  }
  out.push('')
  for (const pattern of catalog.patterns) {
    const row = summary.find((r) => r.id === pattern.id)
    const a = [...(code.a?.[pattern.id] ?? [])].filter((h) => !isOwnerSide(h.scope)).sort(byPlace)
    const b = [...(code.b?.[pattern.id] ?? [])].sort(byPlace)
    const c = [...(code.c?.[pattern.id] ?? [])].sort(byPlace)
    const hand = pen.hand?.[pattern.id] ?? []
    const inst = pen.inst?.[pattern.id] ?? []
    out.push(`## ${pattern.id} ${pattern.name}`, '')
    out.push(`- 持ち主（コード）：${(pattern.owner?.code?.files ?? []).map((f) => `\`${f}\``).join('・') || '未定'}${(pattern.owner?.code?.vars ?? []).length ? `／変数 ${pattern.owner.code.vars.map((v) => `\`${v}\``).join('・')}` : ''}`)
    out.push(`- 持ち主（Pen）：${(pattern.owner?.pen ?? []).map((o) => `${o.id}「${o.name}」`).join('・') || '未定'}`)
    out.push(`- 効く範囲：コード ${row.reach.codeFiles} ファイル・${row.reach.codeFeatures} 機能／Pen ${row.reach.penBoards} 板（${row.reach.penUses} か所）`)
    out.push(`- (a) 目印ごと：${Object.entries(row.a.bySignal).map(([k, v]) => `${k} ${v}`).join('・') || 'なし'}`)
    out.push(`- (b) ${row.b.total}：${Object.entries(row.b.byKind).map(([k, v]) => `${k} ${v}`).join('・') || 'なし'}／(c) ${row.c.total}：${Object.entries(row.c.byKind).map(([k, v]) => `${k} ${v}`).join('・') || 'なし'}`)
    out.push(`- (d) 手描き ${row.d.hand}（${row.d.handBoards} 板）／写し ${row.d.instance}（${Object.entries(row.d.byKind).map(([k, v]) => `${k} ${v}`).join('・') || 'なし'}）`, '')
    if (a.length) { out.push('  (a)'); listHits(out, a, top, (h) => `\`${h.file}:${h.line}\` [${h.scope}/${h.signal}] ${mdEscape(h.text)}`) }
    if (b.length) { out.push('  (b)'); listHits(out, b, Math.min(top, 8), (h) => `\`${h.file}:${h.line}\` [${h.kind}] ${mdEscape(h.text)}`) }
    if (c.length) { out.push('  (c)'); listHits(out, c, Math.min(top, 8), (h) => `\`${h.file}:${h.line}\` [${h.kind}] ${mdEscape(h.text)}`) }
    const boards = Object.entries(countBy(hand, 'board')).sort((x, y) => y[1] - x[1])
    if (boards.length) out.push(`  (d) 手描き：${boards.slice(0, top).map(([bd, n]) => `${bd}（${n}）`).join('・')}${boards.length > top ? ` …ほか ${boards.length - top} 板` : ''}`)
    if (inst.length) { out.push('  (d) 写し'); listHits(out, inst, Math.min(top, 8), (h) => `${h.board} [${h.kind}] ${mdEscape(h.name)}：${mdEscape(h.detail)}`) }
    out.push('')
  }
  for (const [label, list] of [['(b) 型なしの上書き', code.b?.[NO_TYPE] ?? []], ['(c) 型なしの直書き', code.c?.[NO_TYPE] ?? []]]) {
    out.push(`## ${label}（${list.length}）`, '')
    const files = Object.entries(countBy(list, 'file')).sort((x, y) => y[1] - x[1])
    out.push(...files.slice(0, 25).map(([f, n]) => `- \`${f}\` ${n}`))
    if (files.length > 25) out.push(`- …ほか ${files.length - 25} ファイル`)
    out.push('')
  }
  return out.join('\n')
}

export function parseArgs(argv) {
  const args = { top: 15 }
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    const value = argv[i + 1]
    if (key === '--code') { args.code = value; i += 1 }
    else if (key === '--pen') { args.pen = value; i += 1 }
    else if (key === '--out') { args.out = value; i += 1 }
    else if (key === '--catalog') { args.catalog = value; i += 1 }
    else if (key === '--base') { args.base = value; i += 1 }
    else if (key === '--only') { args.only = value.split(','); i += 1 }
    else if (key === '--top') { args.top = Number(value); i += 1 }
    else if (key === '--help' || key === '-h') args.help = true
    else throw new Error(`知らない引数：${key}`)
  }
  return args
}

/** 行の移動で既存の候補を新規扱いせず、同じ候補の増殖は見逃さない。 */
export function codeFindings(report) {
  const findings = []
  for (const category of ['a', 'b', 'c']) {
    for (const [pattern, hits] of Object.entries(report.code[category] ?? {})) {
      for (const hit of hits) {
        if (isOwnerSide(hit.scope)) continue
        // 文言だけの目印は調査の入口であり、形の違反の証拠ではない。
        // 完了・離脱・説明などにも同じ語が出るため、一覧には残しCI判定から外す。
        if (category === 'a' && ['words', 'account-words', 'retry-words', 'folder-words', 'prev-next', 'back-in-bar'].includes(hit.signal)) continue
        findings.push({ ...hit, category, pattern })
      }
    }
  }
  return findings
}

export function newCodeFindings(before, after, moves = new Map()) {
  const valueKey = (hit) => JSON.stringify([hit.category, hit.pattern, hit.kind ?? hit.signal, hit.identity ?? hit.text.replace(/\s+/g, ' ').trim()])
  const key = (hit, file = hit.file) => JSON.stringify([file, valueKey(hit)])
  const remaining = new Map()
  for (const hit of codeFindings(before)) {
    const id = key(hit, moves.get(hit.file) ?? hit.file)
    const list = remaining.get(id) ?? []
    list.push(hit)
    remaining.set(id, list)
  }
  const unmatched = codeFindings(after).filter((hit) => {
    const list = remaining.get(key(hit))
    if (!list?.length) return true
    list.pop()
    return false
  })
  // 既存の候補を先に一対一で消費するので、同じ中身のコピー追加は必ず残る。
  return unmatched.filter(hit => {
    if (!hit.sourceUnits?.length) return true
    for (const list of remaining.values()) {
      const index = list.findIndex(old => old.file !== hit.file && old.category === hit.category && old.pattern === hit.pattern && (old.kind ?? old.signal) === (hit.kind ?? hit.signal) && (hit.category === 'a' || valueKey(old) === valueKey(hit)) && old.sourceUnits?.some(unit => hit.sourceUnits.includes(unit)))
      if (index >= 0) { list.splice(index, 1); return false }
    }
    return true
  })
}

/** 本文を移した入口が同じ画面を再exportする場合、その行き先を改名と同じ一対一で照合する。 */
export function forwardedEntryMoves(root, baseRoot) {
  const moves = new Map()
  for (const file of walkFiles(join(root, 'apps/web/src/app'))) {
    const rel = relative(root, file).replace(/\\/g, '/')
    if (!rel.startsWith('apps/web/src/app/') || !existsSync(join(baseRoot, rel))) continue
    const source = readFileSync(file, 'utf8').trim()
    const forward = source.match(/^export\s*\{\s*default\s*\}\s*from\s*['"](@\/v8\/[^'"]+)['"];?$/)
    if (!forward) continue
    const target = 'apps/web/src/' + forward[1].slice(2) + '.tsx'
    if (existsSync(join(root, target))) moves.set(rel, target)
  }
  return moves
}

/** 同じ対応表を base と head に当てる。生の候補を全件残す。 */
export function checkBase(args, head) {
  if (!args.code) throw new Error('--base には --code が必要です')
  const root = resolve(expandHome(args.code))
  const sha = execFileSync('git', ['rev-parse', '--verify', `${args.base}^{commit}`], { cwd: root, encoding: 'utf8' }).trim()
  const dir = mkdtempSync(join(tmpdir(), 'v8-pattern-base-'))
  try {
    const archive = execFileSync('git', ['archive', sha, '--', ...CODE_ROOTS], { cwd: root, maxBuffer: 128 * 1024 * 1024 })
    execFileSync('tar', ['-x', '-C', dir], { input: archive })
    const base = run({ ...args, code: dir, pen: undefined, base: undefined })
    const changes = execFileSync('git', ['diff', '--name-status', '-z', '-M50%', sha, '--', ...CODE_ROOTS], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\0')
    const moves = new Map()
    for (let i = 0; i < changes.length;) {
      const status = changes[i++]
      if (!status) break
      const from = changes[i++]
      if (status.startsWith('R')) moves.set(from, changes[i++])
    }
    for (const [from, to] of forwardedEntryMoves(root, dir)) moves.set(from, to)
    return { sha, moves: Object.fromEntries(moves), findings: newCodeFindings(base, head, moves) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function run(args) {
  const catalog = loadCatalog(expandHome(args.catalog) ?? DEFAULT_CATALOG)
  const patterns = args.only ? catalog.patterns.filter((p) => args.only.includes(p.id)) : catalog.patterns
  const codeRoot = args.code ? resolve(expandHome(args.code)) : null
  const penDir = args.pen ? resolve(expandHome(args.pen)) : null
  const code = codeRoot ? scanCode(catalog, codeRoot, patterns) : { files: 0, a: {}, b: {}, c: {}, reach: {} }
  const pen = penDir ? scanPen(catalog, penDir, patterns) : { boards: 0, hand: {}, inst: {}, reach: {}, titles: {}, defs: {} }
  const view = { ...catalog, patterns }
  const summary = summarize(view, code, pen)
  const meta = { at: new Date().toISOString(), code: codeRoot ?? '—', pen: penDir ?? '—', catalog: catalog.version }
  return { catalog: view, summary, code, pen, meta }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || (!args.code && !args.pen)) {
    console.log('使い方: node scripts/visual-qa/v8-pattern-audit.mjs --code <リポジトリの根> --pen <板の html のフォルダ> --out <出力先> [--only id,id] [--top 15] [--base <Git SHA>（新しい a/b/c があれば失敗）]')
    process.exit(args.help ? 0 : 2)
  }
  const report = run(args)
  const out = resolve(expandHome(args.out ?? 'pattern-audit-run'))
  mkdirSync(out, { recursive: true })
  const json = {
    meta: report.meta,
    summary: report.summary,
    a: report.code.a,
    b: report.code.b,
    c: report.code.c,
    penHand: report.pen.hand,
    penInstance: report.pen.inst,
    penTitles: report.pen.titles,
  }
  writeFileSync(join(out, 'pattern-audit.json'), `${JSON.stringify(json, null, 2)}\n`)
  writeFileSync(join(out, 'pattern-audit.md'), `${renderMarkdown({ ...report, top: args.top })}\n`)
  for (const row of report.summary) {
    console.log(`${row.id.padEnd(16)} a ${String(row.a.total).padStart(4)} b ${String(row.b.total).padStart(4)} c ${String(row.c.total).padStart(5)} d ${String(row.d.hand).padStart(4)}/${String(row.d.instance).padStart(4)}  効く ${row.reach.codeFiles}f/${row.reach.penBoards}板  ${row.owner.decided ? '' : `未定:${row.owner.missing.join('・')}`}`)
  }
  console.log(`(型なし) b ${report.code.b?.[NO_TYPE]?.length ?? 0} c ${report.code.c?.[NO_TYPE]?.length ?? 0}`)
  console.log(`→ ${join(out, 'pattern-audit.md')}`)
  if (args.base) {
    const gate = checkBase(args, report)
    gate.temporary = { allowed: [], unexpected: gate.findings }
    writeFileSync(join(out, 'pattern-new-findings.json'), `${JSON.stringify(gate, null, 2)}\n`)
    for (const hit of gate.findings.slice(0, 50)) console.error(`(${hit.category}) ${hit.pattern} ${hit.file}:${hit.line} ${hit.text}`)
    console.log(`持ち主の見張り: base ${gate.sha} / 新しい候補 ${gate.findings.length}`)
    console.log(`一時許可 ${gate.temporary.allowed.length} / 未許可 ${gate.temporary.unexpected.length}（対象・理由・担当・期限は pattern-new-findings.json）`)
    if (gate.temporary.unexpected.length) process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
