import {expect,it,vi} from 'vitest';
import {writeFileSync} from 'node:fs';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import {localRestaurantD1} from '../test-utils/restaurant-speed-d1.js';
import {processRestaurantInventoryRuleQueue} from './restaurant-inventory-rules.js';
import type {Env} from '../worker-env.js';
const send=vi.hoisted(()=>vi.fn(async(_env:unknown,_input:{accountId:string;to:string})=>true));
vi.mock('../features/booking/booking-automatic-line.js',()=>({sendAutomaticBookingLine:send}));
it('予約ごと: 50店180日履歴でも店ごとの全履歴走査を繰り返さない',async()=>{
 const fixture=createTestD1();let runtime:Awaited<ReturnType<typeof localRestaurantD1>>|undefined;
 try{
 const triggers=fixture.raw.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger'").all() as Array<{name:string;sql:string}>;
 for(const t of triggers)fixture.raw.exec('DROP TRIGGER '+JSON.stringify(t.name));
 fixture.raw.transaction(()=>{
 fixture.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('perf-parent','perf-parent','試験','fixture','fixture');INSERT INTO rt_organizations(id,account_id,name) VALUES('perf-org','perf-parent','試験')");
 for(let s=0;s<50;s++){
 const id='perf-'+s;
 fixture.raw.prepare("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES(?,?,'試験','fixture','fixture')").run(id,id);
 fixture.raw.prepare("INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone) VALUES(?,'perf-org','試験',?,?,'Asia/Tokyo')").run(id,id,id);
 fixture.raw.prepare("INSERT INTO rt_inventory_rules(store_id,threshold,notify,stop_line,stop_same_day) VALUES(?,0,1,0,0)").run(id);
 fixture.raw.prepare("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,line_uid) VALUES(?,'perf-org',?,'担当','store_manager','active',?)").run('member-'+id,id,'U'+s.toString(16).padStart(32,'0'));
 for(let d=-180;d<1;d++){
 const key=id+'-'+d,at=new Date(Date.now()+d*86400000).toISOString();
 fixture.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES(?,?,'phone','試験',1,?,?,'confirmed')").run('reservation-'+key,id,at,new Date(Date.parse(at)+1800000).toISOString());
 fixture.raw.prepare("INSERT INTO rt_reservation_close_tasks(id,store_id,reservation_id,channel,starts_at,status) VALUES(?,?,?,'hotpepper',?,'close')").run('task-'+key,id,'reservation-'+key,at);
 fixture.raw.prepare("INSERT INTO rt_reservation_close_outbox(id,task_id,generation,membership_id,retry_key,sent_at) VALUES(?,?,1,?,?,?)").run('box-'+key,'task-'+key,'member-'+id,'retry-'+key,d<0?at:null);
 }
 }
 })();
 for(const t of triggers)fixture.raw.exec(t.sql);
 fixture.raw.exec('DELETE FROM rt_inventory_rule_queue');
 runtime=await localRestaurantD1(fixture,{bulkRows:true});let calls=0,reads=0,writes=0;
 const record=(r:D1Result)=>{reads+=r.meta.rows_read??0;writes+=r.meta.rows_written??0;return r};
 const wrap=(s:D1PreparedStatement):D1PreparedStatement=>new Proxy(s,{get(t,k){if(k==='bind')return(...v:unknown[])=>wrap(t.bind(...v));if(k==='first')return async()=>{calls++;return record(await t.all()).results[0]??null};if(k==='all'||k==='run')return async()=>{calls++;return record(await t[k]())};const v=Reflect.get(t,k,t);return typeof v==='function'?v.bind(t):v}});
 const db=new Proxy(runtime.db,{get(t,k){if(k==='prepare')return(sql:string)=>wrap(t.prepare(sql));if(k==='batch')return async(ss:D1PreparedStatement[])=>{calls++;return(await t.batch(ss)).map(record)};return Reflect.get(t,k,t)}}) as D1Database;
 send.mockClear();const begin=performance.now();await processRestaurantInventoryRuleQueue({DB:db} as Env['Bindings']);
 const measurement={stores:50,historyDays:180,pending:50,sent:send.mock.calls.length,calls,reads,writes,elapsedMs:Math.round(performance.now()-begin)};console.log(JSON.stringify(measurement));if(process.env.NOTICE_FAIR_PROFILE)writeFileSync(process.env.NOTICE_FAIR_PROFILE,JSON.stringify(measurement,null,2));
 expect(send).toHaveBeenCalledTimes(50);expect(new Set(send.mock.calls.map(c=>c[1].accountId)).size).toBe(50);
 expect(reads).toBeLessThanOrEqual(70000);expect(calls).toBeLessThanOrEqual(260);expect(measurement.elapsedMs).toBeLessThan(30000);
 }finally{await runtime?.runtime.dispose();fixture.raw.close()}
},120000);
