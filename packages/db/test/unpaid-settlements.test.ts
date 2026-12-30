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
    sqlite.exec("INSERT INTO affiliates(id,name,code,tenant_id,line_account_id) VALUES('person','紹介者','person','t','s');");
    const insert = sqlite.prepare(`INSERT INTO affiliate_settlements
      (id, organization_id, line_account_id, period_from, period_to, total_amount_minor, state, closed_by, idempotency_key)
      VALUES (?, ?, ?, ?, ?, 1000, ?, 'staff', ?)`);
    const add = (id: string, state = 'closed', tenant = 't', shop = 's', month = '08', amount = 1000) => {
      insert.run(id, tenant, shop, `2026-${month}-01`, `2026-${month}-28`, state, id);
      sqlite.prepare(`INSERT INTO affiliate_settlement_lines (id,settlement_id,affiliate_id_history,entry_id_history,amount_minor) VALUES (?,?,'person',?,?)`).run(id+'-line',id,id+'-entry',amount);
    };
    add('aug'); add('sep', 'closed', 't', 's', '09');
    add('paid', 'paid'); add('individual', 'partial'); add('other-shop', 'closed', 't', 'other'); add('other-tenant', 'closed', 'other');
    const db = asD1(sqlite);
    expect((await listUnpaidAccountSettlements(db, {tenantId:'t',lineAccountId:'s',offset:0})).items.map(x => x.settlementId)).toEqual(['aug','sep']);
    sqlite.prepare(`INSERT INTO affiliate_payout_batches (id,organization_id,line_account_id,settlement_id,total_amount_minor,line_count,state,created_by) VALUES ('b','t','s','aug',1000,1,'exported','staff')`).run();
    expect((await listUnpaidAccountSettlements(db, {tenantId:'t',lineAccountId:'s',offset:0})).items.map(x => x.settlementId)).toEqual(['sep']);
    add('zero', 'closed', 't', 's', '07', 0);
    add('deduction', 'closed', 't', 's', '07', -1000);
    add('offset', 'closed', 't', 's', '07', 1000);
    sqlite.prepare(`INSERT INTO affiliate_settlement_lines (id,settlement_id,affiliate_id_history,adjustment_id_history,amount_minor) VALUES ('offset-minus','offset','person','adjustment',-1000)`).run();
    expect((await listUnpaidAccountSettlements(db, {tenantId:'t',lineAccountId:'s',offset:0})).items.map(x => x.settlementId)).toEqual(['sep']);
    sqlite.prepare(`INSERT INTO affiliate_settlement_lines (id,settlement_id,affiliate_id_history,entry_id_history,amount_minor) VALUES ('sep-zero','sep','zero-person','zero-entry',0), ('sep-negative','sep','negative-person','negative-entry',-1000)`).run();
    expect((await listUnpaidAccountSettlements(db, {tenantId:'t',lineAccountId:'s',offset:0})).items[0].payeeCount).toBe(1);
    for (let i=0;i<110;i++) add(`more-${String(i).padStart(3,'0')}`);
    const first = await listUnpaidAccountSettlements(db,{tenantId:'t',lineAccountId:'s',offset:0});
    const second = await listUnpaidAccountSettlements(db,{tenantId:'t',lineAccountId:'s',offset:50});
    expect(first.items).toHaveLength(50); expect(first.hasMore).toBe(true);
    expect(new Set([...first.items,...second.items].map(x=>x.settlementId)).size).toBe(100);
    sqlite.close();
  });
  it('行が無い紹介者は振込人数に数えず除外額だけを返す', async()=>{
    const sqlite=new Database(':memory:');
    sqlite.exec(readFileSync(new URL('../bootstrap.sql', import.meta.url),'utf8'));
    sqlite.pragma('foreign_keys = OFF');
    sqlite.exec(`INSERT INTO affiliate_settlements(id,organization_id,line_account_id,period_from,period_to,total_amount_minor,state,closed_by,idempotency_key) VALUES('old','t','s','2026-08-01','2026-08-31',3000,'closed','staff','old');
      INSERT INTO affiliate_settlement_lines(id,settlement_id,affiliate_id_history,entry_id_history,amount_minor) VALUES('line','old','missing','entry',3000);`);
    const result=await listUnpaidAccountSettlements(asD1(sqlite),{tenantId:'t',lineAccountId:'s',offset:0});
    expect(result.items).toMatchObject([{payeeCount:0,excludedDeletedCount:1,excludedDeletedAmount:3000}]);
    sqlite.close();
  });

});
