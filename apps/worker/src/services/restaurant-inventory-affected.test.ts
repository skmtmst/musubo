import {seedRestaurantStaffMailFixture} from '../test-utils/restaurant-staff-mail-fixture.js';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {saveRestaurantInventoryRules} from '@line-crm/db';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {reconcileRestaurantInventory,dispatchRestaurantInventoryNotices} from './restaurant-inventory-rules.js';

import type {Env} from '../worker-env.js';
const staffMail=vi.hoisted(()=>vi.fn(async(_env:unknown,_input:{accountId:string;to:string;retryKey:string;[key:string]:unknown})=>false));
let fixture:SqliteD1;
const env=()=>({DB:fixture.db} as Env['Bindings']);
beforeEach(async()=>{
 fixture=createTestD1();seedRestaurantStaffMailFixture(fixture,'account');
 fixture.raw.exec(`INSERT INTO rt_organizations(id,account_id,name) VALUES('org','account','見本');
  INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','見本店','test','account');
  INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('table','store','t','卓','table',4);
  INSERT INTO rt_media(id,code,name,parser_key) VALUES('media','sample','見本媒体','test');
  INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('store','media',1);
  INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,line_uid) VALUES('manager','org','store','見本担当','store_manager','synthetic-uid');
  INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,line_capacity,same_day_capacity) VALUES
   ('affected','store','2099-06-01T10:00:00Z',4,2,1),('unrelated','store','2099-06-02T10:00:00Z',4,2,1);`);
 await saveRestaurantInventoryRules(fixture.db,{storeId:'store',threshold:1,stopLine:true,stopSameDay:true,notify:true,expectedVersion:0});
 fixture.raw.exec(`INSERT INTO rt_channel_close_tasks(id,store_id,slot_id,channel,status,reason,remaining_seats)
  VALUES('existing','store','unrelated','sample','done','limited',77);
  DELETE FROM rt_inventory_rule_queue;DELETE FROM rt_inventory_rule_source_events;`);
});
afterEach(()=>{fixture.raw.close();vi.restoreAllMocks();});
function reserve(){fixture.raw.exec(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status)
 VALUES('booking','store','manual','見本の予約',2,'2099-06-01T10:00:00Z','2099-06-01T11:00:00Z','table','confirmed')`);}

it('予約1回の変更は影響枠だけ照合し、無関係のタスクの状態・数・世代を触らない',async()=>{
 reserve();const before=fixture.raw.prepare("SELECT * FROM rt_channel_close_tasks WHERE id='existing'").get();
 await reconcileRestaurantInventory(env(),'store','booking');
 expect(fixture.raw.prepare("SELECT * FROM rt_channel_close_tasks WHERE id='existing'").get()).toEqual(before);
 expect(fixture.raw.prepare("SELECT status,remaining_seats FROM rt_channel_close_tasks WHERE slot_id='affected'").get()).toEqual({status:'close',remaining_seats:0});
 expect(fixture.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_rule_queue').get()).toEqual({n:0});
});

it('卓・設定の変更と予約変更が混ざったキューは全範囲を照合し、最後の予約だけに狭めない',async()=>{
 fixture.raw.exec("UPDATE rt_tables SET label='変更した卓' WHERE id='table'");reserve();
 await reconcileRestaurantInventory(env(),'store','booking');
 expect(fixture.raw.prepare("SELECT status FROM rt_channel_close_tasks WHERE id='existing'").get()).toEqual({status:'reopen'});
});

it('タスクの保存失敗では起点を残し、再実行しても通知を二重にせず、失敗した送信を同じキーで再試行する',async()=>{
 reserve();const batch=fixture.db.batch.bind(fixture.db);let fail=true;
 vi.spyOn(fixture.db,'batch').mockImplementation(async statements=>{if(fail){fail=false;throw new Error('synthetic transient failure');}return batch(statements);});
 await expect(reconcileRestaurantInventory(env(),'store','booking')).rejects.toThrow('synthetic transient failure');
 expect(fixture.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_rule_queue').get()).toEqual({n:1});
 expect(fixture.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_rule_source_events').get()).toEqual({n:1});
 await reconcileRestaurantInventory(env(),'store','booking');
 const outbox=fixture.raw.prepare('SELECT id,retry_key,sent_at FROM rt_inventory_notification_outbox').all() as Array<{id:string;retry_key:string;sent_at:string|null}>;
 expect(outbox).toHaveLength(1);expect(outbox[0]).toMatchObject({sent_at:null});
 const firstKey=vi.mocked(staffMail).mock.calls.at(-1)?.[1].retryKey;
 fixture.raw.exec("UPDATE rt_inventory_notification_outbox SET lease_until=NULL");
 vi.mocked(staffMail).mockResolvedValueOnce(true);
 await dispatchRestaurantInventoryNotices(env(),'store');
 expect(fixture.raw.prepare('SELECT id,retry_key FROM rt_inventory_notification_outbox').all()).toEqual(outbox.map(({id,retry_key})=>({id,retry_key})));
 expect(vi.mocked(staffMail).mock.calls.at(-1)?.[1].retryKey).toBe(firstKey);
 expect(fixture.raw.prepare('SELECT sent_at FROM rt_inventory_notification_outbox').get()).not.toEqual({sent_at:null});
});

it('在庫枠の照合を絞っても、時刻の過ぎた別の直接予約の再開タスクと通知を失わない',async()=>{
 const starts=new Date(Date.now()-7200000).toISOString(),ends=new Date(Date.now()-3600000).toISOString();
 fixture.raw.prepare(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status)
   VALUES('expired-direct','store','phone','見本の過去予約',1,?,?,'confirmed')`).run(starts,ends);
 fixture.raw.prepare(`INSERT INTO rt_reservation_close_tasks(id,store_id,reservation_id,channel,starts_at,status)
   VALUES('past-task','store','expired-direct','sample',?,'close')`).run(starts);
 fixture.raw.exec('DELETE FROM rt_inventory_rule_queue;DELETE FROM rt_inventory_rule_source_events');reserve();
 await reconcileRestaurantInventory(env(),'store','booking');
 expect(fixture.raw.prepare("SELECT status FROM rt_reservation_close_tasks WHERE id='past-task'").get()).toEqual({status:'reopen'});
 expect(fixture.raw.prepare("SELECT COUNT(*) n FROM rt_reservation_close_outbox WHERE task_id='past-task'").get()).toEqual({n:1});
});

it('キュー照会の応答が遅くても、後から入った予約の起点と未処理世代を消さない',async()=>{
 reserve();const prepare=fixture.db.prepare.bind(fixture.db);let injected=false;
 vi.spyOn(fixture.db,'prepare').mockImplementation(sql=>{
  const statement=prepare(sql);
  if(!sql.startsWith('SELECT generation,cause')&&!sql.startsWith('SELECT MAX(id) AS id'))return statement;
  return {...statement,bind(...args:unknown[]){
   const bound=statement.bind(...args);
   return {...bound,async first(){
    if(sql.startsWith('SELECT generation,cause')){await Promise.resolve();await Promise.resolve();return bound.first();}
    const value=await bound.first();
    if(!injected){injected=true;fixture.raw.exec(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status)
      VALUES('later','store','manual','後から入る見本予約',1,'2099-06-02T10:00:00Z','2099-06-02T11:00:00Z','confirmed')`);}
    return value;
   }} as D1PreparedStatement;
  }} as D1PreparedStatement;
 });
 await reconcileRestaurantInventory(env(),'store','booking');
 expect(injected).toBe(true);
 expect(fixture.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_rule_queue').get()).toEqual({n:1});
 expect((fixture.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_rule_source_events').get() as {n:number}).n).toBeGreaterThan(0);
});

vi.mock('./restaurant-staff-notice-mail.js',()=>({sendRestaurantStaffNotice:async(env:{DB:D1Database},input:{membershipId:string;noticeId:string;accountId:string;retryKey:string;text:string})=>{
 const member=await env.DB.prepare('SELECT line_uid FROM rt_memberships WHERE id=?').bind(input.membershipId).first<{line_uid:string|null}>();
 await env.DB.prepare("INSERT OR IGNORE INTO notifications(id,event_type,title,body,channel,status,line_account_id,category,created_at) VALUES(?,'fixture','試験',?,'dashboard','sent',?,'info',datetime('now'))").bind(input.noticeId,input.text,input.accountId).run();
 if(!member?.line_uid)return false;
 return staffMail(env as never,{accountId:input.accountId,to:member.line_uid,text:input.text,retryKey:input.retryKey});
}}));
