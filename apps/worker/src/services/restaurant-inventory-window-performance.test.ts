import { expect,it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { tzDateStr } from './availability.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { localRestaurantD1 } from '../test-utils/restaurant-speed-d1.js';
import { restaurantResponsibleMembersByDates } from './restaurant-close-recipients.js';
import type { Env } from '../worker-env.js';
import { reconcileRestaurantInventory } from './restaurant-inventory-rules.js';
import { reconcileInventoryWindowNotices } from './restaurant-inventory-window-notices.js';

it('100店×未来90日・過去90日の履歴でも予約1件を日別N+1にせず、無変更日は書かない',async()=>{
 const fixture=createTestD1();let runtime:Awaited<ReturnType<typeof localRestaurantD1>>|undefined;
 try{
  // 計測対象のデータを直接用意する。計測には本物のworkerd D1とrows_readを使う。
  fixture.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('perf-account','perf-channel','計測','t','s');INSERT INTO rt_organizations(id,account_id,name) VALUES('perf-org','perf-account','計測')");
  fixture.raw.exec("INSERT INTO rt_media(id,code,name,parser_key) VALUES('perf-media','hotpepper','媒体','fixture')");
  const origin=Date.parse(tzDateStr('Asia/Tokyo',new Date())+'T03:00:00Z')+86400000;
  const hours=JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'12:00',closesAt:'13:00'}]})));
  const triggers=fixture.raw.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger'").all() as Array<{name:string;sql:string}>;
  for(const trigger of triggers)fixture.raw.exec('DROP TRIGGER '+JSON.stringify(trigger.name));
  fixture.raw.transaction(()=>{
   for(let s=0;s<100;s++){
    const id='perf-'+s;
    fixture.raw.prepare("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES(?,?,'計測','t','s')").run(id,id);
    fixture.raw.prepare("INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone) VALUES(?,'perf-org','計測',?,?,'Asia/Tokyo')").run(id,id,id);
    fixture.raw.prepare("INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES(?,'perf-media',1)").run(id);
    fixture.raw.prepare("INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES(?,?,'1','卓','table',4)").run(id+'-table',id);
    fixture.raw.prepare("INSERT INTO rt_inventory_rules(store_id,threshold,notify,stop_line,stop_same_day) VALUES(?,0,1,0,0)").run(id);
    fixture.raw.prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES(?,?,'fixture')").run(id,hours);
    for(let d=-90;d<90;d++){
     const offset=d<0?d-1:d;
     const start=new Date(origin+offset*86400000).toISOString(),end=new Date(origin+offset*86400000+3600000).toISOString(),key=id+'-'+d;
     fixture.raw.prepare("INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,line_capacity) VALUES(?,?,?,4,4)").run(key,id,start);
     fixture.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES(?,?,'manual','見本',1,?,?,'confirmed')").run(key,id,start,end);
     fixture.raw.prepare("INSERT INTO rt_inventory_window_tasks(id,store_id,window_key,starts_at,ends_at,channel,status,reason,remaining_seats) VALUES(?,?,?,?,?,'hotpepper','withdrawn','full',0)").run('window:'+key,id,key,start,end);
    }
   }
  })();
  for(const trigger of triggers)fixture.raw.exec(trigger.sql);
  fixture.raw.exec('DELETE FROM rt_inventory_rule_queue');
  runtime=await localRestaurantD1(fixture,{bulkRows:true});
  let calls=0,reads=0,writes=0;
  const record=(r:D1Result)=>{reads+=r.meta.rows_read??0;writes+=r.meta.rows_written??0;return r;};
  const source=runtime.db;
  const wrap=(statement:D1PreparedStatement):D1PreparedStatement=>new Proxy(statement,{get(target,key){
   if(key==='bind')return(...args:unknown[])=>wrap(target.bind(...args));
   if(key==='first')return async()=>{calls++;return record(await target.all()).results[0]??null;};
   if(key==='all'||key==='run')return async()=>{calls++;return record(await target[key]());};
   const v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v;
  }});
  const db=new Proxy(source,{get(target,key){
   if(key==='prepare')return(sql:string)=>wrap(target.prepare(sql));
   if(key==='batch')return async(statements:D1PreparedStatement[])=>{calls++;return (await target.batch(statements)).map(record);};
   return Reflect.get(target,key,target);
  }}) as D1Database;
  const measures=[];
  for(const mode of ['narrow','config','pipeline']){
   const narrow=mode==='narrow';
   if(mode==='pipeline')await source.batch(Array.from({length:100},(_,s)=>source.prepare("INSERT INTO rt_inventory_rule_queue(store_id,cause,generation) VALUES(?,?,1)").bind('perf-'+s,'rt_reservations:update:perf-'+s+'-5')));
   calls=0;reads=0;writes=0;const begun=performance.now();
   for(let s=0;s<100;s++){if(mode==='pipeline')await reconcileRestaurantInventory({DB:db} as Env['Bindings'],'perf-'+s);else await reconcileInventoryWindowNotices(db,'perf-'+s,'Asia/Tokyo',0,true,['hotpepper'],restaurantResponsibleMembersByDates,null,'perf-'+s+'-5',narrow);expect(calls).toBeLessThanOrEqual((mode==='pipeline'?30:narrow?11:14)*(s+1));}
   const result={mode:mode==='pipeline'?'裏処理全体・予約1件':narrow?'予約1件':'設定変更90日',stores:100,days:90,calls,rowsRead:reads,rowsWritten:writes,elapsedMs:Math.round(performance.now()-begun)};
   measures.push(result);
   writeFileSync(process.env.FULL_HOUSE_PROFILE??'/tmp/full-house-review-performance.json',JSON.stringify(measures,null,2)+'\n');
   expect(writes,result.mode).toBe(mode==='pipeline'?100:0);
   expect(calls,result.mode).toBeLessThanOrEqual(mode==='pipeline'?3000:narrow?1100:1400);
   expect(reads,result.mode).toBeLessThanOrEqual(mode==='pipeline'?100000:narrow?70000:150000);
   // 作りの良し悪しは上の回数と読み取り行数で見る。時間は実行機の速さで2倍ほど揺れるため、止まりかけだけを捕まえる幅にする。
   expect(result.elapsedMs,result.mode).toBeLessThan(mode==='config'?120000:60000);
  }
  writeFileSync(process.env.FULL_HOUSE_PROFILE??'/tmp/full-house-review-performance.json',JSON.stringify(measures,null,2)+'\n');
 }finally{await runtime?.runtime.dispose();fixture.raw.close();}
},240000);
