import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { readUiSource } from '../../../scripts/test-ui-source.mjs'
import { describe, expect, it } from 'vitest'

const APP = path.join(__dirname, '..', '..', 'app')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    if (fs.statSync(full).isDirectory()) walk(full, out)
    else if (full.endsWith('.tsx')) out.push(full)
  }
  return out
}

function callsUsePageTitle(filePath: string, source: string): boolean {
  const tree = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let found = false
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'usePageTitle') {
      found = true
    }
    if (!found) ts.forEachChild(node, visit)
  }
  visit(tree)
  return found
}

const NOT_YET_MIGRATED = [
  'auto-replies/edit/page.tsx',
  'auto-replies/page.tsx',
  'booking/bookings/detail/page.tsx',
  'booking/bookings/page.tsx',
  'booking/menus/staff/page.tsx',
  'booking/staff/page.tsx',
  'broadcasts/detail/page.tsx',
  'broadcasts/new/page.tsx',
  'broadcasts/page.tsx',
  'duplicates/page.tsx',
  'ec-commerce/page.tsx',
  'events/bookings/page.tsx',
  'events/edit/page.tsx',
  'events/page.tsx',
  'form-submissions/edit/page.tsx',
  'friends/detail/page.tsx',
  'inflow-links/detail/page.tsx',
  'inflow-links/page.tsx',
  'nen-campaigns/edit/page.tsx',
  'nen-campaigns/page.tsx',
  'notifications/page.tsx',
  'reminders/edit/page.tsx',
  'reminders/page.tsx',
  'restaurant-test/terms/page.tsx',
  'scenarios/first-step/page.tsx',
  'scenarios/mode/page.tsx',
  'scenarios/page.tsx',
  'staff/page.tsx',
  'tags/edit/page.tsx',
  'tags/page.tsx',
  'templates/carousel/page.tsx',
  'templates/detail/page.tsx',
  'templates/edit/page.tsx',
  'users/page.tsx',
  'webhooks/page.tsx',
  'webinars/edit/page.tsx',
  'webinars/new/page.tsx',
  'webinars/page.tsx',
]

describe('画面名は上部バーだけが持つ', () => {
  it('本文に画面名を出すファイルを増やさない', () => {
    const offenders = walk(APP)
      .filter((f) => /<Header\s+title=/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(APP, f))
      .sort()
    const unexpected = offenders.filter((f) => !NOT_YET_MIGRATED.includes(f))
    expect(unexpected, '本文に画面名を出す新しいファイルが増えた').toEqual([])
  })

  it('移行済み画面はAST上でusePageTitleを呼び、単独の二重見出しを持たない', () => {
    const moved = [
      'broadcasts/detail/page.tsx',
      'webinars/edit/page.tsx',
      'health/page.tsx',
      'templates/detail/page.tsx',
      '../v8/scenario-detail/detail.tsx',
      'events/edit/page.tsx',
      'form-submissions/edit/page.tsx',
      'pools/page.tsx',
      'rich-menus/edit/page.tsx',
      'rich-menus/new/page.tsx',
      'search-console/page.tsx',
      'restaurant-test/stores/new/page.tsx',
      'booking/staff/shifts/page.tsx',
    ]
    for (const rel of moved) {
      const full = path.join(APP, rel)
      const src = readUiSource(full, 'utf8')
      expect(callsUsePageTitle(full, src), `${rel} が上部バーへ名前を渡していない`).toBe(true)
    }

    const cleaned: Array<[string, string]> = [
      ['health/page.tsx', 'BAN検知ダッシュボード'],
      ['templates/detail/page.tsx', 'テンプレートの詳細'],
      ['../v8/nen-campaigns/edit.tsx', 'NEN配信を編集する'],
      ['../v8/scenario-detail/detail.tsx', 'シナリオ詳細'],
      ['webinars/edit/page.tsx', 'ウェビナー編集'],
    ]
    for (const [rel, title] of cleaned) {
      const src = readUiSource(path.join(APP, rel), 'utf8')
      expect(src, `${rel} に単独の二重見出しが戻っている`).not.toContain(
        '<Header title="' + title + '" />',
      )
    }
  })
})
