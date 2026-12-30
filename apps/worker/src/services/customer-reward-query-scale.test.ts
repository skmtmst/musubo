import { deleteCustomerData } from './customer-data-deletion.js';
import { afterEach, expect, it, vi } from 'vitest';
import { trackConversion, getConversionApprovalQueue, reverseSourceConversions } from '@line-crm/db';
import { rewardDeletionFixture as setup } from '../test-utils/customer-reward-deletion-fixture.js';
const log = (_name:string, value:unknown) => process.stdout.write(JSON.stringify(value)+'\n');
import { ins } from '../test-utils/customer-reward-deletion-fixture.js';
vi.mock('./affiliate-notifier.js',()=>({notifyAffiliateApproval:vi.fn(async()=>{})}));
let mf:any;afterEach(async()=>{await mf?.dispose();mf=null;});
// 追加された問い合わせだけを「該当なし」で即答させると、直す前と同じ流れになる
const wrap=(db:any,skip:boolean)=>{const m={q:0,rows:0};const st=(s:any,hit:boolean):any=>new Proxy(s,{get(x:any,k){if(k==='bind')return (...v:any[])=>st(x.bind(...v),hit);if(k==='first')return async(c?:string)=>{if(hit&&skip)return null;m.q++;const r:any=await x.all();m.rows+=r.meta.rows_read??0;const f=r.results[0]??null;return c&&f?f[c]:f;};if(k==='all'||k==='run')return async()=>{m.q++;const r:any=await x[k]();m.rows+=r.meta.rows_read??0;return r;};const g=x[k];return typeof g==='function'?g.bind(x):g;}});
 return {m,db:new Proxy(db,{get(t:any,k){if(k==='prepare')return (s:string)=>st(t.prepare(s),/SELECT 1 FROM conversion_events.*deleted-customer/s.test(s));const g=t[k];return typeof g==='function'?g.bind(t):g;}}) as D1Database};};
it('成果が多い地点でも一覧を定数回の索引検索で読む',async()=>{const f=await setup();mf=f.mf;const {db}=f;const out:any={};
 await db.prepare("INSERT INTO conversion_points(id,name,event_type,value,line_account_id,tenant_id,reversal_policy) VALUES('cpEc','注文','ec_order_confirmed',1000,'acc1','t1','source_cancelled')").run();
 await db.prepare("INSERT INTO friends(id,line_user_id,display_name,line_account_id) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<3000) SELECT 'p'||i,'U-p'||i,'p','acc1' FROM n").run();
 await ins(db,'friends',{id:'fresh',line_user_id:'U-fresh',line_account_id:'acc1'});let have=0;
 for(const size of [5000,50000]){
  await db.prepare("INSERT INTO conversion_events(id,conversion_point_id,friend_id,tenant_id,idempotency_key,metadata,created_at,affiliate_id,approval_status) WITH RECURSIVE n(i) AS (SELECT CAST(?1 AS INTEGER) UNION ALL SELECT i+1 FROM n WHERE i<CAST(?2 AS INTEGER)) SELECT 'v'||i,'cpEc','p'||(1+i%3000),'t1','vk'||i,json_object('orderNumber','no-'||i),'2026-11-05T10:00:00.000+09:00',CASE WHEN i<=200 THEN 'afA' END,CASE WHEN i<=200 THEN 'pending' END FROM n").bind(have+1,size).run();have=size;
  for(const skip of [false]){const o:any={};
   for(const [name,fn] of Object.entries({order:(d:D1Database)=>trackConversion(d,{conversionPointId:'cpEc',friendId:'fresh',idempotencyKey:`n${size}${skip}`,metadata:'{"orderNumber":"x"}'}),cancel:(d:D1Database)=>reverseSourceConversions(d,{lineAccountId:'acc1',sourceType:'ec_order_confirmed',orderNumber:'none',friendId:'fresh'}),queue:(d:D1Database)=>getConversionApprovalQueue(d,{scope:{allowedAccountIds:['acc1'],includeUnassigned:false},status:'pending',identityKeySql:'friends.id'} as any)})){const w=wrap(db,skip);const t=Date.now();let err;try{await fn(w.db);}catch(e){err=String(e);}o[name]={...w.m,ms:Date.now()-t,err};}
   out[`${size}件 ${skip?'追加の問い合わせなし':'今回'}`]=o;}}
 expect(out['50000件 今回'].queue.q).toBeLessThanOrEqual(3);
 const plans=await db.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM conversion_events WHERE friend_id=? AND +conversion_point_id=? LIMIT 1").bind('deleted-customer:acc1','cpEc').all();
 expect(JSON.stringify(plans.results)).toContain('idx_conversion_events_friend');
 expect(out['50000件 今回'].queue.rows).toBeLessThan(200000);
 await deleteCustomerData({DB:db},{kind:'friend_data',id:'buyer',friendId:'buyer',accountId:'acc1',lineUserId:'ERASE-ME-line'},'staff');
 const retained=wrap(db,false);
 await getConversionApprovalQueue(retained.db,{scope:{allowedAccountIds:['acc1'],includeUnassigned:false},status:'pending',identityKeySql:'friends.id'} as any);
 expect(retained.m.q).toBeLessThanOrEqual(3);expect(retained.m.rows).toBeLessThan(200000);
 out.retainedQueue=retained.m;
 log('scale',out);process.stdout.write(JSON.stringify(plans.results)+'\n');
},120000);
