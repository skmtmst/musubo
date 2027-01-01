import { expect, it } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge } from './tenant-data-purge.js';

const TABLES = ['shopping_connect_tickets', 'shopping_connections', 'shopping_customers', 'shopping_orders', 'shopping_events'];

it('Shopify をつないだ会社が退会すると、接続・カート・注文の記録が消え、別の会社の分は残る', async () => {
  const s = createTestD1({ foreignKeys: true, now: () => new Date('2026-12-28T00:00:00Z') });
  const run = (sql: string, ...args: unknown[]) => s.raw.prepare(sql).run(...args);
  const at = '2026-01-01T00:00:00.000Z';
  const rows = (t: string) => TABLES.map((table) => {
    const by = table === 'shopping_connections' ? 'id' : table === 'shopping_connect_tickets' ? 'account_id' : 'connection_id';
    return s.raw.prepare(`SELECT * FROM ${table} WHERE ${by}=?`).all(t);
  });
  try {
    for (const t of ['ended', 'live']) {
      run("INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES(?,?,'active','2026-01-01')", t, t);
      run('INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret) VALUES(?,?,?,?,?,?)', t, t, t, t, 'token', 'secret');
      run('INSERT INTO friends(id,line_user_id,line_account_id) VALUES(?,?,?)', t, `U-${t}`, t);
      run("INSERT INTO shopping_connections(id,organization_id,account_id,shop_domain,shop_name,status,access_token_encrypted,created_by,created_at,updated_at) VALUES(?,?,?,?,?,'stopped','sealed','owner',?,?)", t, t, t, `${t}.example.invalid`, t, at, at);
      run('INSERT INTO shopping_connect_tickets(ticket_hash,account_id,staff_id,expires_at) VALUES(?,?,?,?)', t, t, 'owner', at);
      run("INSERT INTO shopping_customers(ref,connection_id,friend_id,delivery_encrypted,created_at,updated_at) VALUES(?,?,?,'sealed',?,?)", t, t, t, at, at);
      run("INSERT INTO shopping_orders(connection_id,order_id,customer_ref,order_number,attempt,awaiting_payment,created_at) VALUES(?,?,?,'#1','a',0,?)", t, t, t, at);
      run("INSERT INTO shopping_events(id,connection_id,order_id,kind,next_at,created_at) VALUES(?,?,?,'fee',?,?)", t, t, t, at, at);
    }
    const live = rows('live');
    expect(live.map((list) => list.length)).toEqual([1, 1, 1, 1, 1]);
    run("UPDATE tenants SET plan_status='canceled' WHERE id='ended'");
    expect(await processTenantDataPurge({ DB: s.db, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' }, { now: '2026-12-28T00:00:00Z' }))
      .toMatchObject({ completed: 1, failedTenants: 0 });
    expect(rows('ended')).toEqual([[], [], [], [], []]);
    expect(rows('live')).toEqual(live);
    expect(s.raw.pragma('foreign_key_check')).toEqual([]);
  } finally { s.raw.close(); }
});
