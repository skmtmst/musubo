import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { listRestaurantCloseTasks, saveRestaurantInventoryRules } from '@line-crm/db';
import { saveInventoryAllocation } from './restaurant-inventory-allocation.js';
import { readScopedInventoryDay } from '../routes/restaurant-test-inventory-allocation.js';
import { reconcileRestaurantInventory } from './restaurant-inventory-rules.js';
import type { Env } from '../worker-env.js';
vi.mock('../features/booking/booking-automatic-line.js',()=>({sendAutomaticBookingLine:vi.fn(async()=>false)}));
let t:SqliteD1;
const date='2030-05-10',start=date+'T03:00:00.000Z',end=date+'T04:00:00.000Z';
beforeEach(async()=>{
 t=createTestD1();t.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','a','試験','t','s');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('o','a','試験');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone) VALUES('s','o','試験','S','a','Asia/Tokyo');
 INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('t1','s','1','卓1','table',2),('t2','s','2','卓2','table',2);
 INSERT INTO rt_media(id,code,name,parser_key) VALUES('media','hotpepper','試験媒体','test');
 INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('s','media',1);`);
 t.raw.prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('s',?,'fixture')").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'12:00',closesAt:'14:00'}]}))));
 await saveInventoryAllocation(t.db,'s','fixture',0,{scope:'standard',allocation:{otaCapacity:0,lineCapacity:4,walkInCapacity:0}});
 await saveRestaurantInventoryRules(t.db,{storeId:'s',threshold:0,stopLine:false,stopSameDay:false,notify:true,expectedVersion:0});
});
afterEach(()=>t.raw.close());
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
});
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
