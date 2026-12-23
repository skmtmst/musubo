import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
// @ts-expect-error 点検の道具は素のJSで型定義を持たない。
import { loadCatalog, scanCodeFile } from './v8-pattern-audit.mjs'

const root = resolve(__dirname, '../..')
const catalog = loadCatalog()
const pattern = catalog.patterns.find((item: { id: string }) => item.id === 'status-badge')

it.each([
  'lib/line-account-state.ts',
  'v8/accounts-detail/view.ts',
  'v8/analytics/common.tsx',
  'v8/analytics/funnel.tsx',
  'v8/analytics/saved.tsx',
  'v8/analytics/search-console.tsx',
  'v8/analytics/url-clicks.tsx',
  'v8/common-vars/list-model.tsx',
  'v8/hq-broadcasts/model.ts',
  'v8/mileage/rewards.tsx',
  'v8/nen-campaigns/list.tsx',
  'v8/webinar-edit/helpers.ts',
])('%s の状態表示に自作の札や旧部品の利用を戻さない', (file) => {
  const rel = `apps/web/src/${file}`
  const hits = scanCodeFile(pattern, rel, readFileSync(resolve(root, rel), 'utf8'), catalog._global, root)
  expect(hits.filter((hit: { signal: string }) => ['own-badge', 'old-pill'].includes(hit.signal))).toEqual([])
})
