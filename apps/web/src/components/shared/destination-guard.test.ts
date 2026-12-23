// @vitest-environment happy-dom
import React from 'react'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import ts from 'typescript'
import { useDetailPanelUrl } from './detail-panel'
import { ListPage } from '@/components/templates'

const root = join(process.cwd(), 'src')
function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? files(path) : path.endsWith('.tsx') && !path.includes('.test.') ? [path] : []
  })
}
const legacyEntries = ['v8/auto-replies/edit/wizard.tsx', 'v8/reminders/list.tsx', 'v8/reminders/new/new.tsx', 'v8/rich-menus/new/create.tsx']
const targets = [...files(join(root, 'v8')), ...legacyEntries.map(path => join(root, path))]

function violations(path: string, source: string): string[] {
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const errors: string[] = []
  function visit(node: ts.Node) {
    if (ts.isObjectLiteralExpression(node)) {
      const property = (name: string) => node.properties.find((part): part is ts.PropertyAssignment => ts.isPropertyAssignment(part) && part.name.getText(tree) === name)
      if (property('label') && property('external')?.initializer.kind === ts.SyntaxKind.TrueKeyword && !property('href')) {
        errors.push(`${relative(root, path)}: ↗には新しいタブで開くhrefが必要`)
      }
    }
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node
      const tag = opening.tagName.getText(tree)
      const open = opening.attributes.properties.find(part => ts.isJsxAttribute(part) && part.name.getText(tree) === 'open')
      if (['Dialog', 'ConfirmDialog', 'DetailPanel'].includes(tag) && open?.getText(tree).includes('duplicateTarget')) errors.push(`${relative(root, path)}: 複製で確認・名前の窓を出さない`)
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return errors
}

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

describe('全V8画面の行き先と詳細URL復元の契約', () => {
  it('↗はhrefで開き、複製の確認窓を持たない', () => {
    expect(targets.flatMap(path => violations(path, readFileSync(path, 'utf8')))).toEqual([])
  })

  it('禁止パターンを検出できる', () => {
    expect(violations('broken.tsx', `const item = { label: '見る', external: true, onSelect: () => router.push('/friends') }; const view = <ConfirmDialog open={duplicateTarget !== null} />`)).toHaveLength(2)
    expect(violations('valid.tsx', `const item = { label: '見る', external: true, href: 'https://example.com' }; const view = <ConfirmDialog open={deleteTarget !== null} />`)).toEqual([])
  })

  it('選ぶ窓の共通幅トークンを保つ', () => {
    expect(readFileSync(join(root, 'app/globals.css'), 'utf8')).toContain('--tpl-picker-narrow-width: 640px')
  })

  it('ListPage外枠はタイトルと本体を描画し、useDetailPanelUrlはURLクエリから詳細IDを復元・更新する', () => {
    window.history.replaceState(null, '', '/reminders?detail=rem-42')
    function Probe() {
      const [selected, setSelected] = useDetailPanelUrl('detail')
      return React.createElement(
        ListPage,
        { title: 'リマインダ', boardId: 'test' },
        React.createElement('div', null,
          React.createElement('span', { 'data-testid': 'selected' }, selected ?? 'none'),
          React.createElement('button', { type: 'button', onClick: () => setSelected('rem-99') }, '次を開く'),
          React.createElement('button', { type: 'button', onClick: () => setSelected(null) }, '閉じる'),
        ),
      )
    }
    render(React.createElement(Probe))
    expect(screen.getByTestId('selected').textContent).toBe('rem-42')
    fireEvent.click(screen.getByRole('button', { name: '次を開く' }))
    expect(screen.getByTestId('selected').textContent).toBe('rem-99')
    expect(window.location.search).toContain('detail=rem-99')
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    expect(screen.getByTestId('selected').textContent).toBe('none')
    expect(window.location.search).not.toContain('detail=')
  })
})
