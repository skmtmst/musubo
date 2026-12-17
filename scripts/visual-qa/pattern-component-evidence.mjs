import ts from 'typescript'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { importedJsxTags, projectImport } from './pattern-source-evidence.mjs'

export function createComponentScanCache() {
  return { files: new Map(), trees: new Map(), names: new Map() }
}

/** 名前だけで通さず、再公開をたどって登録済みの実ファイルに照合する。 */
export function componentFile(codeRoot, imported, fromFile, memo) {
  if (!imported) return null
  const stem = imported.path.startsWith('@/') ? join(codeRoot, 'apps/web/src', imported.path.slice(2).replace(/\.js$/, ''))
    : fromFile && imported.path.startsWith('.') ? resolve(dirname(fromFile), imported.path.replace(/\.js$/, '')) : null
  if (!stem || relative(codeRoot, stem).startsWith('..')) return null
  if (memo?.files.has(stem)) return memo.files.get(stem)
  const file = [stem, `${stem}.tsx`, `${stem}.ts`, join(stem, 'index.tsx'), join(stem, 'index.ts')].find(path => {
    try { return existsSync(path) && statSync(path).isFile() } catch { return false }
  }) ?? null
  memo?.files.set(stem, file)
  return file
}

/** モジュールの値importと、識別子をそのまま渡すconstだけを追う。 */
function moduleImports(tree) {
  const imports = new Map(), aliases = new Map()
  for (const node of tree.statements) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.importClause && !node.importClause.isTypeOnly) {
      const clause = node.importClause, path = node.moduleSpecifier.text
      if (clause.name) imports.set(clause.name.text, { path, name: 'default' })
      if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) imports.set(clause.namedBindings.name.text, { path, name: '*' })
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const binding of clause.namedBindings.elements) {
          if (!binding.isTypeOnly) imports.set(binding.name.text, { path, name: binding.propertyName?.text ?? binding.name.text })
        }
      }
    }
    if (ts.isVariableStatement(node) && (node.declarationList.flags & ts.NodeFlags.Const)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer && ts.isIdentifier(decl.initializer)) aliases.set(decl.name.text, decl.initializer.text)
      }
    }
  }
  return name => {
    const seen = new Set()
    while (!imports.has(name) && aliases.has(name)) {
      if (seen.has(name)) return null
      seen.add(name)
      name = aliases.get(name)
    }
    return imports.get(name) ?? null
  }
}

/** 宣言名ではなく、値のimport・再公開が登録済みの公開元へ届くことを確かめる。 */
export function componentImportMatches(codeRoot, imported, owners, fromFile, seen = new Set(), memo = createComponentScanCache()) {
  const file = componentFile(codeRoot, imported, fromFile, memo)
  if (!file || seen.has(JSON.stringify([file, imported.name, imported.members ?? []]))) return false
  seen.add(JSON.stringify([file, imported.name, imported.members ?? []]))
  let tree = memo.trees.get(file)
  if (!memo.trees.has(file)) {
    try { tree = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX) } catch { tree = null }
    memo.trees.set(file, tree)
  }
  if (!tree) return false
  const publicExport = tree.statements.some(node => {
    if (ts.isExportAssignment(node)) return !node.isExportEquals && imported.name === 'default'
    if (ts.isExportDeclaration(node)) return !node.isTypeOnly && node.exportClause && ts.isNamedExports(node.exportClause)
      && node.exportClause.elements.some(binding => !binding.isTypeOnly && binding.name.text === imported.name)
    if (!node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) return false
    if (imported.name === 'default') return node.modifiers.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword)
    return (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && !node.modifiers.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword) && node.name?.text === imported.name
      || ts.isVariableStatement(node) && node.declarationList.declarations.some(decl => ts.isIdentifier(decl.name) && decl.name.text === imported.name)
  })
  if (!imported.members?.length && publicExport && owners.files.includes(relative(codeRoot, file).replaceAll('\\', '/')) && owners.components.includes(imported.name)) return true
  const localImport = moduleImports(tree)
  const follows = target => Boolean(target && componentImportMatches(codeRoot, target, owners, file, new Set(seen), memo))
  for (const node of tree.statements) {
    if (ts.isExportAssignment(node) && !node.isExportEquals && imported.name === 'default' && ts.isIdentifier(node.expression)
      && follows(projectImport(localImport(node.expression.text), imported.members))) return true
    if (ts.isVariableStatement(node) && node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
      && (node.declarationList.flags & ts.NodeFlags.Const)
      && node.declarationList.declarations.some(decl => ts.isIdentifier(decl.name) && decl.name.text === imported.name)
      && follows(projectImport(localImport(imported.name), imported.members))) return true
    if (!ts.isExportDeclaration(node) || node.isTypeOnly) continue
    const path = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : null
    if (node.exportClause && ts.isNamespaceExport(node.exportClause) && node.exportClause.name.text === imported.name && path
      && follows(projectImport({ path, name: '*' }, imported.members))) return true
    if (node.exportClause && ts.isNamedExports(node.exportClause)) {
      const binding = node.exportClause.elements.find(item => !item.isTypeOnly && item.name.text === imported.name)
      if (!binding) continue
      const name = binding.propertyName?.text ?? binding.name.text
      if (follows(projectImport(path ? { path, name } : localImport(name), imported.members))) return true
    } else if (!node.exportClause && path && imported.name !== 'default' && follows({ ...imported, path })) return true
  }
  return false
}

/** 再公開の別名も終点の宣言名へ戻す。外部パッケージや循環は証拠にしない。 */
function importedComponentName(codeRoot, imported, fromFile, seen = new Set(), memo = createComponentScanCache()) {
  const file = componentFile(codeRoot, imported, fromFile, memo)
  if (!file) return null
  const key = JSON.stringify([codeRoot, file, imported.name, imported.members ?? []])
  if (memo.names.has(key)) return memo.names.get(key)
  if (seen.has(key)) return null
  seen.add(key)
  let tree = memo.trees.get(file)
  if (!memo.trees.has(file)) {
    try { tree = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX) } catch { tree = null }
    memo.trees.set(file, tree)
  }
  if (!tree) return null
  const resolveName = () => {
    const localImport = moduleImports(tree)
    const follow = target => target ? importedComponentName(codeRoot, target, file, new Set(seen), memo) : null
    const localName = name => {
      const target = projectImport(localImport(name), imported.members)
      return target ? follow(target) : imported.members?.length ? null : name
    }

    for (const node of tree.statements) {
      if (ts.isExportDeclaration(node) && !node.moduleSpecifier && !node.isTypeOnly && node.exportClause && ts.isNamedExports(node.exportClause)) {
        const binding = node.exportClause.elements.find(item => !item.isTypeOnly && item.name.text === imported.name)
        if (binding) return localName(binding.propertyName?.text ?? binding.name.text)
      }
      if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        if (node.isTypeOnly) continue
        if (node.exportClause && ts.isNamespaceExport(node.exportClause) && node.exportClause.name.text === imported.name) {
          const name = follow(projectImport({ path: node.moduleSpecifier.text, name: '*' }, imported.members))
          if (name) return name
        }
        if (node.exportClause && ts.isNamedExports(node.exportClause)) {
          const binding = node.exportClause.elements.find(item => !item.isTypeOnly && item.name.text === imported.name)
          if (binding) return importedComponentName(codeRoot, projectImport({ path: node.moduleSpecifier.text, name: binding.propertyName?.text ?? binding.name.text }, imported.members), file, new Set(seen), memo)
        } else if (!node.exportClause && imported.name !== 'default') {
          const name = importedComponentName(codeRoot, { ...imported, path: node.moduleSpecifier.text }, file, new Set(seen), memo)
          if (name) return name
        }
      }
      if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression) && imported.name === 'default') return localName(node.expression.text)
      if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
        if (!imported.members?.length && imported.name === 'default' && node.modifiers?.some(item => item.kind === ts.SyntaxKind.DefaultKeyword)) return node.name?.text ?? null
        if (!imported.members?.length && node.name?.text === imported.name && node.modifiers?.some(item => item.kind === ts.SyntaxKind.ExportKeyword) && !node.modifiers.some(item => item.kind === ts.SyntaxKind.DefaultKeyword)) return imported.name
      }
      if (ts.isVariableStatement(node) && node.modifiers?.some(item => item.kind === ts.SyntaxKind.ExportKeyword)
        && !imported.members?.length && node.declarationList.declarations.some(item => ts.isIdentifier(item.name) && item.name.text === imported.name)) return localName(imported.name)
    }
    return null
  }
  const name = resolveName()
  // 循環の経路だけで得たnullを、別経路の解決へ持ち越さない。
  if (name !== null || seen.size === 1) memo.names.set(key, name)
  return name
}

/** 元の文字列検出を保持し、束縛を解決できたJSX別名だけを追加する。 */
export function componentMatches(regex, content, calls = []) {
  const replacements = calls.filter(call => call.name && call.name !== call.tag && regex.source.includes(call.name))
  regex.lastIndex = 0
  if (!replacements.length) return () => regex.exec(content)
  const matches = new Map()
  for (const match of content.matchAll(new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g'))) matches.set(match.index, match)
  let canonical = '', cursor = 0
  const spans = []
  for (const call of replacements) {
    const start = call.offset + 1
    const end = call.tagStart + call.tag.length
    canonical += content.slice(cursor, start)
    spans.push({ original: start, start: canonical.length, end: canonical.length + call.name.length, length: end - start })
    canonical += call.name
    cursor = end
  }
  canonical += content.slice(cursor)
  const originalOffset = offset => {
    let delta = 0
    for (const span of spans) {
      if (offset < span.start) break
      if (offset < span.end) return span.original + Math.min(offset - span.start, span.length)
      delta += span.length - (span.end - span.start)
    }
    return offset + delta
  }
  for (const match of canonical.matchAll(new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g'))) {
    const index = originalOffset(match.index)
    if (matches.has(index)) continue
    match.actualLength = originalOffset(match.index + match[0].length) - index
    match.index = index
    matches.set(index, match)
  }
  const ordered = [...matches.values()].sort((a, b) => a.index - b.index)
  let index = 0
  return () => ordered[index++] ?? null
}

export function componentCalls(rel, content, codeRoot, memo = createComponentScanCache()) {
  return importedJsxTags(rel, content).map(call => ({ ...call, name: importedComponentName(codeRoot, call.imported, join(codeRoot, rel), new Set(), memo) }))
}
