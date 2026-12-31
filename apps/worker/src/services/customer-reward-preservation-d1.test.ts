import { expect, it } from 'vitest';
import { rewardDeletionFixture, all } from '../test-utils/customer-reward-deletion-fixture.js';
import { preserveCustomerRewards } from './customer-reward-preservation.js';

it('金融保持のSQLを実ローカルD1のEXPLAINでも処理できる', async () => {
  const { mf, db } = await rewardDeletionFixture();
  try {
    const queries: Array<{ sql: string; values: unknown[] }> = [];
    const trace = new Proxy(db, { get(native, key) {
      if (key === 'prepare') return (sql: string) => ({ bind: (...values: unknown[]) => {
        queries.push({ sql, values });
        return native.prepare(sql).bind(...values);
      } });
      return Reflect.get(native, key);
    } });
    const guard = (condition: string, values: unknown[]) => {
      const sql = `SELECT 1 WHERE ${condition}`;
      queries.push({ sql, values });
      return db.prepare(sql).bind(...values);
    };
    await preserveCustomerRewards(trace, 'acc1', 'buyer', await all(db, "SELECT * FROM conversion_events WHERE friend_id='buyer'"), guard);
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      const plan = await db.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).bind(...query.values).all<{ detail: string }>();
      expect(plan.success).toBe(true);
      expect(plan.results.every(row => typeof row.detail === 'string')).toBe(true);
    }
  } finally {
    await mf.dispose();
  }
}, 120_000);
