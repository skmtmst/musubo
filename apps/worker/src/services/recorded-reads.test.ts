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
