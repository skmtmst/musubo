import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { resolveCommonVarValuesAt } from '../src/common-vars/index.js';
import { asD1 } from './d1-test-helper.js';

let sqlite: Database.Database;
beforeEach(() => {
  sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(import.meta.dirname, '..', 'bootstrap.sql'), 'utf8'));
  sqlite.exec(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
    VALUES ('account-a', 'channel-a', '本店', 'token-a', 'secret-a')`);
});
afterEach(() => sqlite.close());

function insert(key: string, type: string, value: string, fallback: string | null = null) {
  sqlite.prepare(`INSERT INTO common_vars
    (id, line_account_id, name, var_key, type, value, fallback_value, valid_until, expiry_behavior, version)
    VALUES (?, 'account-a', ?, ?, ?, ?, ?, ?, ?, 1)`)
    .run(key, key, key, type, value, fallback, fallback === null ? null : '2026-09-01T00:00:00.000Z', fallback === null ? 'stop' : 'fallback');
}
const resolve = async (...keys: string[]) => {
  const result = await resolveCommonVarValuesAt(asD1(sqlite), 'account-a', keys, '2026-09-10T00:00:00.000Z');
  if (!result.ok) throw new Error(JSON.stringify(result.failures));
  return result;
};

it('本来の値を、はい・いいえと日本語の日時で返し、保存した値は変えない', async () => {
  insert('parking', 'boolean', 'true'); insert('smoking', 'boolean', 'false'); insert('deadline', 'datetime', '2026-09-16T10:00');
  const { values, entries } = await resolve('parking', 'smoking', 'deadline');
  expect(values).toMatchObject({ parking: 'はい', smoking: 'いいえ', deadline: '2026年9月16日 10:00' });
  expect(entries.map(entry => entry.value)).toEqual(['はい', 'いいえ', '2026年9月16日 10:00']);
  expect(sqlite.prepare(`SELECT value FROM common_vars ORDER BY id`).pluck().all()).toEqual(['2026-09-16T10:00', 'true', 'false']);
});

it('代わりの値も同じ見せ方で返す', async () => {
  insert('parking', 'boolean', 'true', 'false'); insert('deadline', 'datetime', '2026-08-01T10:00', '2026-12-31T00:05');
  const { values, entries } = await resolve('parking', 'deadline');
  expect(values).toMatchObject({ parking: 'いいえ', deadline: '2026年12月31日 00:05' });
  expect(entries.map(entry => entry.source)).toEqual(['fallback', 'fallback']);
});

it('壊れた古い値と、ほかの種別はその文字のまま返す', async () => {
  insert('parking', 'boolean', 'yes'); insert('deadline', 'datetime', '来週'); insert('note', 'text', 'true'); insert('day', 'date', '2026-02-30');
  const { values } = await resolve('parking', 'deadline', 'note', 'day');
  expect(values).toEqual({ parking: 'yes', deadline: '来週', note: 'true', day: '2026-02-30' });
});

it('年月日は、本来の値も代わりの値も日本語の年月日で返す', async () => {
  insert('holiday', 'date', '2026-09-16'); insert('opening', 'date', '2026-08-01', '2026-12-31');
  const { values } = await resolve('holiday', 'opening');
  expect(values).toMatchObject({ holiday: '2026年9月16日', opening: '2026年12月31日' });
});
