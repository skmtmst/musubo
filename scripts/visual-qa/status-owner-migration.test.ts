import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
// @ts-expect-error 点検の道具は素のJSで型定義を持たない。
import { loadCatalog, scanCodeFile } from './v8-pattern-audit.mjs'

const root = resolve(__dirname, '../..')
const catalog = loadCatalog()
const pattern = catalog.patterns.find((item: { id: string }) => item.id === 'status-badge')

it.each([
  'affiliates/parts.tsx', 'analytics/common.tsx', 'auto-replies/list-table.tsx',
  'booking-menus/tabs/menus-tab.tsx', 'booking-menus/tabs/staff-tab.tsx',
  'broadcasts/list.tsx', 'common-vars/list-table.tsx', 'friend-add/list.tsx',
  'reminders/detail.tsx', 'scenarios/list.tsx', 'webinars/list.tsx',
])('%s の状態表示に旧部品の別名利用を戻さない', (file) => {
  const rel = `apps/web/src/v8/${file}`
  const hits = scanCodeFile(pattern, rel, readFileSync(resolve(root, rel), 'utf8'), catalog._global, root)
  expect(hits.filter((hit: { signal: string }) => hit.signal === 'old-pill')).toEqual([])
})
