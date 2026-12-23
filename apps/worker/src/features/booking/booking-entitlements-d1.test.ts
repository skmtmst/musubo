import {Hono} from 'hono';
import type {Env} from '../../worker-env.js';
import {restaurantBackground} from '../../services/restaurant-background.js';
import {eventEntitlementUse,returnEventEntitlement} from '../../services/event-entitlements.js';
import {absence} from './booking-makeup.js';
import {cancelByTrigger} from '../../services/reminder-trigger.js';
import {readFileSync} from 'node:fs';
import {Miniflare} from 'miniflare';
import {afterAll,beforeAll,it,expect,vi} from 'vitest';
vi.mock('../../services/reminder-trigger.js',()=>({cancelByTrigger:vi.fn(async()=>({}))}));
import {grantEntitlement,operateEntitlement,entitlementUseStatement} from './booking-entitlements.js';
let mf:Miniflare,db:D1Database;
beforeAll(async()=>{
 mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB']});
 db=await mf.getD1Database('DB') as unknown as D1Database;
 const sql=readFileSync(new URL('../../../../../packages/db/bootstrap.sql',import.meta.url),'utf8');
 const statements=sql.split('\n').filter(line=>!line.trimStart().startsWith('--')).reduce<string[]>((result,line)=>{
  result[result.length-1]+=`\n${line}`;if(line.trimEnd().endsWith(';'))result.push('');return result;
 },['']).map(s=>s.trim()).filter(Boolean);
 for(let i=0;i<statements.length;i+=50)await db.batch(statements.slice(i,i+50).map(s=>db.prepare(s)));
 await db.batch([
  db.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('a','店','a','test','test')"),
  db.prepare("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('f','Uf','a')"),
  db.prepare("INSERT INTO staff(id,line_account_id,name,display_name) VALUES('s','a','担当','担当')"),
  db.prepare("INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price,concurrent_capacity) VALUES('m','a','授業',30,1000,100)"),
 ]);
},120000);
afterAll(async()=>{await mf?.dispose()});
it('実D1のbatchとトリガーでも監査付き付与/同時調整/最後の1回の競合を原子的に処理する',async()=>{
 const e=await grantEntitlement(db,'a','operator','manual:grant',{friendId:'f',kind:'ticket',name:'券',remaining:2,validFrom:'2026-01-01T00:00:00Z',expiresAt:'2031-01-01T00:00:00Z',reason:'現金'});
 const results=await Promise.allSettled(['one','two'].map(key=>operateEntitlement(db,'a',e.data.id,'operator',`manual:${key}`,{action:'adjust',remaining:1,expectedVersion:1,reason:'引継ぎ'})));
 expect(results.map(r=>r.status).sort()).toEqual(['fulfilled','rejected']);
 for(const id of ['b1','b2']){
  await db.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES(?,'a','f','s','m','2030-01-10T01:00:00Z','2030-01-10T01:30:00Z','2030-01-10T01:30:00Z','requested',1000,'2026-10-15T00:00:00Z')`).bind(id).run();
  await entitlementUseStatement(db,id,e.data.id,'2030-01-10T01:00:00Z','Asia/Tokyo').run();
 }
 const confirmed=await Promise.allSettled(['b1','b2'].map(id=>db.prepare("UPDATE bookings SET status='confirmed' WHERE id=?").bind(id).run()));
 expect(confirmed.map(r=>r.status).sort()).toEqual(['fulfilled','rejected']);
 expect(await db.prepare('SELECT remaining FROM booking_entitlements').first()).toEqual({remaining:0});
 expect(await db.prepare("SELECT COUNT(*) n FROM booking_entitlement_events WHERE action='consume'").first()).toEqual({n:1});
 expect(await db.prepare("SELECT COUNT(*) n FROM bookings WHERE status='requested'").first()).toEqual({n:1});
},30000);

it('実D1でも通常予約とクラスが同じ券の残り1回を共有し、片方だけ確定する',async()=>{
 await db.batch([
  db.prepare(`INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,event_target_scope_json,status,created_by,created_at,idempotency_key,request_json) VALUES('native-plan','a','ticket','券',0,1,3650,'[]','on_sale','operator','2026-01-01','native-plan','{}')`),
  db.prepare("INSERT INTO events(id,line_account_id,name,is_published,lifecycle_status) VALUES('native-event','a','クラス',1,'published')"),
  db.prepare("INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,is_active) VALUES('native-slot','native-event','2030-01-11T01:00:00Z','2030-01-11T02:00:00Z',2,1)"),
 ]);
 const e=await grantEntitlement(db,'a','operator','manual:native-class',{planId:'native-plan',friendId:'f',validFrom:'2026-01-01T00:00:00Z',reason:'現金'});
 await db.batch([
  db.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at) VALUES('native-regular','a','f','s','m','2030-01-11T04:00:00Z','2030-01-11T04:30:00Z','2030-01-11T04:30:00Z','requested',0,'2026-10-15T00:00:00Z')`),
  entitlementUseStatement(db,'native-regular',e.data.id,'2030-01-11T04:00:00Z','Asia/Tokyo'),
  db.prepare("INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,identity_key) VALUES('native-class','a','native-event','native-slot','f','requested','2026-10-15','native-class')"),
  await eventEntitlementUse(db,'a','native-class',e.data.id,'2030-01-11T01:00:00Z'),
 ]);
 const results=await Promise.allSettled([
  db.prepare("UPDATE bookings SET status='confirmed' WHERE id='native-regular'").run(),
  db.prepare("UPDATE event_bookings SET status='confirmed' WHERE id='native-class'").run(),
 ]);
 expect(results.map(r=>r.status).sort()).toEqual(['fulfilled','rejected']);
 expect(await db.prepare('SELECT remaining FROM booking_entitlements WHERE id=?').bind(e.data.id).first()).toEqual({remaining:0});
 expect(await db.prepare("SELECT COUNT(*) n FROM booking_entitlement_events WHERE entitlement_id=? AND action='consume'").bind(e.data.id).first()).toEqual({n:1});
},30000);

it('削除開始後は通常予約・クラスの確定を実D1の同じ取引で拒否し、状態も残数も履歴も戻す',async()=>{
 await db.batch([
  db.prepare(`INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,event_target_scope_json,status,created_by,created_at,idempotency_key,request_json) VALUES('delete-plan','a','ticket','券',0,1,3650,'[]','on_sale','operator','2026-01-01','delete-plan','{}')`),
  db.prepare("INSERT INTO events(id,line_account_id,name,is_published,lifecycle_status) VALUES('delete-event','a','クラス',1,'published')"),
  db.prepare("INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,is_active) VALUES('delete-slot','delete-event','2030-01-11T01:00:00Z','2030-01-11T02:00:00Z',2,1)"),
 ]);
 const e=await grantEntitlement(db,'a','operator','manual:deletion',{planId:'delete-plan',friendId:'f',validFrom:'2026-01-01T00:00:00Z',reason:'現金'});
 await db.batch([
  db.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at) VALUES('delete-regular','a','f','s','m','2030-01-11T04:00:00Z','2030-01-11T04:30:00Z','2030-01-11T04:30:00Z','requested',0,'2026-10-15')`),
  entitlementUseStatement(db,'delete-regular',e.data.id,'2030-01-11T04:00:00Z','Asia/Tokyo'),
  db.prepare("INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,identity_key) VALUES('delete-class','a','delete-event','delete-slot','f','requested','2026-10-15','delete-class')"),
  await eventEntitlementUse(db,'a','delete-class',e.data.id,'2030-01-11T01:00:00Z'),
  db.prepare(`INSERT INTO operation_audit(id,target_kind,target_id,action,friend_id,detail_json) VALUES('customer-delete:friend_data:f','customer_deletion','f','deleting','f','{"accountId":"a","leaseUntil":0}')`),
 ]);
 for(const table of ['bookings','event_bookings']){
  const id=table==='bookings'?'delete-regular':'delete-class';
  await expect(db.batch([
   db.prepare("UPDATE booking_entitlements SET name='巻き戻る変更' WHERE id=?").bind(e.data.id),
   db.prepare(`UPDATE ${table} SET status='confirmed' WHERE id=?`).bind(id),
  ])).rejects.toThrow('entitlement_unavailable');
  expect(await db.prepare(`SELECT status FROM ${table} WHERE id=?`).bind(id).first()).toEqual({status:'requested'});
 }
 expect(await db.prepare('SELECT name,remaining FROM booking_entitlements WHERE id=?').bind(e.data.id).first()).toEqual({name:'券',remaining:1});
 expect(await db.prepare("SELECT COUNT(*) n FROM booking_entitlement_events WHERE entitlement_id=? AND action='consume'").bind(e.data.id).first()).toEqual({n:0});
 await db.prepare("DELETE FROM operation_audit WHERE id='customer-delete:friend_data:f'").run();
},30000);

it('実D1の同時確定・取消と再送でも一度だけ消化・返却し残数を増やさない',async()=>{
 const e=await grantEntitlement(db,'a','operator','manual:cancel-race',{friendId:'f',kind:'ticket',name:'券',remaining:1,validFrom:'2026-01-01T00:00:00Z',expiresAt:'2031-01-01T00:00:00Z',reason:'現金'});
 await db.batch([
  db.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at) VALUES('cancel-race','a','f','s','m','2030-01-11T04:00:00Z','2030-01-11T04:30:00Z','2030-01-11T04:30:00Z','requested',0,'2026-10-15')`),
  entitlementUseStatement(db,'cancel-race',e.data.id,'2030-01-11T04:00:00Z','Asia/Tokyo'),
 ]);
 const confirm=()=>db.prepare("UPDATE bookings SET status='confirmed' WHERE id='cancel-race' AND status='requested'").run();
 const cancel=()=>db.prepare("UPDATE bookings SET status='cancelled',cancelled_at='2030-01-01T00:00:00Z' WHERE id='cancel-race' AND status='confirmed'").run();
 await Promise.all([confirm(),confirm(),cancel(),cancel()]);
 await Promise.all([cancel(),cancel()]);
 expect(await db.prepare('SELECT remaining FROM booking_entitlements WHERE id=?').bind(e.data.id).first()).toEqual({remaining:1});
 expect(await db.prepare("SELECT action,COUNT(*) n FROM booking_entitlement_events WHERE entitlement_id=? GROUP BY action ORDER BY action").bind(e.data.id).all()).toMatchObject({results:[{action:'adjust',n:1},{action:'consume',n:1},{action:'grant',n:1}]});
},30000);


it('実D1で取消・返却と欠席振替が競合しても券返却と振替を両取りしない',async()=>{
 await db.batch([
  db.prepare(`INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,event_target_scope_json,status,created_by,created_at,idempotency_key,request_json) VALUES('return-plan','a','ticket','券',0,1,3650,'[]','on_sale','operator','2026-01-01','return-plan','{}')`),
  db.prepare(`INSERT INTO events(id,line_account_id,name,is_published,lifecycle_status,makeup_rule_json) VALUES('return-event','a','クラス',1,'published','{"enabled":true,"cutoffHours":24,"validDays":30,"monthlyCap":5,"target":"same_kind","targetIds":[]}')`),
  db.prepare("INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,is_active) VALUES('return-slot','return-event','2030-01-11T01:00:00Z','2030-01-11T02:00:00Z',2,1)"),
 ]);
 const e=await grantEntitlement(db,'a','operator','manual:return-race',{planId:'return-plan',friendId:'f',validFrom:'2026-01-01T00:00:00Z',reason:'現金'});
 await db.batch([
  db.prepare("INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,identity_key) VALUES('return-class','a','return-event','return-slot','f','confirmed','2026-10-15','return-class')"),
  await eventEntitlementUse(db,'a','return-class',e.data.id,'2030-01-11T01:00:00Z'),
 ]);
 await Promise.allSettled([
  absence(db,'a','f','return-class','customer'),
  (async()=>{
   await db.prepare("UPDATE event_bookings SET status='cancelled',cancelled_at='2026-12-21T00:00:00Z' WHERE id='return-class' AND status='confirmed'").run();
   await returnEventEntitlement(db,'a','return-class');
  })(),
 ]);
 await Promise.all([returnEventEntitlement(db,'a','return-class'),returnEventEntitlement(db,'a','return-class')]);
 const row=await db.prepare(`SELECT e.remaining,(u.returned_at IS NOT NULL) returned,
   (SELECT COUNT(*) FROM booking_makeup_credits WHERE source_event_booking_id='return-class') credits
   FROM booking_entitlements e JOIN event_booking_entitlement_uses u ON u.entitlement_id=e.id WHERE e.id=?`).bind(e.data.id).first<{remaining:number;returned:number;credits:number}>();
 expect(row).not.toBeNull();
 expect(row!.returned+row!.credits).toBe(1);
 expect(row!.remaining).toBe(row!.returned);
 expect(await db.prepare("SELECT COUNT(*) n FROM booking_entitlement_events WHERE entitlement_id=? AND action='consume'").bind(e.data.id).first()).toEqual({n:1});
},30000);

it('実D1で承認待ちは振替なし、確定済みの同時欠席は1枚、返却との競合は両取りしない',async()=>{
 await db.batch([
  db.prepare(`INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,event_target_scope_json,status,created_by,created_at,idempotency_key,request_json) VALUES('makeup-plan','a','ticket','券',0,1,3650,'[]','on_sale','operator','2026-01-01','makeup-plan','{}')`),
  db.prepare(`INSERT INTO events(id,line_account_id,name,is_published,lifecycle_status,makeup_rule_json) VALUES('makeup-event','a','クラス',1,'published','{"enabled":true,"cutoffHours":3,"validDays":30,"monthlyCap":10,"target":"same_kind","targetIds":[]}')`),
  db.prepare("INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,is_active) VALUES('makeup-slot','makeup-event','2030-01-11T01:00:00Z','2030-01-11T02:00:00Z',10,1)"),
 ]);
 for(const scenario of ['requested','confirmed','return-race','approval-race']){
  const status=scenario==='requested'||scenario==='approval-race'?'requested':'confirmed';
  const id=`makeup-${scenario}`;
  const e=await grantEntitlement(db,'a','operator',id,{planId:'makeup-plan',friendId:'f',validFrom:'2026-01-01T00:00:00Z',reason:'現金'});
  await db.prepare(`INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,identity_key) VALUES(?,'a','makeup-event','makeup-slot','f',?,'2026-10-15',?)`).bind(id,status,id).run();
  await (await eventEntitlementUse(db,'a',id,e.data.id,'2030-01-11T01:00:00Z')).run();
  if(scenario==='approval-race'){
   vi.mocked(cancelByTrigger).mockImplementationOnce(async()=>{await db.prepare("UPDATE event_bookings SET status='confirmed' WHERE id=?").bind(id).run();return {} as never;});
   await expect(absence(db,'a','f',id,'customer')).rejects.toMatchObject({status:409,code:'absence_not_available'});
   expect(await db.prepare('SELECT COUNT(*) n FROM booking_makeup_credits WHERE source_event_booking_id=?').bind(id).first()).toEqual({n:0});
   continue;
  }
  if(scenario==='return-race'){
   const race=await Promise.allSettled([
    absence(db,'a','f',id,'customer'),
    db.prepare("UPDATE event_booking_entitlement_uses SET returned_at='2029-01-01' WHERE event_booking_id=?").bind(id).run(),
   ]);
   expect(race[0]!.status).toBe('fulfilled');
   const creditCount=await db.prepare('SELECT COUNT(*) n FROM booking_makeup_credits WHERE source_event_booking_id=?').bind(id).first<{n:number}>();
   const pass=await db.prepare('SELECT remaining FROM booking_entitlements WHERE id=?').bind(e.data.id).first<{remaining:number}>();
   expect(creditCount!.n+pass!.remaining).toBe(1);
   if(creditCount!.n===0)expect(race[0]).toMatchObject({status:'fulfilled',value:{makeupCredit:null,reasonIfNone:'entitlement_returned'}});
   continue;
  }
  const results=await Promise.all([absence(db,'a','f',id,'customer'),absence(db,'a','f',id,'customer')]);
  if(status==='requested'){
   expect(results[0]).toMatchObject({makeupCredit:null,reasonIfNone:'booking_not_confirmed'});
  }else{
   expect(results[0]!.makeupCredit).toMatchObject({id:(results[1]!.makeupCredit as {id:string}).id});
   await expect(db.prepare("UPDATE event_booking_entitlement_uses SET returned_at='2029-01-01' WHERE event_booking_id=?").bind(id).run()).rejects.toThrow('makeup_entitlement_conflict');
  }
  expect(await db.prepare('SELECT COUNT(*) n FROM booking_makeup_credits WHERE source_event_booking_id=?').bind(id).first()).toEqual({n:status==='confirmed'?1:0});
  expect(await db.prepare('SELECT remaining FROM booking_entitlements WHERE id=?').bind(e.data.id).first()).toEqual({remaining:status==='confirmed'?0:1});
 }
},30000);

it.each(['deleting','retryable'])('応答後の処理でも削除%sの券消化を実D1で拒否する',async(action)=>{
 const id=`background-${action}`;
 const e=await grantEntitlement(db,'a','operator',id,{friendId:'f',kind:'ticket',name:'券',remaining:1,validFrom:'2026-01-01T00:00:00Z',expiresAt:'2031-01-01T00:00:00Z',reason:'現金'});
 await db.batch([
  db.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at) VALUES(?,'a','f','s','m','2030-01-13T01:00:00Z','2030-01-13T01:30:00Z','2030-01-13T01:30:00Z','requested',0,'2026')`).bind(id),
  entitlementUseStatement(db,id,e.data.id,'2030-01-13T01:00:00Z','Asia/Tokyo'),
  db.prepare("INSERT INTO operation_audit(id,target_kind,target_id,action,friend_id) VALUES('customer-delete:friend_data:f','customer_deletion','f',?,'f')").bind(action),
 ]);
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve});
 const tasks:Promise<unknown>[]=[];let failure:unknown;
 const route=new Hono<Env>();
 route.post('/',async c=>{await restaurantBackground(c,async()=>{await gate;try{await db.batch([db.prepare("UPDATE bookings SET status='confirmed' WHERE id=?").bind(id)]);}catch(error){failure=error;throw error;}});return c.json({accepted:true},202);});
 try{
  const response=await route.request('/',{method:'POST'},{DB:db} as Env['Bindings'],{waitUntil:(task:Promise<unknown>)=>{tasks.push(task);},passThroughOnException(){},props:{}} as ExecutionContext);
  expect(response.status).toBe(202);expect(tasks).toHaveLength(1);expect(failure).toBeUndefined();
  release();await Promise.all(tasks);
  expect(String(failure)).toContain('entitlement_unavailable');
  expect(await db.prepare('SELECT remaining FROM booking_entitlements WHERE id=?').bind(e.data.id).first()).toEqual({remaining:1});
  expect(await db.prepare('SELECT status FROM bookings WHERE id=?').bind(id).first()).toEqual({status:'requested'});
  expect(await db.prepare("SELECT COUNT(*) n FROM booking_entitlement_events WHERE entitlement_id=? AND action='consume'").bind(e.data.id).first()).toEqual({n:0});
 }finally{release();await Promise.all(tasks);await db.prepare("DELETE FROM operation_audit WHERE id='customer-delete:friend_data:f'").run();}
},30000);
