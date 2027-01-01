import { createRequire } from 'node:module';
import { Hono } from 'hono';
import { markAffiliatePayoutExported } from '@line-crm/db';
import { expect, it, vi } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { localRestaurantD1 } from '../test-utils/restaurant-speed-d1.js';
import { sha256Hex } from '../middleware/auth.js';
import { affiliatePayouts } from './affiliate-payouts.js';
import { anonymizeAffiliates } from '../services/affiliate-anonymization.js';
import type { Env } from '../worker-env.js';

it('実D1の監査トリガーがあってもCSVの受け取りと名前の控えを保存できる',async()=>{
 const require=createRequire(import.meta.url);vi.stubEnv('MINIFLARE_WORKERD_PATH',require('workerd').default);
 const fixture=createTestD1();let runtime:Awaited<ReturnType<typeof localRestaurantD1>>['runtime']|undefined;
 try{
  const {seedDeletionRecords}=await import('../../../../packages/db/test/fixtures/customer-deletion.mjs');
  seedDeletionRecords(fixture.raw,'receipt','receipt-friend');
  const native=await localRestaurantD1(fixture);runtime=native.runtime;
  const exported=await markAffiliatePayoutExported(native.db,{tenantId:'fixture-tenant',lineAccountId:'fixture-account',batchId:'receipt-0-batch',expectedVersion:1,idempotencyKey:'receipt-export',requestFingerprint:'receipt-export',objectKey:'payout.csv',checksum:'checksum',downloadTokenHash:await sha256Hex('token'),expiresAt:new Date(Date.now()+60000).toISOString()});
  expect(exported).toMatchObject({kind:'exported',batch:{csvAmount:900,csvPayeeCount:1}});
  const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',{id:'fixture-staff',name:'管理者',role:'owner',tenantId:'fixture-tenant',readOnly:false});await next()});app.route('/',affiliatePayouts);
  const response=await app.request('/api/affiliate-payout-batches/receipt-0-batch/download?lineAccountId=fixture-account&token=token',{}, {DB:native.db,IMAGES:{get:async()=>({body:new TextEncoder().encode('bank,amount\r\nfixture,900\r\n')})}} as unknown as Env['Bindings']);
  expect(response.status).toBe(200);expect(await response.text()).toContain('fixture,900');
  expect(await native.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='affiliate.payout.received'").first()).toEqual({n:1});
  const affiliate=await native.db.prepare("SELECT * FROM affiliates WHERE friend_id='receipt-friend'").first<Record<string,unknown>>();expect(affiliate).not.toBeNull();
  await native.db.prepare("DELETE FROM affiliate_statements WHERE affiliate_id=?").bind(affiliate!.id).run();
  await native.db.batch(anonymizeAffiliates(native.db,[affiliate!],'fixture-staff'));
  const retained=await native.db.prepare('SELECT snapshot_json,pdf_object_key,total_amount_minor FROM affiliate_statements WHERE affiliate_id=?').bind(affiliate!.id).first<{snapshot_json:string;pdf_object_key:string;total_amount_minor:number}>();
  expect(JSON.parse(retained!.snapshot_json).affiliateName).toBe(affiliate!.name);expect(retained!.total_amount_minor).toBe(900);expect(retained!.pdf_object_key).toBe('');

 }finally{fixture.raw.close();await runtime?.dispose();vi.unstubAllEnvs()}
},120000);
