import ts from 'typescript'

/** 未保存の確認は共通窓が文言・色・順序を持つ。 */
export function inspectUnsavedSource(name, source) {
  if (/\.(test|spec|test-support)\.[^.]+$/.test(name)) return []
  if (/^(src\/lib\/unsaved-leave-dialog\.tsx|src\/components\/shared\/(dialog|drawer)\.tsx|liff\/src\/components\/ui\/unsaved-leave-dialog\.tsx)$/.test(name)) return []
  const ast = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const dialogs = new Set(['ConfirmDialog', 'Dialog'])
  for (const statement of ast.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
      && /\/(confirm-dialog|dialog)(\.js)?$/.test(statement.moduleSpecifier.text) && statement.importClause?.name) {
      dialogs.add(statement.importClause.name.text)
    }
  }
  const findings = []
  const visit = node => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && dialogs.has(node.tagName.getText(ast))) {
      const words = node.attributes.properties.filter(ts.isJsxAttribute)
        .filter(attribute => /^(title|confirmLabel)$/.test(attribute.name.getText(ast)))
        .map(attribute => attribute.initializer?.getText(ast) ?? '').join(' ')
      if (/保存せずに|保存していない変更|入力.*破棄|変更.*破棄|捨てて移る|破棄して移る|破棄して切り替える/.test(words)) {
        findings.push(`${name}: unsaved confirmation must use UnsavedLeaveDialog`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return findings
}
