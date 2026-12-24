import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { D1_MAX_COMPOUND_SELECT_TERMS, selectCompoundParts } from '../src/compound-select.js';
import { asD1 } from './d1-test-helper.js';

const db = () => {
  const real = asD1(new Database(':memory:'));
  const prepared: string[] = [];
  const batch = vi.fn((statements: D1PreparedStatement[]) => real.batch(statements));
  return { db: { prepare: (sql: string) => { prepared.push(sql); return real.prepare(sql); }, batch } as unknown as D1Database, prepared, batch };
};
const value = (at: number) => ({ sql: 'SELECT ? AS value', binds: [at] });
const range = (count: number) => Array.from({ length: count }, (_, at) => at);

describe('つなぐ SELECT を D1 の上限で分ける', () => {
  it.each([[0, 0, 0], [1, 1, 0], [5, 1, 0], [6, 2, 1], [52, 11, 1]])('%d 個は %d 文に分け、2文以上なら1回の batch で送り、順番を保つ', async (count, statements, batches) => {
    const target = db();
    expect((await selectCompoundParts<{ value: number }>(target.db, range(count).map(value))).map((row) => row.value)).toEqual(range(count));
    expect(target.prepared).toHaveLength(statements);
    expect(target.batch).toHaveBeenCalledTimes(batches);
  });

  it('前置きと、その値を、分けた文のそれぞれに付ける', async () => {
    const target = db();
    const rows = await selectCompoundParts<{ v: string; value: number }>(target.db, range(7).map((at) => ({ sql: 'SELECT v, ? AS value FROM shared', binds: [at] })), {
      wrap: (sql) => `WITH shared(v) AS (SELECT ?) ${sql}`, sharedBinds: ['x'],
    });
    expect(rows).toEqual(range(7).map((at) => ({ v: 'x', value: at })));
  });

  it('値の数（100個）と文の長さ（100KB）でも分ける', async () => {
    const many = db();
    const columns = range(40).map(() => '?').join(',');
    expect(await selectCompoundParts(many.db, range(4).map(() => ({ sql: `SELECT ${columns}`, binds: range(40) })))).toHaveLength(4);
    expect(many.prepared).toHaveLength(2);
    const long = db();
    expect(await selectCompoundParts(long.db, range(4).map(() => ({ sql: `SELECT '${'あ'.repeat(14_000)}' AS value` })))).toHaveLength(4);
    expect(long.prepared).toHaveLength(2);
    for (const sql of long.prepared) expect(new TextEncoder().encode(sql).length).toBeLessThanOrEqual(100_000);
  });

  it('1つでも失敗したら、読めた分も返さない', async () => {
    const parts = [...range(8).map(value), { sql: 'SELECT value FROM missing', binds: [] }];
    await expect(selectCompoundParts(db().db, parts)).rejects.toThrow('no such table: missing');
  });

  it('試験用の D1 も、上限を超える文を失敗させる', () => {
    const join = (count: number) => range(count).map((at) => `SELECT ${at}`).join(' UNION ');
    const target = asD1(new Database(':memory:'));
    expect(() => target.prepare(join(D1_MAX_COMPOUND_SELECT_TERMS))).not.toThrow();
    expect(() => target.prepare(join(D1_MAX_COMPOUND_SELECT_TERMS + 1))).toThrow('too many terms in compound SELECT');
  });
});
