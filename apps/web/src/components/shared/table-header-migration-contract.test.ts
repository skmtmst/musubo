// @vitest-environment happy-dom
import React from 'react'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { join } from 'node:path'
import ts from 'typescript'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { countDebt, totals } from '../../../scripts/design-debt.mjs'
import { readDesignImpactBaseline } from '../../../scripts/design-impact-baseline.mjs'
import { DataTable, TableHeadRow, Td, Th, Tr } from './table'

const SRC = join(__dirname, '..', '..')
const baseline = readDesignImpactBaseline()
const targets = baseline.tableHeaderMigrationTargets
const nativeHeaderExceptions = new Set(baseline.nativeTableHeaderExceptions)
const v8NativeHeaders: Record<string, number> = {
  'app/accounts/migration.tsx': 8,
  'app/duplicates/page.tsx': 12,
}
const sources = Object.fromEntries(
  targets.map((path) => [path, readFileSync(join(SRC, path), 'utf8')]),
)

function analyzeTableTags(filePath: string, source: string) {
  const tree = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let importsTh = false
  let thCount = 0
  let headCount = 0
  const thClasses: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === '@/components/shared/table') {
      const bindings = node.importClause?.namedBindings
      if (bindings && ts.isNamedImports(bindings) && bindings.elements.some((e) => e.name.text === 'Th')) {
        importsTh = true
      }
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = node.tagName.getText(tree)
      if (name === 'Th') {
        thCount += 1
        const clsAttr = node.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(tree) === 'className') as ts.JsxAttribute | undefined
        if (clsAttr?.initializer && ts.isStringLiteral(clsAttr.initializer)) thClasses.push(clsAttr.initializer.text)
      }
      if (name === 'TableHeadRow' || name === 'thead') headCount += 1
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return { importsTh, thCount, headCount, thClasses }
}

afterEach(cleanup)

describe('共通化済みの表見出し契約', () => {
  it('共通のDataTable・TableHeadRow・Thが見出しセルを描画する', () => {
    const { container } = render(
      React.createElement(DataTable, null,
        React.createElement('thead', null,
          React.createElement(TableHeadRow, null, React.createElement(Th, null, '名前')),
        ),
        React.createElement('tbody', null,
          React.createElement(Tr, null, React.createElement(Td, null, '山田太郎')),
        ),
      ),
    )
    expect(container.querySelector('thead th')?.textContent).toBe('名前')
    expect(container.querySelector('tbody td')?.textContent).toBe('山田太郎')
  })

  it('一覧に登録した画面の標準見出しを共通Thで維持し、重複指定を重ねない', () => {
    const duplicatesCell =
      /\b(?:px-3|py-0|text-left|text-right|text-center|text-ink-faint|text-caption|font-semibold|whitespace-nowrap|uppercase|tracking-wider)\b/

    let migrated = 0
    for (const [path, source] of Object.entries(sources)) {
      const info = analyzeTableTags(path, source)
      migrated += info.thCount
      if (!(path in v8NativeHeaders)) {
        expect(info.importsTh, `${path} が共通Thをimportしていない`).toBe(true)
        expect(info.headCount, `${path} に表見出しの行がない`).toBeGreaterThan(0)
        expect(info.thCount, `${path} に共通Thの利用箇所が無い`).toBeGreaterThan(0)
      }
      for (const cls of info.thClasses) {
        expect(cls, `${path} が共通Thへ .cell と同値の指定を重ねている`).not.toMatch(duplicatesCell)
      }
    }
    expect(migrated).toBeGreaterThan(0)
  })

  it('登録した詳細・V8専用テーブルだけ直書きthを許す', { timeout: 30000 }, () => {
    for (const path of targets.filter((path) => !nativeHeaderExceptions.has(path) && !(path in v8NativeHeaders))) {
      expect(sources[path]).not.toMatch(/<th\b/)
    }
    for (const [path, limit] of Object.entries(v8NativeHeaders)) {
      expect(targets).toContain(path)
      expect(sources[path].match(/<th\b/g)?.length ?? 0, `${path} の専用見出しを増やさない`).toBe(limit)
    }
    for (const path of nativeHeaderExceptions) {
      expect(targets, `${path} は表見出しの監視対象にありません`).toContain(path)
      expect(sources[path].match(/<th\b/g), `${path} の例外対象が無くなっています`).not.toBeNull()
    }

    const debt = totals(countDebt().counts) as Record<string, number>
    expect(debt['direct-th']).toBeGreaterThan(0)
  })
})
