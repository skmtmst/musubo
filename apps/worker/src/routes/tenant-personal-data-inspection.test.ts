import {afterEach,beforeEach,expect,it} from 'vitest';
import {Hono} from 'hono';
import {ops} from './ops.js';
import {hqBilling} from './hq-billing.js';
import type {Env} from '../worker-env.js';
import type {AuthenticatedStaff} from '../middleware/auth/principal/auth.js';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import {prepareBillingInvoiceArchive} from '@line-crm/db';
let s:ReturnType<typeof createTestD1>;
const master:AuthenticatedStaff={id:'master',name:'master',role:'owner',readOnly:false,tenantId:null};
const owner:AuthenticatedStaff={id:'owner',name:'owner',role:'owner',readOnly:false,tenantId:'t'};
function app(staff?:AuthenticatedStaff){const a=new Hono<Env>();a.use('*',async(c,next)=>{if(staff)c.set('staff',staff);await next();});a.route('/',ops);a.route('/',hqBilling);return a;}
function env(){return {DB:s.db} as Env['Bindings'];}
beforeEach(async()=>{
 s=createTestD1();s.raw.exec(`INSERT INTO tenants(id,name) VALUES('t','tenant');
 INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('master','master','owner','m-key',NULL),('owner','owner','owner','o-key','t');
 INSERT INTO platform_admins(staff_id,is_active) VALUES('master',1);`);
 await prepareBillingInvoiceArchive(s.db,{invoiceId:'in',tenantId:'t',companyName:'archive-only-marker',contactName:'archive-only-marker',address:'archive-only-marker',invoicedAt:'2026-01-01',currency:'jpy',amountDue:100,amountPaid:100,lineItemsJson:'[{"name":"archive-only-marker"}]'}).run();
});
afterEach(()=>s.raw.close());
it.each([undefined,owner])('運営以外は件数点検も全文字列点検も断る',async staff=>{
 const a=app(staff);expect((await a.request('/api/ops/tenants/t/personal-data-preview',{},env())).status).toBe(403);
 expect((await a.request('/api/ops/personal-data-inspection',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({markers:['marker']})},env())).status).toBe(403);
});
it('運営の件数点検は値を返さず控えを維持して閲覧を記録する',async()=>{
 const before=s.raw.prepare('SELECT * FROM billing_invoice_archives').all();
 const response=await app(master).request('/api/ops/tenants/t/personal-data-preview',{},env());
 expect(response.status).toBe(200);const text=await response.text();expect(text).not.toContain('archive-only-marker');expect(JSON.parse(text)).toMatchObject({data:{tenantId:'t',enabled:false,archives:1}});
 expect(s.raw.prepare('SELECT * FROM billing_invoice_archives').all()).toEqual(before);
});
it('通常の一覧・会社詳細・請求情報の実応答へ控えの宛名や内訳を出さない',async()=>{
 for(const path of ['/api/ops/tenants','/api/ops/tenants/t','/api/hq/billing/summary']){
   const response=await app(path.startsWith('/api/ops')?master:owner).request(path,{},env());
   expect(response.status,path).toBe(200);expect(await response.text(),path).not.toContain('archive-only-marker');
 }
});

it('閲覧専用の運営は件数点検を使えず、文字列点検のHTTP入口は存在しない',async()=>{
 expect((await app({...master,readOnly:true}).request('/api/ops/tenants/t/personal-data-preview',{},env())).status).toBe(403);
 expect((await app(master).request('/api/ops/personal-data-inspection',{method:'POST'},env())).status).toBe(404);
 const response=await app(master).request('/api/ops/tenants/t/personal-data-preview',{},env());
 expect(response.status).toBe(200);
 expect(s.raw.prepare("SELECT staff_id,staff_name,tenant_name,action,ip FROM platform_audit_logs").all()).toEqual([{staff_id:'master',staff_name:'',tenant_name:'',action:'tenant.personal-data.preview',ip:null}]);
});
