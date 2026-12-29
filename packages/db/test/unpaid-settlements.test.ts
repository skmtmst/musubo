import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { listUnpaidAccountSettlements } from '../src/affiliate-payouts';
import { asD1 } from './d1-test-helper';
describe('月をまたぐ未払い', () => {
  it('古い順、会社と店の境目、出力済みと支払い済み、51件目を返す', async () => {
    const sqlite = new Database(':memory:');
    sqlite.exec(readFileSync(new URL('../bootstrap.sql', import.meta.url), 'utf8'));
    sqlite.pragma('foreign_keys = OFF');
    const insert = sqlite.prepare(`INSERT INTO affiliate_settlements
      (id, organization_id, line_account_id, period_from, period_to, total_amount_minor, state, closed_by, idempotency_key)
      VALUES (?, ?, ?, ?, ?, 1000, ?, 'staff', ?)`);
    const add = (id: string, state = 'closed', tenant = 't', shop = 's', month = '08') =>
      insert.run(id, tenant, shop, `2026-${month}-01`, `2026-${month}-28`, state, id);
    add('aug'); add('sep', 'exported', 't', 's', '09');
    add('paid', 'paid'); add('individual', 'partial'); add('other-shop', 'closed', 't', 'other'); add('other-tenant', 'closed', 'other');
    const db = asD1(sqlite);
    expect((await listUnpaidAccountSettlements(db, {tenantId:'t',lineAccountId:'s',offset:0})).items.map(x => x.settlementId)).toEqual(['aug','sep']);
    sqlite.prepare(`INSERT INTO affiliate_payout_batches (id,organization_id,line_account_id,settlement_id,total_amount_minor,line_count,state,created_by) VALUES ('b','t','s','aug',1000,1,'exported','staff')`).run();
    expect((await listUnpaidAccountSettlements(db, {tenantId:'t',lineAccountId:'s',offset:0})).items[0].csvExported).toBe(1);
    for (let i=0;i<110;i++) add(`more-${String(i).padStart(3,'0')}`);
    const first = await listUnpaidAccountSettlements(db,{tenantId:'t',lineAccountId:'s',offset:0});
    const second = await listUnpaidAccountSettlements(db,{tenantId:'t',lineAccountId:'s',offset:50});
    expect(first.items).toHaveLength(50); expect(first.hasMore).toBe(true);
    expect(new Set([...first.items,...second.items].map(x=>x.settlementId)).size).toBe(100);
    sqlite.close();
  });
});
