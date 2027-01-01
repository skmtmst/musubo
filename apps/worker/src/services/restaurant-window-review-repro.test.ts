import {seedRestaurantStaffMailFixture} from '../test-utils/restaurant-staff-mail-fixture.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { listRestaurantCloseTasks, saveRestaurantInventoryRules } from '@line-crm/db';
import { saveInventoryAllocation } from './restaurant-inventory-allocation.js';
import { reconcileRestaurantInventory } from './restaurant-inventory-rules.js';
import type { Env } from '../worker-env.js';
const staffMail=vi.hoisted(()=>vi.fn(async(_env:unknown,_input:{accountId:string;to:string;retryKey:string;[key:string]:unknown})=>true));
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

it.each([99,100])('LINE未連携の未送信が%i件あっても連携済み担当者へ届く', async(n)=>{
 const {processRestaurantInventoryRuleQueue}=await import('./restaurant-inventory-rules.js');
 const sendAutomaticBookingLine=staffMail;
 t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status) VALUES('nouid','o','s','LINE未連携の店長','store_manager','active')");
 t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,line_uid) VALUES('uid','o','s','連携済みの店長','store_manager','active','Ureal')");
 const ins=t.raw.prepare("INSERT INTO rt_inventory_window_tasks(id,store_id,window_key,starts_at,ends_at,channel,status,reason,remaining_seats) VALUES(?,'s',?,?,?,'hotpepper','close','full',0)");
 const box=t.raw.prepare("INSERT INTO rt_inventory_window_outbox(id,task_id,generation,membership_id,retry_key) VALUES(?,?,1,?,?)");
 for(let i=0;i<n;i++){const s=new Date(Date.parse(start)+i*86400000).toISOString(),e=new Date(Date.parse(s)+1800000).toISOString();ins.run('w'+i,'k'+i,s,e);box.run('o'+i,'w'+i,'nouid','r'+i);}
 ins.run('wreal','kreal',start,new Date(Date.parse(start)+1800000).toISOString());box.run('oreal','wreal','uid','rreal');
 t.raw.exec('DELETE FROM rt_inventory_rule_queue');
 const send=vi.mocked(sendAutomaticBookingLine);send.mockClear();
 await processRestaurantInventoryRuleQueue({DB:t.db} as Env['Bindings']);
 await processRestaurantInventoryRuleQueue({DB:t.db} as Env['Bindings']);
 expect(send).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({to:'Ureal'}));
});

it('時間帯の作業のあとに15分の実枠ができても重なる作業は1件', async()=>{
 reserve('r1','manual','t1');reserve('r2','manual','t2');const env={DB:t.db} as Env['Bindings'];
 await reconcileRestaurantInventory(env,'s');
 for(const [id,at] of [['q0',start],['q15','2030-05-10T03:15:00.000Z']])t.raw.prepare("INSERT INTO rt_inventory_slots(id,store_id,starts_at,slot_minutes,total_capacity,line_capacity) VALUES(?,'s',?,15,4,4)").run(id,at);
 await reconcileRestaurantInventory(env,'s');
 const rows=(await listRestaurantCloseTasks(t.db,'s')).filter(r=>r.status==='close'&&Date.parse(r.startsAt)<=Date.parse('2030-05-10T03:15:00.000Z')&&Date.parse(r.endsAt??r.startsAt)>Date.parse('2030-05-10T03:15:00.000Z'));
 expect(rows).toHaveLength(1);
 expect(t.raw.prepare("SELECT COUNT(*) AS count FROM rt_channel_close_tasks WHERE slot_id IN('q0','q15')").get()).toEqual({count:0});
});

function pending(id:string,member:string,store='s',at=start){
 t.raw.prepare("INSERT INTO rt_inventory_window_tasks(id,store_id,window_key,starts_at,ends_at,channel,status,reason,remaining_seats) VALUES(?,?,?,?,?,'hotpepper','close','full',0)").run('task-'+id,store,id,at,new Date(Date.parse(at)+1800000).toISOString());
 t.raw.prepare("INSERT INTO rt_inventory_window_outbox(id,task_id,generation,membership_id,retry_key) VALUES(?,?,1,?,?)").run('box-'+id,'task-'+id,member,'retry-'+id);
}
it('未連携の理由を残し、連携後は期限内の通知だけ同じキーで1回回収する',async()=>{
 const {dispatchInventoryWindowNotices}=await import('./restaurant-inventory-window-notices.js');const sendAutomaticBookingLine=staffMail;
 t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status) VALUES('late','o','s','担当','store_manager','active')");pending('future','late');pending('past','late','s','2030-04-01T03:00:00Z');t.raw.exec('DELETE FROM rt_inventory_rule_queue');
 const members=async()=>[{id:'late',line_uid:'Ulate'}];const send=vi.mocked(sendAutomaticBookingLine);send.mockClear();
 await dispatchInventoryWindowNotices({DB:t.db} as Env['Bindings'],t.db,members);
 expect(send).not.toHaveBeenCalled();expect(t.raw.prepare("SELECT failure_reason FROM rt_inventory_window_outbox WHERE id='box-future'").get()).toEqual({failure_reason:'email_unavailable'});
 expect(t.raw.prepare("SELECT failure_reason,expired_at FROM rt_inventory_window_outbox WHERE id='box-past'").get()).toEqual({failure_reason:'window_expired',expired_at:expect.any(String)});
 t.raw.exec("UPDATE rt_memberships SET line_uid='Ulate' WHERE id='late'");vi.setSystemTime(new Date('2030-05-01T00:06:00Z'));
 await dispatchInventoryWindowNotices({DB:t.db} as Env['Bindings'],t.db,members);await dispatchInventoryWindowNotices({DB:t.db} as Env['Bindings'],t.db,members);
 expect(send).toHaveBeenCalledTimes(1);expect(send).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({retryKey:'retry-future',to:'Ulate'}));
});
it('担当でなくなった未送信は理由つきで期限を閉じる',async()=>{
 const {dispatchInventoryWindowNotices}=await import('./restaurant-inventory-window-notices.js');t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,line_uid) VALUES('changed','o','s','担当','staff','active','Uchanged')");pending('changed','changed');t.raw.exec('DELETE FROM rt_inventory_rule_queue');
 await dispatchInventoryWindowNotices({DB:t.db} as Env['Bindings'],t.db,async()=>[]);
 expect(t.raw.prepare("SELECT failure_reason,expired_at FROM rt_inventory_window_outbox WHERE id='box-changed'").get()).toEqual({failure_reason:'recipient_changed',expired_at:expect.any(String)});
});
it('1店の大量の未送信より、別の店にも候補を公平に回す',async()=>{
 const {dispatchInventoryWindowNotices}=await import('./restaurant-inventory-window-notices.js');const sendAutomaticBookingLine=staffMail;
 t.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('b','b','別の店','t','s');INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone) VALUES('s2','o','別の店','S2','b','Asia/Tokyo');INSERT INTO rt_inventory_rules(store_id,threshold,notify,stop_line,stop_same_day) VALUES('s2',0,1,0,0);INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('s2','media',1);INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,line_uid) VALUES('bulk','o','s','担当','store_manager','active','Ubulk'),('other','o','s2','担当','store_manager','active','Uother')");
 for(let i=0;i<150;i++)pending('a'+i,'bulk');pending('z','other','s2');t.raw.exec('DELETE FROM rt_inventory_rule_queue');const send=vi.mocked(sendAutomaticBookingLine);send.mockClear();
 await dispatchInventoryWindowNotices({DB:t.db} as Env['Bindings'],t.db,async(_db,id)=>[{id:id==='s'?'bulk':'other',line_uid:'unused'}]);
 expect(send).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({to:'Uother'}));expect(send.mock.calls.length).toBeLessThanOrEqual(100);
});
it('835の表が無いDBでも既存の見直しと他サイト一覧は止めない',async()=>{
 t.raw.exec('DROP TABLE rt_inventory_window_outbox;DROP TABLE rt_inventory_window_tasks');reserve('legacy','phone','t1');
 await expect(reconcileRestaurantInventory({DB:t.db} as Env['Bindings'],'s')).resolves.toBeUndefined();await expect(listRestaurantCloseTasks(t.db,'s')).resolves.toBeInstanceOf(Array);
});
it('終了90日より古い作業と送信記録を片付け、最近・未来・借り中を残す',async()=>{
 const {purgeExpiredInventoryWindowNotices}=await import('./restaurant-inventory-window-notices.js');t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,line_uid) VALUES('retain','o','s','担当','store_manager','active','Uretain')");pending('old','retain','s','2029-12-01T03:00:00Z');pending('lease','retain','s','2029-12-01T03:00:00Z');pending('recent','retain','s','2030-04-01T03:00:00Z');pending('future','retain');t.raw.exec("UPDATE rt_inventory_window_outbox SET lease_until='2031-01-01T00:00:00Z' WHERE id='box-lease'");
 expect(await purgeExpiredInventoryWindowNotices(t.db,new Date())).toBe(1);
 expect(t.raw.prepare("SELECT id FROM rt_inventory_window_tasks ORDER BY id").all()).toEqual([{id:'task-future'},{id:'task-lease'},{id:'task-recent'}]);expect(t.raw.prepare("SELECT id FROM rt_inventory_window_outbox WHERE id='box-old'").get()).toBeUndefined();
});

it('送信できない理由を残し、借りの期限後も同じキーで再試行する',async()=>{
 const {dispatchInventoryWindowNotices}=await import('./restaurant-inventory-window-notices.js');const sendAutomaticBookingLine=staffMail;t.raw.exec("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,line_uid) VALUES('retry','o','s','担当','store_manager','active','Uretry')");pending('retry','retry');t.raw.exec('DELETE FROM rt_inventory_rule_queue');const members=async()=>[{id:'retry',line_uid:'Uretry'}];const send=vi.mocked(sendAutomaticBookingLine);send.mockClear();send.mockResolvedValue(false);
 try{
 await dispatchInventoryWindowNotices({DB:t.db} as Env['Bindings'],t.db,members);await dispatchInventoryWindowNotices({DB:t.db} as Env['Bindings'],t.db,members);
 expect(send).toHaveBeenCalledTimes(1);expect(t.raw.prepare("SELECT failure_reason,attempts FROM rt_inventory_window_outbox WHERE id='box-retry'").get()).toEqual({failure_reason:'delivery_unavailable',attempts:1});
 vi.setSystemTime(new Date('2030-05-01T00:06:00Z'));send.mockResolvedValue(true);await dispatchInventoryWindowNotices({DB:t.db} as Env['Bindings'],t.db,members);
 expect(send).toHaveBeenCalledTimes(2);expect(send.mock.calls.map(c=>c[1].retryKey)).toEqual(['retry-retry','retry-retry']);
 }finally{send.mockResolvedValue(true)}
});

vi.mock('./restaurant-staff-notice-mail.js',()=>({sendRestaurantStaffNotice:async(env:{DB:D1Database},input:{membershipId:string;noticeId:string;accountId:string;retryKey:string;text:string})=>{
 const member=await env.DB.prepare('SELECT line_uid FROM rt_memberships WHERE id=?').bind(input.membershipId).first<{line_uid:string|null}>();
 await env.DB.prepare("INSERT OR IGNORE INTO notifications(id,event_type,title,body,channel,status,line_account_id,category,created_at) VALUES(?,'fixture','試験',?,'dashboard','sent',?,'info',datetime('now'))").bind(input.noticeId,input.text,input.accountId).run();
 if(!member?.line_uid)return false;
 const sendAutomaticBookingLine=staffMail;
 return staffMail(env as never,{accountId:input.accountId,to:member.line_uid,text:input.text,retryKey:input.retryKey,featureId:'restaurant_test'});
}}));
