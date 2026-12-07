import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { expect, test } from 'vitest'

function screens(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = resolve(dir, entry.name)
    return entry.isDirectory() ? screens(file) : file.endsWith('.tsx') && !file.includes('.test.') ? [file] : []
  })
}

const ON_OFF_SCREENS = screens(resolve('src/v8'))

test('シナリオ一括オン・オフは猶予待ち(runUndoable)を使わず即時楽観更新(runOptimistic)を呼ぶ', () => {
  const filePath = resolve('src/v8/scenarios/list.tsx')
  const source = readFileSync(filePath, 'utf8')
  const tree = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let callsOptimistic = false
  let callsUndoable = false
  const scanBody = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === 'runOptimistic') callsOptimistic = true
      if (node.expression.text === 'runUndoable') callsUndoable = true
    }
    ts.forEachChild(node, scanBody)
  }
  const findBulkToggle = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'runBulkToggle' && node.initializer) {
      scanBody(node.initializer)
      return
    }
    ts.forEachChild(node, findBulkToggle)
  }
  findBulkToggle(tree)
  expect(callsOptimistic).toBe(true)
  expect(callsUndoable).toBe(false)
})

test('全画面のオン・オフを設定用のチェックボックスへ戻さない', () => {
  const found = ON_OFF_SCREENS.filter(file => /(?:import[^;]*\bSettingCheckbox\b|<SettingCheckbox\b)/.test(readFileSync(file, 'utf8')))
  expect(found).toEqual([])
})
