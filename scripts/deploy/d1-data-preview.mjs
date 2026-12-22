import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const countColumns = new Set(['target_staff_count', 'target_row_count', 'unchanged_eligible_count', 'invalid_json_count'])
const columns = new Set([...countColumns, 'counts_by_role', 'anonymous_examples'])
const bundles = new Set(['operations', 'reception', 'view_only', null])
const accessLevels = new Set(['full', 'read_only'])
const scopeKeys = new Set(['reservations', 'inventory', 'google', 'menu', 'tables', 'line-followup'].map(key => `/restaurant-test/${key}`))
const forbidden = /\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|ANALYZE|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|RETURNING)\b/i
const functions = new Set(['values', 'select', 'from', 'where', 'and', 'or', 'not', 'when', 'then', 'else', 'on', 'having', 'distinct', 'as', 'in', 'exists', 'defaults', 'count', 'sum', 'coalesce', 'json_valid', 'json_type', 'json_each', 'json_group_array', 'json_object', 'json'])

// Fail closed: lex the entire input, never remove comments with a regex that can
// accidentally turn a quoted string into executable SQL. Quoted identifiers and
// extension/UDF calls are deliberately outside this small preview SQL dialect.
export function validatePreviewSql(sql) {
  const tokens = []
  let pos = 0
  while (pos < sql.length) {
    const rest = sql.slice(pos)
    const skipped = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)/.exec(rest)
    if (skipped) { pos += skipped[0].length; continue }
    if (rest.startsWith('/*')) throw new Error('preview SQL のコメントが閉じていません')
    const token = /^(?:'(?:[^']|'')*'|[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?|[(),.;=*<>!+/%|-])/.exec(rest)?.[0]
    if (!token || forbidden.test(token)) throw new Error('preview SQL に許可されない構文があります')
    tokens.push(token)
    pos += token.length
  }
  if (tokens.at(-1) === ';') tokens.pop()
  if (!tokens.length || !/^(SELECT|WITH)$/i.test(tokens[0]) || tokens.includes(';')) {
    throw new Error('preview は単一の SELECT / WITH だけ実行できます')
  }
  for (let i = 0; i < tokens.length - 1; i++) {
    if (/^[A-Za-z_]/.test(tokens[i]) && tokens[i + 1] === '(' && !functions.has(tokens[i].toLowerCase())) {
      throw new Error('preview SQL に許可されない関数があります')
    }
  }
  return sql
}

function count(value) { return Number.isSafeInteger(value) && value >= 0 }
function exactKeys(row, allowed) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).length !== allowed.size || Object.keys(row).some(key => !allowed.has(key))) {
    throw new Error('preview の結果に許可されない列があります')
  }
}
function jsonArray(value) {
  if (typeof value !== 'string' || value.length > 100_000) throw new Error('preview の集計結果が不正です')
  let rows
  try { rows = JSON.parse(value) } catch { throw new Error('preview の集計JSONが不正です') }
  if (!Array.isArray(rows) || rows.length > 20) throw new Error('preview の集計件数が不正です')
  return rows
}

// Column names alone do not prevent `email AS target_staff_count`. Validate all
// values, including nested JSON, before any bytes reach logs or the job summary.
export function validatePreviewResults(rows) {
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error('preview の結果件数が不正です')
  const row = rows[0]
  if (!row || Object.keys(row).some(key => !columns.has(key)) || !Object.hasOwn(row, 'target_row_count') || !Object.hasOwn(row, 'target_staff_count')) {
    throw new Error('preview の結果に許可されない列があります')
  }
  for (const [key, value] of Object.entries(row)) {
    if (countColumns.has(key)) {
      if (!count(value)) throw new Error('preview の件数が不正です')
      continue
    }
    const entries = jsonArray(value)
    for (const entry of entries) {
      exactKeys(entry, new Set(key === 'counts_by_role'
        ? ['role_bundle', 'access_level', 'eligible_count', 'target_count']
        : ['role_bundle', 'access_level', 'before_edit', 'before_view', 'after_edit', 'after_view', 'will_change']))
      if (!bundles.has(entry.role_bundle) || !accessLevels.has(entry.access_level)) throw new Error('preview の権限区分が不正です')
      if (key === 'counts_by_role') {
        if (!count(entry.eligible_count) || !count(entry.target_count)) throw new Error('preview の区分件数が不正です')
      } else {
        if (![0, 1].includes(entry.will_change)) throw new Error('preview の変更フラグが不正です')
        for (const field of ['before_edit', 'before_view', 'after_edit', 'after_view']) {
          if (!Array.isArray(entry[field]) || entry[field].length > 6 || entry[field].some(item => !scopeKeys.has(item))) throw new Error('preview の権限の例が不正です')
        }
      }
    }
  }
  return rows
}

export function previewData({ environment, database, migration, root = '.', execute = executeD1 }) {
  // Check before reading SQL or invoking a remote command (even when called outside Actions).
  if (environment !== 'staging' || database !== 'nen-line-stg') throw new Error('preview は検証用 D1 だけで実行できます')
  if (!/^\d{3,}_[A-Za-z0-9_-]+\.sql$/.test(migration ?? '') || !existsSync(`${root}/packages/db/migrations/${migration}`)) {
    throw new Error('存在する migration ファイルを1件指定してください')
  }
  const number = migration.split('_')[0]
  const files = readdirSync(`${root}/scripts/verification`).filter(name => name.startsWith(`${number}_`) && /^[0-9]{3,}_[A-Za-z0-9_-]+-preview\.sql$/.test(name))
  if (files.length !== 1) throw new Error('対象番号の preview SQL が1件必要です（未対応・重複は実行しません）')
  const sql = validatePreviewSql(readFileSync(`${root}/scripts/verification/${files[0]}`, 'utf8'))
  return validatePreviewResults(execute(database, sql))
}

export function d1PreviewArgs(database, sql) {
  return ['wrangler', 'd1', 'execute', database, '--remote', `--command=${sql}`, '--json']
}

function executeD1(database, sql) {
  // Capture both streams. Neither the SQL response nor remote error text is logged.
  const result = spawnSync('npx', d1PreviewArgs(database, sql), { encoding: 'utf8', maxBuffer: 1024 * 1024 })
  if (result.error || result.status !== 0) throw new Error('検証 D1 の読み取りに失敗しました（件数は不明）')
  let body
  try { body = JSON.parse(result.stdout) } catch { throw new Error('検証 D1 の応答が不正です') }
  if (!Array.isArray(body) || body.length !== 1 || body[0]?.success !== true || (body[0]?.meta?.changes ?? 0) !== 0 || body[0]?.meta?.changed_db === true) throw new Error('検証 D1 の応答が不正です')
  return body[0].results
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const rows = previewData({ environment: process.env.PREVIEW_ENVIRONMENT, database: process.env.DB_NAME, migration: process.env.TARGET_MIGRATION })
    const summary = `## 検証 D1 の変更予定（読み取りのみ）\n\n変更予定人数: ${rows[0].target_staff_count} 人 / 変更予定行数: ${rows[0].target_row_count} 行\n\n適用は行っていません。この実行時点の件数です。適用直前に再確認してください。\n\n\`\`\`json\n${JSON.stringify(rows, null, 2)}\n\`\`\`\n`
    if (!process.env.GITHUB_STEP_SUMMARY) throw new Error('ジョブの要約の出力先がありません')
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
    console.log('preview: 検査済みの件数と匿名の例をジョブの要約へ出力しました')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
