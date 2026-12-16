import test from 'node:test'
import assert from 'node:assert/strict'
import { templatePage, capture } from './templates-lane-helper.mjs'
import { mockFetch } from './mock-local.mjs'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
async function sampleFixture(method, path) {
  const result = await mockFetch(method, path)
  if (method === 'GET' && new URL(path, 'http://localhost').pathname === '/api/templates') {
    const json = JSON.parse(result.body)
    if (Array.isArray(json.data) && json.data[0]) json.data[0].name = `【見本】${json.data[0].name}`
    return { ...result, body: JSON.stringify(json) }
  }
  return result
}

for (const width of [1152, 1440]) test(`見本の札を出さず名前は編集、行は右欄を開く ${width}`, async () => {
  const { browser, page } = await templatePage('/templates', width, sampleFixture)
  try {
    const row = page.locator('tr[data-row-id]').filter({ hasText: '【見本】' }).first()
    await row.waitFor()
    assert.equal(await row.getByText('見本', { exact: true }).count(), 0)
    const link = row.locator('a[data-row-link]').first()
    assert.ok(new URL(await link.getAttribute('href'), page.url()).pathname === '/templates/edit')
    await row.locator('[data-list-name-description]').click()
    const panel = page.getByRole('dialog')
    await panel.waitFor()
    assert.equal(await page.locator('tr[data-row-id]').count() > 0, true)
    assert.equal(await panel.locator('[data-line-preview-part="device-frame"]').count(), 1)
    await capture(page, 'ecf08a3d-sample-row', width)
  } finally { await page.close(); await browser.close() }
})

test('画面一覧のテンプレート詳細は対象未指定の案内でなく実際の詳細を調べる', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'template-detail-inventory-'))
  const base = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'
  const expected = JSON.parse((await mockFetch('GET', '/api/templates/template-1')).body).data
  assert.ok(expected.name)
  try {
    await promisify(execFile)(process.execPath, [fileURLToPath(new URL('./presentation-audit.mjs', import.meta.url)), base, directory, '--compare-url', base], {
      env: { ...process.env, PRESENTATION_ROUTES: '/templates/detail' },
    })
    const rows = JSON.parse(await readFile(join(directory, 'presentation.json'), 'utf8'))
    assert.deepEqual(rows.map(row => row.width), [1024, 1152, 1440])
    for (const row of rows) {
      assert.equal(row.error, undefined)
      assert.equal(row.existingError, undefined)
      assert.deepEqual(row.errors, [])
      assert.deepEqual(row.newFindings, [])
      assert.ok(row.title?.includes(expected.name), `実際のテンプレート名を表示する: ${row.title}`)
    }
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('友だち詳細の一覧検査は概要と情報欄の実際の対象を測る', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'friend-detail-inventory-'))
  const base = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'
  try {
    await promisify(execFile)(process.execPath, [fileURLToPath(new URL('./presentation-audit.mjs', import.meta.url)), base, directory, '--compare-url', base], {
      env: { ...process.env, PRESENTATION_ROUTES: '/friends/detail,/friends/detail?tab=info' },
    })
    const rows = JSON.parse(await readFile(join(directory, 'presentation.json'), 'utf8'))
    assert.equal(rows.length, 6)
    for (const row of rows) {
      assert.equal(row.error, undefined)
      assert.equal(row.existingError, undefined)
      assert.deepEqual(row.errors, [])
      assert.deepEqual(row.newFindings, [])
      const url = new URL(row.route, base)
      assert.equal(url.searchParams.get('id'), 'friend-1')
      assert.ok(row.title, '対象未指定の案内ではなく友だちの見出しがある')
    }
    for (const width of [1024, 1152, 1440]) {
      assert.deepEqual(rows.filter(row => row.width === width).map(row => new URL(row.route, base).searchParams.get('tab')), [null, 'info'])
    }
  } finally { await rm(directory, { recursive: true, force: true }) }
})
