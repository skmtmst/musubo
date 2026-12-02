import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const digest = (text) => createHash('sha256').update(text).digest('hex')

/**
 * V8 の文字の段（globals.css の --text-*）と Tailwind の文字サイズ指定。
 * 余白・色・太字だけの className（例: "spacing", "mt-1", "font-bold", "text-danger"）は通さない。
 */
const FONT_SIZE_CLASS = /(?:^|[\s"'`:])text-(?:nano|micro|caption|label|body|callout|lead|section|heading|title|display|hero|metric|xs|sm|base|lg|xl|[2-9]xl|\[[^\]]*(?:px|rem|em|var\(--text-|var\(--mp-px-|var\(--tpl-)[^\]]*\])(?=$|[\s"'`])/
const NON_VISUAL_CLASS = /(?:^|[\s"'`:])(?:sr-only|hidden)(?=$|[\s"'`])/

function hasSizeToken(text) {
  return FONT_SIZE_CLASS.test(text) || NON_VISUAL_CLASS.test(text)
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function stripConditionalAtRules(css) {
  let out = ''
  let i = 0
  while (i < css.length) {
    const rest = css.slice(i)
    const atMatch = rest.match(/^@(?:media|container|supports)\b[^{;]*\{/)
    if (!atMatch) {
      out += css[i++]
      continue
    }
    i += atMatch[0].length
    let depth = 1
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth++
      else if (css[i] === '}') depth--
      i++
    }
  }
  return out
}

/**
 * CSS モジュールの本文から、font-size / font 指定（または視覚非表示）を持つクラス名の集合を抽出する。
 * `composes:` で別クラスを引き継いでいる場合も同一ファイル内で解決する。
 */
function parseCssFontSizeClasses(rawCss) {
  const css = stripConditionalAtRules(stripCssComments(rawCss))
  const sized = new Set()
  const composes = new Map()
  const blockRe = /([^{};@]+)\{([^{}]*)\}/g
  let match
  while ((match = blockRe.exec(css))) {
    const selectorList = match[1]
    const body = match[2]
    const hasFont = /(?:^|[;\s])font(?:-size)?\s*:/.test(body)
      || /(?:^|[;\s])clip(?:-path)?\s*:\s*(?:rect\(\s*0|inset\(\s*50%\s*\))/.test(body)
    const composedNames = []
    const composeRe = /(?:^|[;\s])composes\s*:\s*([^;]+)/g
    let cm
    while ((cm = composeRe.exec(body))) {
      const part = cm[1].split(/\s+from\s+/)[0]
      for (const name of part.trim().split(/\s+/)) if (name) composedNames.push(name)
    }
    if (!hasFont && composedNames.length === 0) continue
    for (const rawSel of selectorList.split(',')) {
      const clsMatch = rawSel.trim().match(/^\.([A-Za-z_][A-Za-z0-9_-]*)$/)
      if (!clsMatch) continue
      const clsName = clsMatch[1]
      if (hasFont) sized.add(clsName)
      if (composedNames.length > 0) {
        const list = composes.get(clsName) ?? []
        list.push(...composedNames)
        composes.set(clsName, list)
      }
    }
  }
  let changed = true
  while (changed) {
    changed = false
    for (const [clsName, parents] of composes) {
      if (!sized.has(clsName) && parents.some(parent => sized.has(parent))) {
        sized.add(clsName)
        changed = true
      }
    }
  }
  return sized
}

function cssModuleClassHasFontSize(expr, cssModules) {
  if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression)) {
    const sized = cssModules.get(expr.expression.text)
    return Boolean(sized && sized.has(expr.name.text))
  }
  if (ts.isElementAccessExpression(expr) && ts.isIdentifier(expr.expression)) {
    const sized = cssModules.get(expr.expression.text)
    if (!sized) return false
    // 動的なキー（styles[key] など）は読めないため安全側（指定なし）として扱う。
    if (ts.isStringLiteral(expr.argumentExpression) || ts.isNoSubstitutionTemplateLiteral(expr.argumentExpression)) {
      return sized.has(expr.argumentExpression.text)
    }
    return false
  }
  return false
}

function exprHasFontSize(expr, cssModules, localVars, seen = new Set()) {
  if (!expr) return false
  if (ts.isParenthesizedExpression(expr)) return exprHasFontSize(expr.expression, cssModules, localVars, seen)
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return hasSizeToken(expr.text)
  if (ts.isTemplateExpression(expr)) {
    if (hasSizeToken(expr.head.text)) return true
    for (const span of expr.templateSpans) {
      if (hasSizeToken(span.literal.text)) return true
      if (exprHasFontSize(span.expression, cssModules, localVars, seen)) return true
    }
    return false
  }
  if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
    return cssModuleClassHasFontSize(expr, cssModules)
  }
  if (ts.isConditionalExpression(expr)) {
    return exprHasFontSize(expr.whenTrue, cssModules, localVars, seen)
      && exprHasFontSize(expr.whenFalse, cssModules, localVars, seen)
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return exprHasFontSize(expr.left, cssModules, localVars, seen)
      || exprHasFontSize(expr.right, cssModules, localVars, seen)
  }
  if (ts.isCallExpression(expr)) {
    if (expr.arguments.some(arg => exprHasFontSize(arg, cssModules, localVars, seen))) return true
    if (ts.isPropertyAccessExpression(expr.expression)) {
      return exprHasFontSize(expr.expression.expression, cssModules, localVars, seen)
    }
    return false
  }
  if (ts.isArrayLiteralExpression(expr)) {
    return expr.elements.some(el => exprHasFontSize(el, cssModules, localVars, seen))
  }
  if (ts.isIdentifier(expr)) {
    if (!localVars.has(expr.text) || seen.has(expr.text)) return false
    const nextSeen = new Set(seen)
    nextSeen.add(expr.text)
    return exprHasFontSize(localVars.get(expr.text), cssModules, localVars, nextSeen)
  }
  return false
}

function openingHasFontSize(opening, ast, cssModules, localVars) {
  const attr = opening.attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.getText(ast) === 'className')
  if (!attr || !attr.initializer) return false
  if (ts.isStringLiteral(attr.initializer)) return hasSizeToken(attr.initializer.text)
  if (ts.isJsxExpression(attr.initializer)) return exprHasFontSize(attr.initializer.expression, cssModules, localVars)
  return false
}

const cssCache = new Map()
function readCssClassesFromDisk(cssPath) {
  if (cssCache.has(cssPath)) return cssCache.get(cssPath)
  const parsed = existsSync(cssPath) ? parseCssFontSizeClasses(readFileSync(cssPath, 'utf8')) : new Set()
  cssCache.set(cssPath, parsed)
  return parsed
}

export function findBareParagraphsInSource(source, file = 'sample.tsx', options = {}) {
  const result = []
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const cssModules = new Map()
  const cssFiles = options.cssFiles ?? null
  const baseDir = options.baseDir ?? (file.startsWith('/') ? dirname(file) : resolve(root, dirname(file)))
  for (const stmt of ast.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.moduleSpecifier.text.endsWith('.module.css')) {
      const name = stmt.importClause?.name?.text
      if (!name) continue
      const spec = stmt.moduleSpecifier.text
      if (cssFiles && Object.prototype.hasOwnProperty.call(cssFiles, spec)) {
        cssModules.set(name, parseCssFontSizeClasses(cssFiles[spec]))
      } else if (!cssFiles) {
        const cssPath = spec.startsWith('@/')
          ? resolve(root, 'apps/web/src', spec.slice(2))
          : resolve(baseDir, spec)
        cssModules.set(name, readCssClassesFromDisk(cssPath))
      } else {
        cssModules.set(name, new Set())
      }
    }
  }
  const localVars = new Map()
  function collectVars(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (!localVars.has(node.name.text)) localVars.set(node.name.text, node.initializer)
    }
    ts.forEachChild(node, collectVars)
  }
  collectVars(ast)
  function visit(node) {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node
      if (opening.tagName.getText(ast) === 'p' && !openingHasFontSize(opening, ast, cssModules, localVars)) {
        result.push({ file, line: ast.getLineAndCharacterOfPosition(opening.getStart(ast)).line + 1, fingerprint: digest(node.getText(ast)) })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return result
}

export function findBareParagraphs() {
  cssCache.clear()
  const result = []
  function scan(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = resolve(dir, entry.name)
      if (entry.isDirectory()) scan(path)
      else if (entry.name.endsWith('.tsx') && !/\.(test|spec)\.tsx$/.test(entry.name)) {
        const source = readFileSync(path, 'utf8')
        result.push(...findBareParagraphsInSource(source, relative(root, path), { baseDir: dirname(path) }))
      }
    }
  }
  for (const dir of ['apps/web/src/v8', 'apps/web/src/components']) scan(resolve(root, dir))
  return result
}

export function unexpectedParagraphs(found, baseline) {
  const remaining = new Map(baseline.map(item => [`${item.file}:${item.fingerprint}`, item.count]))
  return found.filter(item => {
    const key = `${item.file}:${item.fingerprint}`
    const count = remaining.get(key) || 0
    if (!count) return true
    remaining.set(key, count - 1)
    return false
  })
}
