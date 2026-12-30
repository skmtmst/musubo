import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite';
import type { Env } from '../worker-env';
vi.mock('../lib/audit-log', () => ({auditLog: () => {}}));
vi.mock('../services/account-access', () => ({getVisibleLineAccountScope: async()=> ({allowedAccountIds:['shop']})}));
import { affiliatePayouts } from './affiliate-payouts';
it('実際のSQLiteとHTTPで古い締めを読み出す', async()=> {
 const f = createTestD1({foreignKeys:false});
 f.raw.prepare(`INSERT INTO affiliate_settlements (id,organization_id,line_account_id,period_from,period_to,total_amount_minor,state,closed_by,idempotency_key) VALUES ('aug','tenant','shop','2026-08-01','2026-08-31',1000,'closed','staff','aug')`).run();
 f.raw.exec(`INSERT INTO affiliate_settlement_lines (id,settlement_id,affiliate_id,entry_id_history,amount_minor) VALUES ('line','aug','person','entry',1000);`);
 f.raw.exec("INSERT INTO affiliates(id,name,code,tenant_id,line_account_id) VALUES('person','紹介者','person','tenant','shop');");
 const app=new Hono<Env>();
 app.use('*',async(c,next)=>{c.set('staff',{id:'staff',role:'owner',tenantId:'tenant'} as never);await next()});
 app.route('/',affiliatePayouts);
 const response=await app.request('/api/affiliate-settlements/unpaid?lineAccountId=shop',{}, {DB:f.db} as Env['Bindings']);
 expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({success:true,data:{items:[{settlementId:'aug',totalAmount:1000}],hasMore:false}});
 f.raw.exec(` INSERT INTO affiliate_bank_profiles (affiliate_id,organization_id,line_account_id,bank_code,bank_name,branch_code,branch_name,account_type,account_number_encrypted,account_last4,account_holder_name,account_fingerprint,last_idempotency_key,last_request_fingerprint)
 VALUES ('person','tenant','shop','0001','銀行','001','本店','ordinary','encrypted','1234','ﾃｽﾄ','fingerprint','bank-key','bank-request');`);
 const create = (key: string) => app.request('/api/affiliate-payout-batches', {method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify({lineAccountId:'shop',settlementId:'aug',expectedVersion:1,bankFormat:'zengin_csv'})}, {DB:f.db} as Env['Bindings']);
 const created=await create('first-batch-key');
 expect(created.status,JSON.stringify(await created.clone().json())).toBe(201);
 expect((await create('second-batch-key')).status).toBe(409);
 expect(f.raw.prepare('SELECT COUNT(*) AS n FROM affiliate_payout_batches').get()).toEqual({n:1});
 f.raw.close();
});

it('紹介者の行が無い締めは振込人数に重ねず手で精算する額をHTTPで返す', async()=> {
 const f=createTestD1({foreignKeys:false});
 f.raw.exec(`INSERT INTO affiliate_settlements(id,organization_id,line_account_id,period_from,period_to,total_amount_minor,state,closed_by,idempotency_key) VALUES('missing','tenant','shop','2026-08-01','2026-08-31',3000,'closed','staff','missing');
 INSERT INTO affiliate_settlement_lines(id,settlement_id,affiliate_id_history,entry_id_history,amount_minor) VALUES('missing-line','missing','old-person','entry',3000);`);
 const app=new Hono<Env>();
 app.use('*',async(c,next)=>{c.set('staff',{id:'staff',role:'owner',tenantId:'tenant'} as never);await next()});app.route('/',affiliatePayouts);
 const response=await app.request('/api/affiliate-settlements/unpaid?lineAccountId=shop',{}, {DB:f.db} as Env['Bindings']);
 expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({data:{items:[{payeeCount:0,excludedDeletedCount:1,excludedDeletedAmount:3000}]}});
 const create=await app.request('/api/affiliate-payout-batches',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':'missing-person-batch'},body:JSON.stringify({lineAccountId:'shop',settlementId:'missing',expectedVersion:1,bankFormat:'zengin_csv'})},{DB:f.db} as Env['Bindings']);
 expect(create.status).toBe(409);
 expect(await create.json()).toMatchObject({code:'NOTHING_TO_TRANSFER',data:{excludedDeletedCount:1,excludedDeletedAmount:3000}});
 expect(f.raw.prepare('SELECT COUNT(*) AS n FROM affiliate_payout_batches').get()).toEqual({n:0});
 f.raw.close();
});
