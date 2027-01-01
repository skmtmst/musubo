import {seedRestaurantStaffMailFixture} from '../test-utils/restaurant-staff-mail-fixture.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { listRestaurantCloseTasks, saveRestaurantInventoryRules } from '@line-crm/db';
import { saveInventoryAllocation } from './restaurant-inventory-allocation.js';
import { readScopedInventoryDay } from '../routes/restaurant-test-inventory-allocation.js';
import { reconcileRestaurantInventory } from './restaurant-inventory-rules.js';
import type { Env } from '../worker-env.js';
const staffMail=vi.hoisted(()=>vi.fn(async(_env:unknown,_input:{accountId:string;to:string;retryKey:string;[key:string]:unknown})=>false));
let t:SqliteD1;
const date='2030-05-10',start=date+'T03:00:00.000Z',end=date+'T04:00:00.000Z';
beforeEach(async()=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2030-05-01T00:00:00Z'));
 t=createTestD1({now:()=>new Date()});seedRestaurantStaffMailFixture(t);t.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','a','試験','t','s');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('o','a','試験');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone) VALUES('s','o','試験','S','a','Asia/Tokyo');
 INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('t1','s','1','卓1','table',2),('t2','s','2','卓2','table',2);
 INSERT INTO rt_media(id,code,name,parser_key) VALUES('media','hotpepper','試験媒体','test');
 INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('s','media',1);`);
 t.raw.prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('s',?,'fixture')").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'12:00',closesAt:'14:00'}]}))));
 await saveInventoryAllocation(t.db,'s','fixture',0,{scope:'standard',allocation:{otaCapacity:0,lineCapacity:4,walkInCapacity:0}});
 await saveRestaurantInventoryRules(t.db,{storeId:'s',threshold:0,stopLine:false,stopSameDay:false,notify:true,expectedVersion:0});
});
afterEach(()=>{t.raw.close();vi.useRealTimers();});
function reserve(id:string,source:string,table:string){t.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES(?,'s',?,'試験',2,?,?,?,'confirmed')").run(id,source,start,end,table);}
it.each([['manual','manual'],['phone','line']])('営業時間からの枠が満席なら、%s と %s の同居でも他サイトを閉じる作業を作る',async(a,b)=>{
 reserve('r1',a,'t1');reserve('r2',b,'t2');
 const before=await readScopedInventoryDay(t.db,'s',date);
 expect(before.data.find(row=>row.starts_at===start)).toMatchObject({freeSeats:0});
 expect(t.raw.prepare('SELECT count(*) n FROM rt_inventory_slots').get()).toEqual({n:0});
 await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');
 expect((await listRestaurantCloseTasks(t.db,'s')).filter(task=>task.status==='close'&&task.reason==='full')).toHaveLength(2);
});

it('境界の確認：正規の営業時間から5分の枠が出るが、今の実枠にはその長さを保存できない',async()=>{
 const {validateRestaurantOpeningHours}=await import('./restaurant-inventory.js');
 const hours=Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'12:00',closesAt:'14:05'}]}));
 expect(validateRestaurantOpeningHours(hours)).not.toBeNull();
 t.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=?,version=version+1 WHERE store_id='s'").run(JSON.stringify(hours));
 const day=await readScopedInventoryDay(t.db,'s',date);
 const last=day.data.at(-1)!;expect(last.slot_minutes).toBe(5);
 expect(()=>t.raw.prepare("INSERT INTO rt_inventory_slots(id,store_id,starts_at,slot_minutes,total_capacity,line_capacity) VALUES('probe','s',?,?,4,4)").run(last.starts_at,last.slot_minutes)).toThrow('slot_minutes');
});

it('境界の確認：未設定の仮枠を表示値のまま保存すると、それまで通るLINEの人数を断る',async()=>{
 const {restaurantSeatCapacity}=await import('./restaurant-seat-capacity.js');
 const {parseAllocationDocument,inventoryAllocationKey}=await import('./restaurant-inventory-allocation.js');
 const {inventoryLineCapacityCheck}=await import('./restaurant-inventory-schedule.js');
 t.raw.prepare('DELETE FROM account_settings WHERE key=?').run(inventoryAllocationKey+'s');
 const check=async()=>{const c=await restaurantSeatCapacity(t.db,'s',start,end);return inventoryLineCapacityCheck(parseAllocationDocument(null),[],c.state)(start,end,2);};
 expect(await check()).toBe(true);
 const row=(await readScopedInventoryDay(t.db,'s',date)).data.find(row=>row.starts_at===start)!;
 expect(row.line_capacity).toBe(0);
 t.raw.prepare("INSERT INTO rt_inventory_slots(id,store_id,starts_at,slot_minutes,total_capacity,line_capacity) VALUES('probe','s',?,?,?,?)").run(row.starts_at,row.slot_minutes,row.total_capacity,row.line_capacity);
 expect(await check()).toBe(false);
});

it('電話とLINEの予約がある実枠でも、本当に満席なら時間帯ごとの閉じる作業を作る',async()=>{
 reserve('r1','phone','t1');reserve('r2','line','t2');
 for(const offset of [0,30])t.raw.prepare("INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,line_capacity) VALUES(?,'s',?,4,4)").run('stored-'+offset,new Date(Date.parse(start)+offset*60000).toISOString());
 await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');
 expect((await listRestaurantCloseTasks(t.db,'s')).filter(task=>task.status==='close'&&task.reason==='full')).toHaveLength(2);
});

it('5分の満席枠も正確な終了時刻の1件で、同じ媒体の予約別作業を重ねない',async()=>{
 t.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=?,version=version+1").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'12:00',closesAt:'14:05'}]}))));
 for(const id of ['t1','t2'])t.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES(?,'s','phone','試験',2,?,?,?,'confirmed')").run(id,date+'T05:00:00.000Z',date+'T05:05:00.000Z',id);
 await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');
 const rows=await listRestaurantCloseTasks(t.db,'s');expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({kind:'window',startsAt:date+'T05:00:00.000Z',endsAt:date+'T05:05:00.000Z',status:'close'});
 expect(t.raw.prepare('SELECT count(*) n FROM rt_inventory_slots').get()).toEqual({n:0});
});
it.each([1,2])('予約%s件でも通知前後でLINEの人数判定・在庫表・電話の候補と配分を一切変えない',async(count)=>{
 const {restaurantSeatCapacity}=await import('./restaurant-seat-capacity.js');const {inventoryLineCapacityCheck}=await import('./restaurant-inventory-schedule.js');const {readInventoryAllocation}=await import('./restaurant-inventory-allocation.js');const {openSeatTables}=await import('./restaurant-closures.js');
 reserve('r1','manual','t1');if(count===2)reserve('r2','manual','t2');
 const snapshot=async()=>{const state=await restaurantSeatCapacity(t.db,'s',start,end);const allocation=await readInventoryAllocation(t.db,'s');return {day:await readScopedInventoryDay(t.db,'s',date),allocation,phone:await openSeatTables(t.db,'s',start,end,2),line:[1,2,3,4].map(n=>!!state.select({startsAt:start,endsAt:end,guestCount:n})&&inventoryLineCapacityCheck(allocation,[],state.state)(start,end,n)),slots:t.raw.prepare('SELECT * FROM rt_inventory_slots').all()};};
 const before=await snapshot();await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');expect(await snapshot()).toEqual(before);
});
it('同時回収と再回収で同じ世代を増やさず、済みにしても空きが戻れば同じIDで再開する',async()=>{
 reserve('r1','manual','t1');reserve('r2','manual','t2');
 t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status) VALUES('m','o','s','店長','store_manager','active')");
 const env={DB:t.db} as Env['Bindings'];await Promise.all([reconcileRestaurantInventory(env,'s'),reconcileRestaurantInventory(env,'s')]);
 const before=t.raw.prepare('SELECT id,generation FROM rt_inventory_window_tasks ORDER BY id').all();expect(before).toHaveLength(2);
 expect(t.raw.prepare('SELECT count(*) n FROM rt_inventory_window_outbox').get()).toEqual({n:2});
 await reconcileRestaurantInventory(env,'s');expect(t.raw.prepare('SELECT id,generation FROM rt_inventory_window_tasks ORDER BY id').all()).toEqual(before);
 t.raw.exec("UPDATE rt_inventory_window_tasks SET status='done';UPDATE rt_reservations SET status='cancelled' WHERE id='r2'");await reconcileRestaurantInventory(env,'s');
 const after=await listRestaurantCloseTasks(t.db,'s');expect(after).toHaveLength(2);expect(after.every(t=>t.status==='reopen'&&t.generation===2)).toBe(true);
});
it('営業時間の変更で不要な作業を失効し、後付けの実枠とも二重に作らない',async()=>{
 reserve('r1','manual','t1');reserve('r2','manual','t2');const env={DB:t.db} as Env['Bindings'];await reconcileRestaurantInventory(env,'s');
 t.raw.prepare("INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,line_capacity) VALUES('later','s',?,4,4)").run(start);await reconcileRestaurantInventory(env,'s');
 expect((await listRestaurantCloseTasks(t.db,'s')).filter(t=>t.startsAt===start)).toHaveLength(1);
 t.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=?,version=version+1").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'14:00',closesAt:'15:00'}]}))));
 await reconcileRestaurantInventory(env,'s');expect(t.raw.prepare("SELECT count(*) n FROM rt_inventory_window_tasks WHERE status<>'withdrawn'").get()).toEqual({n:0});
});
it('退会の削除計画は新outboxをtaskと店より先に削除し、店削除でも通知を残さない',async()=>{
 const {purgeTablesChildFirst}=await import('@line-crm/db');const order=purgeTablesChildFirst();expect(order.indexOf('rt_inventory_window_outbox')).toBeLessThan(order.indexOf('rt_inventory_window_tasks'));expect(order.indexOf('rt_inventory_window_tasks')).toBeLessThan(order.indexOf('rt_stores'));
 t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status) VALUES('purge-member','o','s','店長','store_manager','active')");
 reserve('r1','manual','t1');reserve('r2','manual','t2');await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');expect(t.raw.prepare('SELECT count(*) n FROM rt_inventory_window_outbox').get()).toEqual({n:2});
 t.raw.pragma('foreign_keys=ON');t.raw.exec('DELETE FROM rt_inventory_window_tasks');expect(t.raw.prepare('SELECT count(*) n FROM rt_inventory_window_outbox').get()).toEqual({n:0});
 // 通知表の所有関係そのものを、親の削除で検査する。
 expect(t.raw.prepare("PRAGMA foreign_key_list(rt_inventory_window_tasks)").all()).toEqual(expect.arrayContaining([expect.objectContaining({table:'rt_stores',on_delete:'CASCADE'})]));
});
it('既存の一覧・閉じた・開けたAPIで新しい時間帯の作業を操作できる',async()=>{
 t.raw.exec("UPDATE tenants SET feature_packs='[\"restaurant\"]'");
 const {Hono}=await import('hono');const {restaurantTest}=await import('../routes/restaurant-test.js');
 const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',{id:'fixture',name:'担当',role:'owner',readOnly:false});await next();});app.route('/',restaurantTest);
 const request=(path:string,body?:unknown)=>app.request(path+(path.includes('?')?'&':'?')+'account_id=a',{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})},{DB:t.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings']);
 reserve('r1','manual','t1');reserve('r2','manual','t2');await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');
 const list=await request('/api/restaurant-test/channel-close-tasks?storeId=s');expect(list.status,await list.clone().text()).toBe(200);
 const task=(await list.json() as {data:Array<{id:string;kind:string;endsAt:string}>}).data[0];expect(task.kind).toBe('window');expect(task.endsAt).toMatch(/Z$/);
 expect((await request('/api/restaurant-test/channel-close-tasks/'+encodeURIComponent(task.id)+'/done',{})).status).toBe(200);
 t.raw.exec("UPDATE rt_reservations SET status='cancelled' WHERE id='r2'");await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');
 expect((await request('/api/restaurant-test/channel-close-tasks/'+encodeURIComponent(task.id)+'/opened',{expectedGeneration:2})).status).toBe(200);
 expect((await request('/api/restaurant-test/channel-close-tasks/'+encodeURIComponent(task.id)+'/opened',{expectedGeneration:1})).status).toBe(409);
},30000);
it('判定後に営業時間が変わった回収は、旧時間帯のtaskもoutboxも保存しない',async()=>{
 reserve('r1','manual','t1');reserve('r2','manual','t2');const prepare=t.db.prepare.bind(t.db);let changed=false;
 t.db.prepare=sql=>{if(!changed&&sql.includes('INSERT INTO rt_inventory_window_tasks')){changed=true;t.raw.prepare('UPDATE rt_opening_hours_settings SET hours_json=?,version=version+1').run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'14:00',closesAt:'15:00'}]}))));}return prepare(sql);};
 try{await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');expect(changed).toBe(true);expect(t.raw.prepare('SELECT count(*) n FROM rt_inventory_window_tasks').get()).toEqual({n:0});expect(t.raw.prepare('SELECT count(*) n FROM rt_inventory_window_outbox').get()).toEqual({n:0});}finally{t.db.prepare=prepare;}
});
it('別の開始時刻に出る満席作業で、先に入った予約ごとの作業を消さない',async()=>{
 reserve('phone','phone','t1');t.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES('later','s','manual','試験',2,?,?, 't2','confirmed')").run(date+'T03:30:00.000Z',end);
 await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');
 const rows=await listRestaurantCloseTasks(t.db,'s');expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({kind:'reservation',startsAt:start}),expect.objectContaining({kind:'window',startsAt:date+'T03:30:00.000Z'})]));
});

it('媒体を全部解除すると時間帯だけの店も失効し、未送信を送らない',async()=>{
 reserve('r1','manual','t1');reserve('r2','manual','t2');const env={DB:t.db} as Env['Bindings'];await reconcileRestaurantInventory(env,'s');
 t.raw.exec('UPDATE rt_store_media_links SET close_on_booking=0');await reconcileRestaurantInventory(env,'s');
 expect((await listRestaurantCloseTasks(t.db,'s'))).toHaveLength(0);
});
it('再開後の新しい電話予約の作業を消さない',async()=>{
 reserve('r1','manual','t1');reserve('r2','manual','t2');const env={DB:t.db} as Env['Bindings'];await reconcileRestaurantInventory(env,'s');
 t.raw.exec("UPDATE rt_reservations SET status='cancelled'");await reconcileRestaurantInventory(env,'s');reserve('new-phone','phone','t1');await reconcileRestaurantInventory(env,'s');
 expect((await listRestaurantCloseTasks(t.db,'s')).some(row=>row.reservationId==='new-phone')).toBe(true);
});
it('当日の終了した時間帯は世代もoutboxも増やさない',async()=>{
 const {useSqliteClock}=await import('../test-utils/sqlite-clock.js');t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status) VALUES('ended-member','o','s','店長','store_manager','active')");
 reserve('r1','manual','t1');reserve('r2','manual','t2');const env={DB:t.db} as Env['Bindings'];await reconcileRestaurantInventory(env,'s');
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date(Date.parse(end)+30*60000));useSqliteClock(t.raw,()=>new Date());
 try{const count=t.raw.prepare('SELECT count(*) n FROM rt_inventory_window_outbox').get();await reconcileRestaurantInventory(env,'s');expect(t.raw.prepare('SELECT count(*) n FROM rt_inventory_window_outbox').get()).toEqual(count);const rows=t.raw.prepare('SELECT id,generation,status FROM rt_inventory_window_tasks').all();await reconcileRestaurantInventory(env,'s');expect(t.raw.prepare('SELECT id,generation,status FROM rt_inventory_window_tasks').all()).toEqual(rows);}finally{vi.useRealTimers();}
});
it('営業時間の保存APIから見直しを積む',async()=>{
 const {Hono}=await import('hono');const {restaurantTest}=await import('../routes/restaurant-test.js');reserve('hours-r1','manual','t1');reserve('hours-r2','manual','t2');await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');t.raw.exec("UPDATE tenants SET feature_packs='[\"restaurant\"]';DELETE FROM rt_inventory_rule_queue");
 const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',{id:'fixture',name:'担当',role:'owner',readOnly:false});await next();});app.route('/',restaurantTest);
 const r=await app.request('/api/restaurant-test/opening-hours?account_id=a',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({storeId:'s',expectedVersion:1,hours:Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'13:00',closesAt:'14:00'}]}))})},{DB:t.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings']);expect(r.status).toBe(200);expect(t.raw.prepare("SELECT COUNT(*) n FROM rt_inventory_window_tasks WHERE status<>'withdrawn'").get()).toEqual({n:0});
});

it.each(['stopLine','unconfigured'])('通知前後の本物の顧客空き照会・電話・在庫は同じ（%s）',async(mode)=>{
 const {customerAvailability}=await import('./restaurant-customer-booking.js');
 const {openSeatTables}=await import('./restaurant-closures.js');
 t.raw.exec("INSERT INTO booking_settings(id,line_account_id,booking_window_days,cutoff_minutes_before,cancel_deadline_minutes_before) VALUES('compare','a',365,0,0)");
 if(mode==='stopLine')await saveRestaurantInventoryRules(t.db,{storeId:'s',threshold:2,stopLine:true,stopSameDay:false,notify:true,expectedVersion:1});
 else t.raw.exec("DELETE FROM account_settings WHERE key='restaurant.inventory_allocation:s'");
 reserve('compare','phone','t1');
 const snapshot=async()=>({customer:(await customerAvailability(t.db,{id:'s',name:'試験',timezone:'Asia/Tokyo',line_account_id:'a',tenant_id:'00000000-0000-4000-8000-000000000001'},date,2))?.data,phone:await openSeatTables(t.db,'s',start,end,2),inventory:await readScopedInventoryDay(t.db,'s',date),saved:t.raw.prepare('SELECT * FROM rt_inventory_slots').all()});
 const before=await snapshot();expect(before.customer?.slots.find(slot=>slot.startsAt===start)?.available).toBe(mode!=='stopLine');await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');expect(await snapshot()).toEqual(before);
},30000);
it('日をまたぐ営業の深夜帯も満席を作り、部分貸切は使えない卓だけを引く',async()=>{
 t.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=?").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'22:00',closesAt:'02:00'}]}))));
 const a='2030-05-10T15:30:00.000Z',b='2030-05-10T16:00:00.000Z';
 t.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES('night','s','phone','試験',2,?,?,'t1','confirmed')").run(a,b);
 t.raw.prepare("INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,start_time,end_time,kind,table_ids_json,periods_json,notify_media,created_by) VALUES('partial','s','2030-05-11','2030-05-11',0,'00:30','01:00','private_event',?,?,0,'fixture')").run(JSON.stringify(['t2']),JSON.stringify([{startsAt:a,endsAt:b}]));
 await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');expect((await listRestaurantCloseTasks(t.db,'s')).filter(r=>r.kind==='window')).toMatchObject([{startsAt:a,endsAt:b,reason:'full'}]);
});
it('無予約の日も近い7日の営業中に全卓停止なら作業を作る',async()=>{
 t.raw.exec('UPDATE rt_tables SET is_active=0');await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');expect((await listRestaurantCloseTasks(t.db,'s')).some(r=>r.kind==='window'&&r.reason==='full')).toBe(true);
});
it.each(['media','inactive','account'])('送る直前にも有効な媒体・営業中の店・LINE接続を確かめる（%s）',async(mode)=>{
 const {dispatchInventoryWindowNotices}=await import('./restaurant-inventory-window-notices.js');const {restaurantResponsibleMembers}=await import('./restaurant-inventory-rules.js');
 t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,line_uid) VALUES('guard','o','s','店長','store_manager','active','Ufixture')");
 reserve('guard1','manual','t1');reserve('guard2','manual','t2');await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');vi.mocked(staffMail).mockClear();
 if(mode==='media')t.raw.exec('UPDATE rt_store_media_links SET close_on_booking=0');
 if(mode==='inactive')t.raw.exec("UPDATE rt_stores SET status='paused'");
 if(mode==='account')t.raw.exec('UPDATE rt_stores SET line_account_id=NULL');
 t.raw.exec('DELETE FROM rt_inventory_rule_queue;UPDATE rt_inventory_window_outbox SET lease_until=NULL');
 await dispatchInventoryWindowNotices({DB:t.db} as Env['Bindings'],t.db,restaurantResponsibleMembers,'s');expect(staffMail).not.toHaveBeenCalled();
});
it('Googleの通常・特別営業時間だけの変更を同じ取引で拾い、同じ写しの定期取得は積まない',async()=>{
 const {googleHoursReviewStatement}=await import('./restaurant-inventory-review-queue.js');
 const doc={profile:{name:'locations/test',regularHoursKnown:true,regularHours:{MONDAY:[{open:'12:00',close:'14:00'}]},specialHours:[],openStatus:'OPEN'}};
 t.raw.exec("INSERT INTO rt_google_connections(id,store_id,location_name,status) VALUES('gc','s','locations/test','connected');DELETE FROM rt_inventory_rule_queue");
 const save=async(value:unknown)=>t.db.batch([googleHoursReviewStatement(t.db,'s','gc','locations/test',JSON.stringify(value)),t.db.prepare("INSERT INTO rt_google_profiles(store_id,connection_id,location_name,profile_json,fingerprint,fetched_at,updated_at) VALUES('s','gc','locations/test',?,'x','x','x') ON CONFLICT(COALESCE(connection_id,'store:'||store_id)) DO UPDATE SET profile_json=excluded.profile_json").bind(JSON.stringify(value))]);
 await save(doc);expect(t.raw.prepare('SELECT cause FROM rt_inventory_rule_queue').get()).toBeTruthy();t.raw.exec('DELETE FROM rt_inventory_rule_queue');
 await save({...doc,extras:{photoCount:9}});expect(t.raw.prepare('SELECT cause FROM rt_inventory_rule_queue').get()).toBeUndefined();
 await save({profile:{...doc.profile,specialHours:[{date,closed:true,periods:[]}]}});expect(t.raw.prepare('SELECT cause FROM rt_inventory_rule_queue').get()).toBeTruthy();
});

it('無変更の見回りでは日別の保存batchを実行しない',async()=>{
 const {countD1Calls}=await import('../test-utils/d1-call-counter.js');
 reserve('noop1','manual','t1');reserve('noop2','manual','t2');await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');
 const count=countD1Calls(t.db);await reconcileRestaurantInventory({DB:count.db} as Env['Bindings'],'s');
 expect(count.queries.filter(sql=>sql.includes('INSERT INTO rt_inventory_window_tasks'))).toHaveLength(0);
});

it('表示上限を超えた満席の時間帯でも予約別作業を重ねない',async()=>{
 reserve('many-phone','phone','t1');reserve('many-manual','manual','t2');await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');
 for(let i=0;i<500;i++)t.raw.prepare("INSERT INTO rt_inventory_window_tasks(id,store_id,window_key,starts_at,ends_at,channel,status,reason,remaining_seats) VALUES(?,'s',?,?,?,'hotpepper','close','limited',1)").run('window:many-'+i,'many-'+i,new Date(Date.parse('2030-05-02')+i*60000).toISOString(),new Date(Date.parse('2030-05-02')+(i+1)*60000).toISOString());
 expect((await listRestaurantCloseTasks(t.db,'s')).some(row=>row.reservationId==='many-phone')).toBe(false);
});

it('単独予約の日時を変えたら旧日も再開し、新日だけに読み取りを狭めない',async()=>{
 reserve('move1','manual','t1');reserve('move2','manual','t2');await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');
 t.raw.prepare("UPDATE rt_reservations SET starts_at=?,ends_at=?,customer_version=customer_version+1 WHERE id='move2'").run('2030-05-11T03:00:00.000Z','2030-05-11T04:00:00.000Z');
 await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');const rows=await listRestaurantCloseTasks(t.db,'s');expect(rows.filter(row=>row.startsAt===start)).toMatchObject([{status:'reopen'}]);
});

it('実枠がない配分保存でも見直しを積み、版違いでは積まない',async()=>{
 t.raw.exec('DELETE FROM rt_inventory_rule_queue');const update={scope:'standard' as const,allocation:{otaCapacity:0,lineCapacity:3,walkInCapacity:0}};
 expect(await saveInventoryAllocation(t.db,'s','fixture',1,update)).toEqual({version:2});expect(t.raw.prepare('SELECT cause FROM rt_inventory_rule_queue').get()).toEqual({cause:'allocation_saved'});
 t.raw.exec('DELETE FROM rt_inventory_rule_queue');expect(await saveInventoryAllocation(t.db,'s','fixture',1,update)).toBe('conflict');expect(t.raw.prepare('SELECT cause FROM rt_inventory_rule_queue').get()).toBeUndefined();expect(t.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_slots').get()).toEqual({n:0});
});

it('無予約でもしきい値を上げたら近い7日の営業枠を見直す',async()=>{
 await saveRestaurantInventoryRules(t.db,{storeId:'s',threshold:4,stopLine:false,stopSameDay:false,notify:true,expectedVersion:1});await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');expect((await listRestaurantCloseTasks(t.db,'s')).some(row=>row.reason==='limited'&&row.remainingSeats===4)).toBe(true);
});

it('設定を止めていた古い読取で、再び有効になった作業を失効しない',async()=>{
 const {reconcileInventoryWindowNotices}=await import('./restaurant-inventory-window-notices.js');const {restaurantResponsibleMembersByDates}=await import('./restaurant-close-recipients.js');
 reserve('stale1','manual','t1');reserve('stale2','manual','t2');await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');
 await reconcileInventoryWindowNotices(t.db,'s','Asia/Tokyo',0,false,[],restaurantResponsibleMembersByDates,null);
 expect((await listRestaurantCloseTasks(t.db,'s')).filter(row=>row.reason==='full')).toHaveLength(2);
});

it('次の予約や見回りがなくても、終了した時間帯を作業一覧に残さない',async()=>{
 reserve('past1','manual','t1');reserve('past2','manual','t2');await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');
 vi.setSystemTime(new Date('2030-05-10T05:00:00.000Z'));expect(await listRestaurantCloseTasks(t.db,'s')).toHaveLength(0);
});

it('送信候補の読取後に媒体を外しても、送信権を取る直前の照合で止める',async()=>{
 const {dispatchInventoryWindowNotices}=await import('./restaurant-inventory-window-notices.js');
 t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,line_uid) VALUES('race','o','s','店長','store_manager','active','Ufixture')");reserve('race1','manual','t1');reserve('race2','manual','t2');await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');
 t.raw.exec('UPDATE rt_inventory_window_outbox SET lease_until=NULL');vi.mocked(staffMail).mockClear();
 await dispatchInventoryWindowNotices({DB:t.db} as Env['Bindings'],t.db,async()=>{t.raw.exec('UPDATE rt_store_media_links SET close_on_booking=0');return [{id:'race',line_uid:'Ufixture'}];},'s');expect(staffMail).not.toHaveBeenCalled();
});
it('実枠を除いて残った短い区間も、終了後にoutboxを復活させない',async()=>{
 t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status) VALUES('split','o','s','店長','store_manager','active')");
 reserve('split1','manual','t1');reserve('split2','manual','t2');t.raw.prepare("INSERT INTO rt_inventory_slots(id,store_id,starts_at,slot_minutes,total_capacity,line_capacity) VALUES('split-slot','s',?,15,4,4)").run('2030-05-10T03:15:00.000Z');await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');
 const count=t.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_window_outbox').get();vi.setSystemTime(new Date('2030-05-10T03:20:00.000Z'));await reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s');expect(t.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_window_outbox').get()).toEqual(count);
});

it.each([['close', 0], ['done', 0], ['reopen', 1], ['withdrawn', 1]] as const)('満席作業%sのとき予約ごとの送信は%d件で、送信台帳にも結果が残る', async (status, expected) => {
 const {processRestaurantInventoryRuleQueue}=await import('./restaurant-inventory-rules.js');

 reserve('direct-phone','phone','t1');
 t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,line_uid) VALUES('direct-manager','o','s','店長','store_manager','active','Ufixture')");
 t.raw.prepare("INSERT INTO rt_inventory_window_tasks(id,store_id,window_key,starts_at,ends_at,channel,status,reason,remaining_seats) VALUES('window:direct','s','direct',?,?,'hotpepper',?,'full',0)").run(start,end,status);
 t.raw.prepare("INSERT INTO rt_reservation_close_tasks(id,store_id,reservation_id,channel,starts_at,status) VALUES('direct-task','s','direct-phone','hotpepper',?,'close')").run(start);
 t.raw.exec("INSERT INTO rt_reservation_close_outbox(id,task_id,generation,membership_id,retry_key) VALUES('direct-outbox','direct-task',1,'direct-manager','direct-retry'); DELETE FROM rt_inventory_rule_queue");
 const send=vi.mocked(staffMail);send.mockClear();send.mockResolvedValueOnce(true);
 try {
  await processRestaurantInventoryRuleQueue({DB:t.db} as Env['Bindings']);
  expect(send).toHaveBeenCalledTimes(expected);
  const row=t.raw.prepare("SELECT sent_at FROM rt_reservation_close_outbox WHERE id='direct-outbox'").get() as {sent_at:string|null};
  expect(row.sent_at!==null).toBe(expected===1);
  if(expected){expect(send).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({to:'Ufixture',retryKey:'direct-retry',featureId:'restaurant_test',text:expect.stringContaining('に予約が入りました。')}));}
  await processRestaurantInventoryRuleQueue({DB:t.db} as Env['Bindings']);expect(send).toHaveBeenCalledTimes(expected);
 } finally {send.mockReset();send.mockResolvedValue(false);}
});

it('検証の2分tickで満席の見直しから担当者通知まで進み、送信記録を残す', async () => {
 const {scheduled}=await import('../cron/scheduled.js');
 const {STAGING_BANNER_GENERATION_CRON}=await import('./scheduled-job-isolation.js');
 const {QA_STAGING_DATABASE}=await import('./staging-qa-safety.js');
 const customer=await import('./restaurant-customer-booking.js');
 const banners=await import('./banner-jobs.js');

 const recovery=vi.spyOn(customer,'recoverRestaurantCustomerNotices').mockResolvedValue(undefined as never);
 const banner=vi.spyOn(banners,'processDueBannerGenerations').mockResolvedValue(undefined as never);
 const send=vi.mocked(staffMail);send.mockReset();send.mockResolvedValue(true);
 t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,line_uid) VALUES('tick-manager','o','s','店長','store_manager','active','Utick-fixture')");
 reserve('tick1','manual','t1');reserve('tick2','manual','t2');
 const env={DB:t.db,DEPLOY_ENV:'staging',WORKER_NAME:'nen-line-stg',WORKER_PUBLIC_URL:'https://stg-api.musubo.jp',D1_DATABASE_ID:QA_STAGING_DATABASE,RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings'];
 try {
  await scheduled({cron:STAGING_BANNER_GENERATION_CRON,scheduledTime:Date.now()} as ScheduledEvent,env,{} as ExecutionContext);
  expect(recovery).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledWith(env,expect.objectContaining({to:'Utick-fixture',featureId:'restaurant_test',text:expect.stringContaining('閉じてください。')}));
  expect(t.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_window_outbox WHERE sent_at IS NOT NULL').get()).toEqual({n:2});
  expect(t.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_rule_queue').get()).toEqual({n:0});
 } finally {recovery.mockRestore();banner.mockRestore();send.mockReset();send.mockResolvedValue(false);}
},30000);

vi.mock('./restaurant-staff-notice-mail.js',()=>({sendRestaurantStaffNotice:async(env:{DB:D1Database},input:{membershipId:string;noticeId:string;accountId:string;retryKey:string;text:string})=>{
 const member=await env.DB.prepare('SELECT line_uid FROM rt_memberships WHERE id=?').bind(input.membershipId).first<{line_uid:string|null}>();
 await env.DB.prepare("INSERT OR IGNORE INTO notifications(id,event_type,title,body,channel,status,line_account_id,category,created_at) VALUES(?,'fixture','試験',?,'dashboard','sent',?,'info',datetime('now'))").bind(input.noticeId,input.text,input.accountId).run();
 if(!member?.line_uid)return false;
 return staffMail(env as never,{accountId:input.accountId,to:member.line_uid,text:input.text,retryKey:input.retryKey,featureId:'restaurant_test'});
}}));
