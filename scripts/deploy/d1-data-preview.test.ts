import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error JS CLI
import { d1PreviewArgs, previewData, validatePreviewSql, validatePreviewResults } from './d1-data-preview.mjs'

const sql = readFileSync('scripts/verification/832_restaurant-scope-items-preview.sql', 'utf8')
const dirs: string[] = []
function fixture(query = sql) {
  const root = mkdtempSync(join(tmpdir(), 'd1-preview-'))
  dirs.push(root)
  mkdirSync(join(root, 'packages/db/migrations'), { recursive: true })
  mkdirSync(join(root, 'scripts/verification'), { recursive: true })
  writeFileSync(join(root, 'packages/db/migrations/832_test.sql'), '-- not executed')
  writeFileSync(join(root, 'scripts/verification/832_test-preview.sql'), query)
  return { root, environment: 'staging', database: 'nen-line-stg', migration: '832_test.sql' }
}
afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })))
const safe = () => [{ target_staff_count: 1, target_row_count: 1 }]

describe('D1 data preview', () => {
  it.each(['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'CREATE', 'DROP', 'ALTER', 'ATTACH', 'PRAGMA', 'DETACH', 'VACUUM', 'REINDEX', 'ANALYZE', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'RETURNING'])('rejects %s before a D1 request', keyword => {
    const execute = vi.fn(safe)
    expect(() => previewData({ ...fixture(`WITH x AS (SELECT 1) ${keyword} anything`), execute })).toThrow()
    expect(execute).not.toHaveBeenCalled()
  })
  it.each(['SELECT 1; DELETE FROM staff_members', 'WITH x AS (DELETE FROM staff_members RETURNING *) SELECT * FROM x', 'SELECT load_extension(1)', 'SELECT writefile(1, 2)', 'SELECT "UPDATE"', 'SELECT 1; SELECT 2', 'SELECT 1 /* unterminated', "SELECT 'unterminated", 'EXPLAIN SELECT 1', 'SELECT 1 RETURNING 1'])('rejects unsafe or unsupported syntax: %s', query => {
    expect(() => validatePreviewSql(query)).toThrow()
  })
  it('accepts comments, escaped literals and the supported SELECT/WITH query', () => {
    expect(validatePreviewSql("-- comment\nSELECT 'it''s safe; --' AS x; /* end */")).toContain('SELECT')
    expect(validatePreviewSql(sql)).toBe(sql)
  })
  it.each(['production', '', undefined])('rejects environment %s before a D1 request', environment => {
    const execute = vi.fn(safe)
    expect(() => previewData({ ...fixture(), environment, execute })).toThrow(/検証用/)
    expect(execute).not.toHaveBeenCalled()
  })
  it('rejects a production database even with staging environment', () => {
    const execute = vi.fn(safe)
    expect(() => previewData({ ...fixture(), database: 'production-db', execute })).toThrow(/検証用/)
    expect(execute).not.toHaveBeenCalled()
  })
  it.each(['', '../832_test.sql', '832_missing.sql'])('rejects an invalid migration: %s', migration => {
    const execute = vi.fn(safe)
    expect(() => previewData({ ...fixture(), migration, execute })).toThrow()
    expect(execute).not.toHaveBeenCalled()
  })
  it('requires exactly one numbered preview file', () => {
    const options = fixture()
    writeFileSync(join(options.root, 'scripts/verification/832_duplicate-preview.sql'), 'SELECT 1')
    expect(() => previewData({ ...options, execute: vi.fn(safe) })).toThrow(/1件/)
    expect(() => previewData({ ...options, migration: '833_test.sql', execute: vi.fn(safe) })).toThrow()
  })
  it.each(['name', 'email', 'phone', 'id', 'permission_keys'])('rejects personal or unapproved result column %s', field => {
    expect(() => validatePreviewResults([{ ...safe()[0], [field]: 'PRIVATE' }])).toThrow(/列/)
  })
  it('also rejects disguised personal values and nested columns', () => {
    expect(() => validatePreviewResults([{ target_staff_count: 'PRIVATE', target_row_count: 1 }])).toThrow()
    expect(() => validatePreviewResults([{ ...safe()[0], anonymous_examples: JSON.stringify([{ email: 'PRIVATE' }]) }])).toThrow()
    const example = { role_bundle: 'reception', access_level: 'full', before_edit: [], before_view: [], after_edit: ['PRIVATE'], after_view: [], will_change: 1 }
    expect(() => validatePreviewResults([{ ...safe()[0], anonymous_examples: JSON.stringify([example]) }])).toThrow()
    expect(() => validatePreviewResults([{ ...safe()[0], counts_by_role: JSON.stringify([{ role_bundle: 'PRIVATE', access_level: 'full', eligible_count: 1, target_count: 1 }]) }])).toThrow()
    expect(() => validatePreviewResults([])).toThrow()
  })
  it('counts one affected staff/row, excludes personal fields and makes zero SQLite changes', () => {
    const code = `
import sqlite3, json, sys
c=sqlite3.connect(':memory:')
c.executescript("""
CREATE TABLE staff_members(id TEXT, name TEXT, email TEXT, phone TEXT, role TEXT, role_bundle TEXT, access_level TEXT, permission_keys TEXT, view_permission_keys TEXT);
INSERT INTO staff_members VALUES ('private-id','PRIVATE','PRIVATE','PRIVATE','staff','reception','full','[]','[]');
INSERT INTO staff_members VALUES ('private-owner','PRIVATE','PRIVATE','PRIVATE','owner','operations','full','[]','[]');
INSERT INTO staff_members VALUES ('private-invalid','PRIVATE','PRIVATE','PRIVATE','staff','operations','full','bad-json','[]');
INSERT INTO staff_members VALUES ('private-custom','PRIVATE','PRIVATE','PRIVATE','staff','custom','full','[]','[]');
""")
c.row_factory=sqlite3.Row
before=c.total_changes
rows=[dict(r) for r in c.execute(sys.stdin.read())]
assert c.total_changes == before
print(json.dumps(rows))
`
    const result = spawnSync('python3', ['-c', code], { input: sql, encoding: 'utf8' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).not.toContain('PRIVATE')
    const rows = validatePreviewResults(JSON.parse(result.stdout))
    expect(rows[0].target_staff_count).toBe(1)
    expect(rows[0].target_row_count).toBe(1)
    expect(rows[0].invalid_json_count).toBe(1)
    const example = JSON.parse(rows[0].anonymous_examples)[0]
    expect(example.before_edit).toEqual([])
    expect(example.after_edit).toEqual(['/restaurant-test/reservations'])
    expect(example.after_view).toEqual(['/restaurant-test/inventory', '/restaurant-test/menu', '/restaurant-test/tables'])
  })
  it('executes the original comment-prefixed 832 SQL with real local wrangler', () => {
    const options = fixture()
    const config = join(options.root, 'wrangler.toml')
    const seed = join(options.root, 'seed.sql')
    const state = join(options.root, 'state')
    writeFileSync(config, `name = "d1-preview-test"
compatibility_date = "2026-01-01"
[[d1_databases]]
binding = "DB"
database_name = "nen-line-stg"
database_id = "00000000-0000-0000-0000-000000000000"
`)
    writeFileSync(seed, `
CREATE TABLE staff_members(id TEXT, name TEXT, email TEXT, phone TEXT, role TEXT, role_bundle TEXT, access_level TEXT, permission_keys TEXT, view_permission_keys TEXT);
INSERT INTO staff_members VALUES ('fixture-viewer','PRIVATE','PRIVATE','PRIVATE','staff','view_only','read_only','[]','[]');
INSERT INTO staff_members VALUES ('fixture-owner','PRIVATE','PRIVATE','PRIVATE','owner','operations','full','[]','[]');
INSERT INTO staff_members VALUES ('fixture-admin','PRIVATE','PRIVATE','PRIVATE','admin','operations','full','[]','[]');
INSERT INTO staff_members VALUES ('fixture-unclassified','PRIVATE','PRIVATE','PRIVATE','staff',NULL,'full','[]','[]');
`)
    const wrangler = resolve('node_modules/wrangler/bin/wrangler.js')
    const run = (args: string[]) => {
      // This is an execution guard, not a source-text contract: never start
      // wrangler unless this integration test explicitly targets the local DB.
      if (!args.includes('--local') || args.includes('--remote')) {
        throw new Error('Integration test refuses non-local D1 execution')
      }
      return spawnSync(process.execPath, [wrangler, ...args, '--config', config, '--persist-to', state], {
        cwd: options.root, encoding: 'utf8', timeout: 30_000,
        // Keep real credentials/config out of this strictly local integration test.
        env: { PATH: process.env.PATH, TMPDIR: tmpdir(), HOME: options.root, XDG_CONFIG_HOME: options.root, WRANGLER_SEND_METRICS: 'false', CI: 'true' },
      })
    }
    const seeded = run(['d1', 'execute', 'nen-line-stg', '--local', '--file', seed, '--json'])
    expect(seeded.status, seeded.stderr).toBe(0)
    const snapshot = () => {
      const result = run(['d1', 'execute', 'nen-line-stg', '--local', '--command=SELECT role, role_bundle, access_level, permission_keys, view_permission_keys FROM staff_members ORDER BY id', '--json'])
      expect(result.status, result.stderr).toBe(0)
      return JSON.parse(result.stdout)[0].results
    }
    const before = snapshot()
    const execute = (database: string, query: string) => {
      // Use the same argv builder as production, changing only the execution target.
      const args = d1PreviewArgs(database, query).slice(1).map((arg: string) => arg === '--remote' ? '--local' : arg)
      const result = run(args)
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).not.toContain('PRIVATE')
      const body = JSON.parse(result.stdout)
      expect(body[0].success).toBe(true)
      expect(body[0].meta.changes ?? 0).toBe(0)
      expect(body[0].meta.changed_db).not.toBe(true)
      return body[0].results
    }
    const rows = previewData({ ...options, execute })
    expect(snapshot()).toEqual(before)
    expect(rows[0].target_staff_count).toBe(1)
    expect(rows[0].target_row_count).toBe(1)
    expect(JSON.parse(rows[0].counts_by_role)).toEqual([{ role_bundle: 'view_only', access_level: 'read_only', eligible_count: 1, target_count: 1 }])
    const example = JSON.parse(rows[0].anonymous_examples)[0]
    expect(example.before_view).toEqual([])
    expect(example.after_edit).toEqual([])
    expect(example.after_view).toHaveLength(6)
    expect(example.will_change).toBe(1)
  }, 90_000)
  it.each(['good', 'personal', 'error', 'invalid', 'changed', 'changed-db'])('CLI captures remote output and publishes only validated summaries (%s)', scenario => {
    const options = fixture()
    const summary = join(options.root, 'summary.md')
    const stub = join(options.root, 'npx')
    writeFileSync(stub, `#!/usr/bin/env node
if (${JSON.stringify(scenario)} === 'error') { console.error('PRIVATE'); process.exit(1); }
console.log(${JSON.stringify(scenario)} === 'invalid' ? 'PRIVATE' : JSON.stringify([{ success: true, meta: { changes: ${scenario === 'changed' ? 1 : 0}, changed_db: ${scenario === 'changed-db'} }, results: [${JSON.stringify(scenario === 'personal' ? { ...safe()[0], email: 'PRIVATE' } : safe()[0])}] }]));
`, { mode: 0o755 })
    const result = spawnSync(process.execPath, [join(process.cwd(), 'scripts/deploy/d1-data-preview.mjs')], {
      cwd: options.root, encoding: 'utf8', env: { PATH: `${options.root}:${process.env.PATH}`, PREVIEW_ENVIRONMENT: 'staging', DB_NAME: 'nen-line-stg', TARGET_MIGRATION: options.migration, GITHUB_STEP_SUMMARY: summary },
    })
    expect(result.status).toBe(scenario === 'good' ? 0 : 1)
    expect(result.stdout + result.stderr).not.toContain('PRIVATE')
    if (scenario === 'good') expect(readFileSync(summary, 'utf8')).toContain('変更予定人数: 1 人 / 変更予定行数: 1 行')
    else expect(existsSync(summary)).toBe(false)
  })
})
