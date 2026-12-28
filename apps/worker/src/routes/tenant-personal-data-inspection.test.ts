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

it.each([undefined,owner,{...master,readOnly:true}])('運営以外と閲覧専用は契約終了一覧を拒む',async staff=>{
  expect((await app(staff).request('/api/ops/tenant-retention-preview',{},env())).status).toBe(403);
});
it('契約終了一覧はページ化した件数と会社だけを返し閲覧を記録する',async()=>{
  s.raw.exec(`UPDATE tenants SET retention_anchor_at='2027-01-01T00:00:00+09:00',contact_name='private-contact',contact_email='private-email' WHERE id='t';
    INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,ended_at,created_at,updated_at)
    VALUES('t','{}','month','ended','2026-12-01','2026-01-01','2026-01-01');
    INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('preview-line','t','preview','LINE','token','secret');
    INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES('preview-friend','private-user','private-customer','preview-line');
    INSERT INTO tenants(id,name) VALUES('z','other-company');
    INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
    VALUES('z','{}','month','ended','2026-01-01','2026-01-01')`);
  const response=await app(master).request('/api/ops/tenant-retention-preview',{},env());
  expect(response.status).toBe(200);
  const text=await response.text();expect(text).not.toContain('private-');expect(text).not.toContain('archive-only-marker');
  const body=JSON.parse(text);
  expect(body.data.companies[0]).toMatchObject({companyName:'tenant',lastFullDay:'2027-03-31',earlyPurgeRequested:false});
  expect(body.data.companies[0].rows).toHaveLength(20);
  expect(body.data.next).toEqual({after:'',currentTenantId:'t',tableOffset:20});
  s.raw.exec("UPDATE musubo_tenant_billing SET resumption_requested_at='2026-12-28T00:00:00+09:00',resumption_consented_at='2026-12-28T00:00:00+09:00',resumption_offer_json='{}',resumption_line_account_id='preview-line',resumption_friend_count=0,resumption_friend_measured_on='2026-12-28T00:00:00+09:00' WHERE tenant_id='t'");
  const pending=await app(master).request('/api/ops/tenant-retention-preview',{},env());
  expect((await pending.json() as {data:{companies:unknown[]}}).data.companies[0]).toMatchObject({resumptionInProgress:true,resumptionStartedAt:'2026-12-28T00:00:00+09:00'});
  const page=await app(master).request('/api/ops/tenant-retention-preview?after=t',{},env());
  expect((await page.json() as {data:{companies:Array<{companyName:string}>}}).data.companies[0].companyName).toBe('other-company');
  expect(s.raw.prepare("SELECT staff_name,tenant_name,action FROM platform_audit_logs").all())
    .toEqual(Array(3).fill({staff_name:'',tenant_name:'',action:'tenant.personal-data.preview'}));
});
it.each(['tableOffset=-1','tableOffset=1.5','tableOffset=10001','tableOffset=20'])('契約終了一覧の不正なページを拒む: %s',async query=>{
  expect((await app(master).request('/api/ops/tenant-retention-preview?'+query,{},env())).status).toBe(400);
});

it('個人列の無い削除対象表も件数に含める',async()=>{
  s.raw.exec(`INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at) VALUES('t','{}','month','ended','2026-01-01','2026-01-01');
    INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('count-line','t','count','LINE','token','secret');
    INSERT INTO musubo_line_usage(line_account_id,tenant_id,status,updated_at) VALUES('count-line','t','ended','2026-01-01')`);
  let offset=0;let currentTenantId='';let found=false;
  for(let page=0;page<100;page++){
    const response=await app(master).request('/api/ops/tenant-retention-preview?tableOffset='+offset+'&currentTenantId='+currentTenantId,{},env());
    expect(response.status).toBe(200);
    const body=await response.json() as {data:{companies:Array<{rows:Array<{table:string;deleteNow:number}>}>;next:{after:string;currentTenantId:string;tableOffset:number}|null}};
    const row=body.data.companies[0].rows.find(row=>row.table==='musubo_line_usage');
    if(row){expect(row.deleteNow).toBe(1);found=true;break;}
    if(!body.data.next || body.data.next.after)break;
    offset=body.data.next.tableOffset;currentTenantId=body.data.next.currentTenantId;
  }
  expect(found).toBe(true);
},30000);

it.each(['active','new_ended'])('ページ途中の契約変更でも会社の先頭の表を飛ばさない: %s',async change=>{
  s.raw.exec(`INSERT INTO tenants(id,name) VALUES('z','next-company');
    INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
    VALUES('t','{}','month','ended','2026-01-01','2026-01-01'),('z','{}','month','ended','2026-01-01','2026-01-01')`);
  const first=await app(master).request('/api/ops/tenant-retention-preview',{},env());
  const body=await first.json() as {data:{companies:Array<{tenantId:string;rows:Array<{table:string}>}>;next:{after:string;currentTenantId:string;tableOffset:number}}};
  if(change==='active')s.raw.exec("UPDATE musubo_tenant_billing SET status='active' WHERE tenant_id='t'");
  else s.raw.exec(`INSERT INTO tenants(id,name) VALUES('a','newly-ended');
    INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
    VALUES('a','{}','month','ended','2026-01-01','2026-01-01')`);
  const query=new URLSearchParams({after:body.data.next.after,currentTenantId:body.data.next.currentTenantId,tableOffset:String(body.data.next.tableOffset)});
  const next=await app(master).request('/api/ops/tenant-retention-preview?'+query,{},env());
  const data=await next.json() as {data:{companies:Array<{tenantId:string;rows:Array<{table:string}>}>;next:{tableOffset:number}}};
  expect(data.data.companies[0].tenantId).toBe(change==='active'?'z':'t');
  if(change==='active'){
    expect(data.data.companies[0].rows.map(row=>row.table)).toEqual(body.data.companies[0].rows.map(row=>row.table));
    expect(data.data.next.tableOffset).toBe(20);
  }else expect(data.data.next.tableOffset).toBe(40);
});
