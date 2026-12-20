import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { listBroadcastActivity } from '../src/broadcast-lifecycle.js';
import { asD1 } from './d1-test-helper.js';

it('paginates mixed JST/UTC activity by instant with stable ties', async () => {
  const sqlite = new Database(':memory:');
  try {
    for (const table of ['broadcast_lifecycle_events', 'broadcast_approval_events']) {
      sqlite.exec(`CREATE TABLE ${table} (id TEXT, broadcast_id TEXT, action TEXT, actor_staff_id TEXT, reason TEXT, created_at TEXT)`);
    }
    sqlite.exec(`INSERT INTO broadcast_lifecycle_events VALUES
      ('a', 'b', 'created', NULL, NULL, '2026-12-11T10:00:00.000+09:00'),
      ('c', 'b', 'updated', NULL, NULL, '2026-12-11T10:10:00.000+09:00'),
      ('e', 'b', 'stopped', NULL, NULL, '2026-12-11T10:06:00.000');
      INSERT INTO broadcast_approval_events VALUES
      ('b', 'b', 'requested', NULL, NULL, '2026-12-11T01:05:00.000Z'),
      ('d', 'b', 'approved', NULL, NULL, '2026-12-11T01:10:00.000Z');`);
    const db = asD1(sqlite);
    const first = await listBroadcastActivity(db, 'b', { limit: 2 });
    expect(first.entries.map(row => row.action)).toEqual(['approved', 'updated']);
    const next = await listBroadcastActivity(db, 'b', { limit: 2, cursor: Number(first.nextCursor) });
    const last = await listBroadcastActivity(db, 'b', { limit: 2, cursor: Number(next.nextCursor) });
    expect(last.entries.map(row => row.action)).toEqual(['created']);
    expect(next.entries.map(row => row.action)).toEqual(['stopped', 'requested']);
  } finally { sqlite.close(); }
});
