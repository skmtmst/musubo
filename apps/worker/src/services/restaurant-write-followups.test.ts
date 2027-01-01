import type { VisitStampSettings } from '@line-crm/shared';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {seedRestaurantFixture} from '../test-utils/restaurant-fixture.js';
import {countD1Calls} from '../test-utils/d1-call-counter.js';
import {processRestaurantEvents,deliverRestaurantEvent} from './restaurant-events.js';
import {restaurantWriteFollowups} from './restaurant-write-followups.js';
import {sendAutomaticBookingLine} from '../features/booking/booking-automatic-line.js';
vi.mock('../features/booking/booking-automatic-line.js',()=>({sendAutomaticBookingLine:vi.fn(async()=>false)}));
const mail=vi.hoisted(()=>vi.fn(async(_env:unknown,_mail:{to:string;subject:string;body:string})=>undefined));
vi.mock('./operation-notifications.js',async(original)=>({...(await original<typeof import('./operation-notifications.js')>()),sendOperationEmail:mail}));
import {markMailNotSent} from './mail-not-sent.js';
import {seedRestaurantStaffMailFixture} from '../test-utils/restaurant-staff-mail-fixture.js';
import {processVisitStampQueue} from './visit-stamps.js';
import {setRestaurantAttendance} from './restaurant-attendance.js';
import type {RestaurantEvent} from './restaurant-event-types.js';
import type {Env} from '../worker-env.js';

let f:SqliteD1;
const env=()=>({DB:f.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings']);
const from='2099-06-01T10:00:00Z',to='2099-06-01T11:30:00Z';
beforeEach(()=>{
 f=createTestD1();seedRestaurantFixture(f);
 f.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret)
   VALUES('account-1','c1','統括','synthetic','synthetic'),('account-2','c2','見本店','synthetic','synthetic'),('account-3','c3','別店','synthetic','synthetic');
   INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity) VALUES('slot','store-ginza','${from}',4);
   DELETE FROM rt_inventory_rule_queue;DELETE FROM rt_inventory_rule_source_events;`);
});
afterEach(()=>{f.raw.close();vi.restoreAllMocks()});
function reserve(line=false){f.raw.exec(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,line_uid,status)
 VALUES('booking','store-ginza','phone','見本の予約',2,'${from}','${to}','table-ginza',${line?"'UID'":'NULL'},'confirmed')`)}

it('未設定の電話予約は一括完了し、不要なworkflowを作らない。別店舗のキューは消さない',async()=>{
 reserve();f.raw.exec(`INSERT INTO rt_reservation_events(id,store_id,event_type,reservation_version,occurred_at,request_id,payload_json)
   VALUES('other','store-yokohama','restaurant.reservation.created',1,'2099-06-01','other','{}')`);
 const counter=countD1Calls(f.db);f.db=counter.db;
 await processRestaurantEvents(env(),'store-ginza',true);
 expect(counter.count).toBe(1);
 expect(f.raw.prepare("SELECT DISTINCT status FROM rt_reservation_event_receipts r JOIN rt_reservation_events e ON e.id=r.event_id WHERE e.store_id='store-ginza'").all()).toEqual([{status:'succeeded'}]);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM workflow_steps').get()).toEqual({n:0});
 expect(f.raw.prepare("SELECT DISTINCT status FROM rt_reservation_event_receipts WHERE event_id='other'").all()).toEqual([{status:'pending'}]);
});

it('設定を止めても、予約取消の既存リマインダは同期で無効になる',async()=>{
 f.raw.exec(`INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES('friend','account-2','UID','見本');
   INSERT INTO reminders(id,line_account_id,name,trigger_type) VALUES('reminder','account-2','見本','manual');`);
 reserve(true);
 f.raw.exec(`INSERT INTO friend_reminders(id,friend_id,reminder_id,target_date,source_kind,source_id)
   VALUES('enrollment','friend','reminder','${from}','restaurant_reservation','booking');
   UPDATE rt_reservation_event_receipts SET status='succeeded';
   UPDATE rt_reservations SET status='cancelled' WHERE id='booking';`);
 await restaurantWriteFollowups(env(),'store-ginza');
 expect(f.raw.prepare("SELECT status FROM friend_reminders WHERE id='enrollment'").get()).toEqual({status:'cancelled'});
 expect(f.raw.prepare("SELECT reserved_count FROM rt_inventory_slots WHERE id='slot'").get()).toEqual({reserved_count:0});
});

it('副作用の後に失敗したworkflowは、設定なしでも省略せず同じ工程を回収する',async()=>{
 reserve();const event=f.raw.prepare("SELECT * FROM rt_reservation_events WHERE reservation_id='booking'").get() as RestaurantEvent;
 f.raw.exec('CREATE TABLE followup_effect(id TEXT PRIMARY KEY,n INTEGER);INSERT INTO followup_effect VALUES(\'one\',0)');
 let fail=true;
 const consumer=async(db:D1Database)=>{await db.prepare("UPDATE followup_effect SET n=n+1 WHERE id='one'").run();if(fail)throw new Error('synthetic_failure')};
 expect(await deliverRestaurantEvent(f.db,event,'followup',consumer)).toBe(false);
 f.raw.exec("UPDATE rt_reservation_event_receipts SET next_attempt_at=NULL WHERE consumer_key='followup'");
 // Use the same consumer to prove a partially executed run remains replayable.
 const {unusedRestaurantEventReceipts}=await import('./restaurant-event-selection.js');
 await unusedRestaurantEventReceipts(f.db,'store-ginza').run();
 expect(f.raw.prepare("SELECT status FROM rt_reservation_event_receipts WHERE event_id=? AND consumer_key='followup'").get(event.id)).toEqual({status:'failed'});
 fail=false;expect(await deliverRestaurantEvent(f.db,event,'followup',consumer)).toBe(true);
 expect(f.raw.prepare('SELECT n FROM followup_effect').get()).toEqual({n:1});
});

it('来店の押印・取消の差戻しは応答前に反映し、再回収でも二重押印しない',async()=>{
 const stamps=await import('./visit-stamps.js');
 f.raw.exec(`INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES('friend','account-2','UID','見本');
   UPDATE tenants SET feature_packs='["restaurant"]';
   UPDATE line_accounts SET tenant_id='00000000-0000-4000-8000-000000000001' WHERE id='account-2';`);
 // Card creation uses the public settings parser and the same account as the reservation.
 const settings:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10,firstVisitBonus:0,expiryMonths:6,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:"reward",name:"見本特典",stamps:10}]};
 const card=await stamps.saveStampCard(f.db,'00000000-0000-4000-8000-000000000001',{name:'見本カード',active:true,settings,accountIds:['account-2'],expectedVersion:0});
 reserve(true);await setRestaurantAttendance(f.db,'booking','store-ginza',{action:'visited',expectedVersion:1,requestId:'arrive'},null,null);
 await processVisitStampQueue(env(),{visitId:'booking'});
 const before=f.raw.prepare("SELECT SUM(delta) n FROM visit_stamp_entries WHERE visit_key='restaurant:booking'").get();
 expect(before).toEqual({n:1});
 await restaurantWriteFollowups(env(),'store-ginza');
 expect(f.raw.prepare("SELECT SUM(delta) n FROM visit_stamp_entries WHERE visit_key='restaurant:booking'").get()).toEqual(before);
 f.raw.exec("UPDATE rt_reservations SET status='cancelled' WHERE id='booking';UPDATE rt_seat_visit_marks SET undone_at=datetime('now') WHERE reservation_id='booking'");
 await restaurantWriteFollowups(env(),'store-ginza');
 expect(f.raw.prepare("SELECT SUM(delta) n FROM visit_stamp_entries WHERE visit_key='restaurant:booking'").get()).toEqual({n:0});
 expect(card).toBeTruthy();
});


it('待ち人の先頭が入れないときは追い越さず、空いた卓の優先権を同期で確保する',async()=>{
 reserve();f.raw.exec(`INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,identity_key,created_at)
 VALUES('first','store-ginza','${from}','${to}',6,'先頭の見本','first','2026-01-01'),
 ('second','store-ginza','${from}','${to}',2,'次の見本','second','2026-01-02');
 UPDATE rt_reservations SET status='cancelled' WHERE id='booking'`);
 await restaurantWriteFollowups(env(),'store-ginza');
 expect(f.raw.prepare('SELECT id,status FROM rt_seat_waitlist ORDER BY id').all()).toEqual([{id:'first',status:'waiting'},{id:'second',status:'waiting'}]);
 f.raw.exec("UPDATE rt_seat_waitlist SET guest_count=2 WHERE id='first'");
 await restaurantWriteFollowups(env(),'store-ginza');
 expect(f.raw.prepare('SELECT id,status FROM rt_seat_waitlist ORDER BY id').all()).toEqual([{id:'first',status:'invited'},{id:'second',status:'waiting'}]);
 expect(()=>f.raw.exec(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status)
 VALUES('steal','store-ginza','phone','割込み',2,'${from}','${to}','table-ginza','confirmed')`)).toThrow(/table_conflict/);
});

it('満席では時間帯の通知にまとめ、失敗した通知を同じキーで回収する',async()=>{
 seedRestaurantStaffMailFixture(f);mail.mockClear();vi.mocked(sendAutomaticBookingLine).mockClear();
 const refused=new Error('refused');markMailNotSent(refused);mail.mockRejectedValueOnce(refused);
 f.raw.exec(`INSERT INTO rt_media(id,code,name,parser_key) VALUES('medium','sample','見本媒体','test');
   INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('store-ginza','medium',1);
   INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,line_uid) VALUES('manager','org-fixture','store-ginza','見本担当','store_manager','recipient');
   INSERT INTO rt_inventory_rules(store_id,threshold,stop_line,stop_same_day,notify) VALUES('store-ginza',2,1,1,1);`);
 reserve();await restaurantWriteFollowups(env(),'store-ginza','booking');
 expect(f.raw.prepare('SELECT status FROM rt_reservation_close_tasks').all()).toEqual([{status:'close'}]);
 const outbox=f.raw.prepare('SELECT id,retry_key,sent_at FROM rt_inventory_notification_outbox').all() as Array<{id:string;retry_key:string;sent_at:string|null}>;
 // 満席の時間帯を通知するとき、予約ごとのoutboxは増送しない。
 expect(f.raw.prepare('SELECT sent_at FROM rt_reservation_close_outbox').get()).toEqual({sent_at:null});
 expect(outbox).toHaveLength(1);expect(outbox[0]).toMatchObject({sent_at:null});
 const ledger=()=>f.raw.prepare("SELECT idempotency_key,status FROM outbound_send_requests WHERE channel='email'").all() as Array<{idempotency_key:string;status:string}>;
 const before=ledger();
 expect(mail).toHaveBeenCalledTimes(1);expect(before).toEqual([{idempotency_key:expect.any(String),status:'failed'}]);
 f.raw.exec("UPDATE rt_inventory_notification_outbox SET lease_until=NULL;UPDATE rt_reservations SET note='同じ予約の再確認' WHERE id='booking'");
 await restaurantWriteFollowups(env(),'store-ginza');
 expect(mail).toHaveBeenCalledTimes(2);expect(mail.mock.calls.every(([,v])=>v.to==='recipient@example.test')).toBe(true);
 expect(ledger()).toEqual([{idempotency_key:before[0]!.idempotency_key,status:'succeeded'}]);
 expect(sendAutomaticBookingLine).not.toHaveBeenCalled();
 expect(f.raw.prepare('SELECT id,retry_key FROM rt_inventory_notification_outbox').all()).toEqual(outbox.map(({id,retry_key})=>({id,retry_key})));
 expect(f.raw.prepare('SELECT sent_at FROM rt_inventory_notification_outbox').get()).not.toEqual({sent_at:null});
});


function linkTenantMedia(){
 f.raw.exec(`INSERT INTO tenants(id,name) VALUES('other-tenant','別契約先');
   INSERT INTO rt_media(id,tenant_id,code,name,parser_key,accepts_reservations) VALUES
   ('foreign','other-tenant','gourmet_foreign','別契約先専用','test',1);
   INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('store-ginza','foreign',1)`);
}
it('他契約先の媒体だけが古いリンクに残っていても、自店舗の必要な媒体とは数えない',async()=>{
 linkTenantMedia();reserve();
 const {clearUnusedInventoryRuleQueue}=await import('./restaurant-inventory-empty.js');
 expect(await clearUnusedInventoryRuleQueue(f.db,'store-ginza')).toBe(true);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_rule_queue').get()).toEqual({n:0});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM rt_channel_close_tasks').get()).toEqual({n:0});
});
it('まとめた在庫照合でも自契約先の媒体と共通媒体だけへ閉鎖タスクを作る',async()=>{
 linkTenantMedia();f.raw.exec(`INSERT INTO rt_media(id,tenant_id,code,name,parser_key,accepts_reservations) VALUES
   ('owned','00000000-0000-4000-8000-000000000001','gourmet_owned','自契約先専用','test',1),
   ('common',NULL,'common','共通媒体','test',1);
   INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('store-ginza','owned',1),('store-ginza','common',1);
   INSERT INTO rt_inventory_rules(store_id,threshold,stop_line,stop_same_day,notify,version) VALUES('store-ginza',2,1,1,1,1)`);
 reserve();f.raw.exec("UPDATE rt_reservations SET source='manual' WHERE id='booking'");
 await restaurantWriteFollowups(env(),'store-ginza');
 expect(f.raw.prepare('SELECT channel,status FROM rt_channel_close_tasks ORDER BY channel').all()).toEqual([
   {channel:'common',status:'close'},{channel:'gourmet_owned',status:'close'},
 ]);
});
