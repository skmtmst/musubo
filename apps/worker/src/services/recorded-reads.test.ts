import type { D1PreparedStatement } from '@cloudflare/workers-types';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { duplicateGuard } from './duplicate-operation.js';
import { recordReads, type RecordedReads } from './recorded-reads.js';

let testDb: SqliteD1;
const run = (sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).run(...args);
const holds = async (reads: RecordedReads) => {
  const statements: D1PreparedStatement[] = reads.unchanged((condition, binds, source) => duplicateGuard(testDb.db, condition, binds, source));
  try { await testDb.db.batch(statements); return true; } catch { return false; }
};
beforeEach(() => {
  testDb = createTestD1({ loginPolicy: 'off' });
  run(`INSERT INTO folders (id, kind, name, account_id) VALUES ('f-1', 'scenario', 'A', NULL), ('f-2', 'scenario', 'B', NULL)`);
});

describe('まとめて読んだ時', () => {
  const both = (reads: RecordedReads) => reads.db.batch<{ name: string }>([
    reads.db.prepare('SELECT name FROM folders WHERE id = ?').bind('f-1'),
    reads.db.prepare('SELECT name FROM folders WHERE id = ?;').bind('f-2'),
  ]);

  it.each(['f-1', 'f-2'])('読んだ文を1つも漏らさず控え、%s だけが変わっても通さない', async (id) => {
    const reads = recordReads(testDb.db);
    expect((await both(reads)).map((result) => result.results)).toEqual([[{ name: 'A' }], [{ name: 'B' }]]);
    expect(await holds(reads)).toBe(true);
    run(`UPDATE folders SET name = 'C' WHERE id = ?`, id);
    expect(await holds(reads)).toBe(false);
  });

  it('途中の文が失敗したら全体が失敗し、書く文と、控えない所で作った文は受け取らない', async () => {
    const reads = recordReads(testDb.db);
    const good = () => reads.db.prepare('SELECT name FROM folders');
    await expect(reads.db.batch([good(), reads.db.prepare('SELECT nothing FROM folders')])).rejects.toThrow('nothing');
    expect(reads.unchanged(() => ({}) as D1PreparedStatement)).toEqual([]);
    await expect(reads.db.batch([good(), testDb.db.prepare('SELECT 1')])).rejects.toThrow('recorded_reads_foreign_statement');
    for (const sql of [`DELETE FROM folders RETURNING id`, `WITH x AS (SELECT 1) DELETE FROM folders`]) {
      expect(() => reads.db.prepare(sql)).toThrow('recorded_reads_are_read_only');
    }
    expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM folders').get()).toEqual({ n: 2 });
  });
});

it('同じ問い合わせを読み直しても、先に検査で使った結果と照合する', async () => {
  const reads = recordReads(testDb.db);
  const read = () => reads.db.prepare('SELECT name FROM folders WHERE id = ?').bind('f-1').first();
  await read();
  run(`UPDATE folders SET name = 'C' WHERE id = 'f-1'`);
  await read();
  expect(await holds(reads)).toBe(false);
});

describe('検査で読んだ結果の照合', () => {
  const read = (id: string) => {
    const reads = recordReads(testDb.db);
    return reads.db.prepare('SELECT id, name, account_id FROM folders WHERE id = ?;').bind(id).first().then(() => reads);
  };

  it('変わっていなければ通し、値が変わる・行が消えると通さない', async () => {
    const reads = await read('f-1');
    expect(await holds(reads)).toBe(true);
    run(`UPDATE folders SET name = 'C' WHERE id = 'f-1'`);
    expect(await holds(reads)).toBe(false);
    run(`UPDATE folders SET name = 'A' WHERE id = 'f-1'`);
    expect(await holds(reads)).toBe(true);
    run(`DELETE FROM folders WHERE id = 'f-1'`);
    expect(await holds(reads)).toBe(false);
  });

  it('無いと読んだ物が後から現れたら通さない', async () => {
    const reads = await read('f-3');
    expect(await holds(reads)).toBe(true);
    run(`INSERT INTO folders (id, kind, name, account_id) VALUES ('f-3', 'scenario', 'C', NULL)`);
    expect(await holds(reads)).toBe(false);
  });

  it('一覧で読んだ時は、行が増えても減っても通さない', async () => {
    const reads = recordReads(testDb.db);
    await reads.db.prepare(`SELECT id FROM folders WHERE kind = 'scenario'`).all();
    expect(await holds(reads)).toBe(true);
    run(`INSERT INTO folders (id, kind, name, account_id) VALUES ('f-3', 'scenario', 'C', NULL)`);
    expect(await holds(reads)).toBe(false);
    run(`DELETE FROM folders WHERE id IN ('f-2', 'f-3')`);
    expect(await holds(reads)).toBe(false);
  });
});
