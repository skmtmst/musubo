import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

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
