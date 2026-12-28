import { expect, it } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge } from './tenant-data-purge.js';

it('別々の会社が共有フォームを残して進んでも、最後の所属を失わず次回に消せる', async () => {
  const sqlite = createTestD1({ foreignKeys: true });
  const now = '2026-12-01T00:00:00.000Z';
  try {
    for (const id of ['a', 'b']) {
      sqlite.raw.prepare(`INSERT INTO tenants(id,name,plan_status,retention_anchor_at)
        VALUES(?,?,'canceled','2026-01-01')`).run(id, id);
      sqlite.raw.prepare(`INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret)
        VALUES(?,?,?,?,'token','secret')`).run(id, id, id, id);
    }
    sqlite.raw.exec(`INSERT INTO forms(id,name) VALUES('shared','form');
      INSERT INTO form_accounts(form_id,line_account_id) VALUES('shared','a'),('shared','b');
      INSERT INTO form_opens(id,form_id) VALUES('open','shared');
      INSERT INTO form_test_tokens(id,form_id,token_hash,expires_at) VALUES('token','shared','hash','2027-01-01');
      INSERT INTO form_capacity_claims(form_id,slot_key,submission_id,created_at) VALUES('shared','slot','sub','2026-01-01');`);
    let release: () => void = () => {};
    const bothReached = new Promise<void>(resolve => { release = resolve; });
    let arrived = 0;
    // 各実行が別の会社を取得した場合を再現する。フォームを調べた後の所属削除を同時に進める。
    const targeted = (tenantId: string): D1Database => {
      const wrap = (sql: string, statement: D1PreparedStatement): D1PreparedStatement => {
        if (!sql.includes('COALESCE(julianday(purge_requested_at)') && !sql.startsWith('DELETE FROM form_accounts WHERE')) return statement;
        return new Proxy(statement, {
        get(target, prop, receiver) {
          if (prop === 'bind') return (...args: unknown[]) => wrap(sql, target.bind(...args));
          if (prop === 'all' && sql.includes('COALESCE(julianday(purge_requested_at)')) return async () => {
            const result = await target.all<{ id: string }>();
            return { ...result, results: result.results.filter(row => row.id === tenantId) };
          };
          if (prop === 'run' && sql.startsWith('DELETE FROM form_accounts WHERE')) return async () => {
            arrived++;
            if (arrived >= 2) release();
            await bothReached;
            return target.run();
          };
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
        });
      };
      return new Proxy(sqlite.db, {
        get(target, prop, receiver) {
          if (prop === 'prepare') return (sql: string) => wrap(sql, target.prepare(sql));
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    };
    const first = await Promise.all(['a', 'b'].map(id => processTenantDataPurge({
      DB: targeted(id), TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true',
    }, { now })));
    expect(arrived).toBeGreaterThanOrEqual(2);
    const retry = await processTenantDataPurge({ DB: sqlite.db, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' }, { now });
    const state = JSON.stringify({first,retry,links:sqlite.raw.prepare('SELECT * FROM form_accounts').all(),
      tenants:sqlite.raw.prepare('SELECT id,data_purged_at FROM tenants').all(),
      failures:sqlite.raw.prepare("SELECT after_json FROM audit_events WHERE action='tenant_data.purge_failed'").all()});
    for (const table of ['forms', 'form_accounts', 'form_opens', 'form_test_tokens', 'form_capacity_claims']) {
      expect(sqlite.raw.prepare(`SELECT count(*) AS n FROM ${table}`).get(), `${table}: ${state}`).toEqual({ n: 0 });
    }
    expect(sqlite.raw.prepare("SELECT count(*) AS n FROM tenants WHERE id IN ('a','b') AND data_purged_at IS NULL").get()).toEqual({ n: 0 });
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  } finally { sqlite.raw.close(); }
}, 30_000);
