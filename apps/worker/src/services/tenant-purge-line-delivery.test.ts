import { expect, it } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge } from './tenant-data-purge.js';

const TABLES = ['line_delivery_connections', 'line_delivery_settings', 'line_delivery_menus'];

it('会社が退会すると、Uber Direct の鍵とデリバリーの設定が消え、別の会社の分は残る', async () => {
  const s = createTestD1({ foreignKeys: true, now: () => new Date('2026-12-29T00:00:00Z') });
  const run = (sql: string, ...args: unknown[]) => s.raw.prepare(sql).run(...args);
  const rows = (id: string) => TABLES.map((table) => s.raw.prepare(`SELECT * FROM ${table} WHERE account_id=?`).all(id));
  try {
    for (const t of ['ended', 'live']) {
      run("INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES(?,?,'active','2026-01-01')", t, t);
      run('INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret) VALUES(?,?,?,?,?,?)', t, t, t, t, 'token', 'secret');
      run('INSERT INTO rt_organizations(id,account_id,tenant_id,name) VALUES(?,?,?,?)', t, t, t, t);
      run('INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES(?,?,?,?,?)', t, t, t, t, t);
      run("INSERT INTO rt_menu_items(id,store_id,kind,name,price,category) VALUES(?,?,'a_la_carte','料理',1000,'メイン')", t, t);
      run("INSERT INTO line_delivery_connections(account_id,store_id,credentials_encrypted,connected_at,updated_at) VALUES(?,?,'sealed','2026-01-01','2026-01-01')", t, t);
      run("INSERT INTO line_delivery_settings(account_id,store_id,updated_at) VALUES(?,?,'2026-01-01')", t, t);
      run('INSERT INTO line_delivery_menus(menu_id,account_id,line_price) VALUES(?,?,1500)', t, t);
    }
    const live = rows('live');
    expect(live.map((list) => list.length)).toEqual([1, 1, 1]);
    run("UPDATE tenants SET plan_status='canceled' WHERE id='ended'");
    expect(await processTenantDataPurge({ DB: s.db, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' }, { now: '2026-12-29T00:00:00Z' })).toMatchObject({ completed: 1, failedTenants: 0 });
    expect(rows('ended')).toEqual([[], [], []]);
    expect(rows('live')).toEqual(live);
    expect(s.raw.pragma('foreign_key_check')).toEqual([]);
  } finally { s.raw.close(); }
});
