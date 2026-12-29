import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { pageRoutes, coverage } from './route-coverage.mjs'
import { MOBILE_ROUTES } from './browser-env.mjs'

const root = fileURLToPath(new URL('../../../../', import.meta.url))
test('全画面と電話画面と分割表に欠落・廃止・重複がない', () => {
  const routes = JSON.parse(execFileSync(process.execPath, [join(root, 'apps/web/scripts/v8-guard/presentation-audit.mjs'), '--list-routes'], { encoding: 'utf8' }))
  const plan = JSON.parse(readFileSync(join(root, '.github/scripts/v8-screen-shard-plan.json'), 'utf8'))
  const result = coverage(pageRoutes(join(root, 'apps/web/src/app')), routes, Object.values(MOBILE_ROUTES), plan.inventory.groups)
  for (const [kind, values] of Object.entries(result)) assert.deepEqual(values, [], kind)
})
test('新規入口、削除済み登録、同一URLの重複、区画の不足を検出する', () => {
  const result = coverage(['/new', '/kept', '/m/todo'], ['/kept', '/kept', '/removed'], ['/m/todo'], [['/kept', '/foreign', '/kept']])
  assert.deepEqual(result.missing, ['/new'])
  assert.deepEqual(result.stale, ['/removed'])
  assert.deepEqual(result.duplicates, ['/kept'])
  assert.deepEqual(result.missingShards, ['/removed'])
  assert.deepEqual(result.staleShards, ['/foreign'])
  assert.deepEqual(result.duplicateShards, ['/kept'])
  for (const values of Object.values(coverage(['/kept'], ['/kept'], [], [['/kept']]))) assert.deepEqual(values, [])
})
test('グループと動的入口を走査し電話幅をPC登録で代用しない', t => {
  const dir = mkdtempSync(join(tmpdir(), 'route-coverage-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const path of ['(staff)/friends', 'items/[id]']) {
    mkdirSync(join(dir, path), { recursive: true })
    writeFileSync(join(dir, path, 'page.tsx'), 'export default function Page() {}')
  }
  assert.deepEqual(pageRoutes(dir).sort(), ['/friends', '/items/[id]'])
  assert.deepEqual(coverage(['/m/todo'], ['/m/todo'], ['/friends'], [['/m/todo']]).wrongViewport, ['/m/todo', '/friends'])
})
