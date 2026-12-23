import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
// @ts-expect-error 点検の道具は素のJSで型定義を持たない。
import { loadCatalog, scanCodeFile } from './v8-pattern-audit.mjs'

const root = resolve(__dirname, '../..')
const catalog = loadCatalog()
const pattern = catalog.patterns.find((item: { id: string }) => item.id === 'status-badge')

it.each([
  'v8/affiliates/parts.tsx', 'v8/analytics/common.tsx', 'v8/auto-replies/list-table.tsx',
  'v8/booking-menus/tabs/menus-tab.tsx', 'v8/booking-menus/tabs/staff-tab.tsx',
  'v8/broadcasts/list.tsx', 'v8/common-vars/list-table.tsx', 'v8/friend-add/list.tsx',
  'v8/friend-detail/overview-tab.tsx', 'v8/reminders/detail.tsx',
  'v8/scenario-detail/detail.tsx', 'v8/scenario-detail/scenario-detail-body.tsx',
  'v8/scenarios/list.tsx', 'v8/settings/emergency/health.tsx', 'v8/webinars/list.tsx',
  'components/chats/friend-info-sections.tsx',
  'components/scenarios/bulk-preview-modal.tsx',
  'components/support/support-inbox.tsx',
])('%s の状態表示に旧部品の利用を戻さない', (file) => {
  const rel = `apps/web/src/${file}`
  const hits = scanCodeFile(pattern, rel, readFileSync(resolve(root, rel), 'utf8'), catalog._global, root)
  const signals = file === 'v8/broadcasts/list.tsx' ? ['old-pill', 'own-badge'] : ['old-pill']
  expect(hits.filter((hit: { signal: string }) => signals.includes(hit.signal))).toEqual([])
})
