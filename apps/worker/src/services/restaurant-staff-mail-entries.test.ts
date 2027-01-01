import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {dispatchRestaurantInventoryNotices,processRestaurantInventoryRuleQueue,restaurantResponsibleMembers} from './restaurant-inventory-rules.js';
import {dispatchInventoryWindowNotices} from './restaurant-inventory-window-notices.js';
import type {Env} from '../worker-env.js';
const mail=vi.hoisted(()=>vi.fn());
const lineSend=vi.hoisted(()=>vi.fn());
vi.mock('../features/booking/booking-automatic-line.js',()=>({sendAutomaticBookingLine:lineSend}));
vi.mock('./operation-notifications.js',()=>({sendOperationEmail:mail}));
vi.mock('./feature-enforcement.js',()=>({featureJobCanRun:vi.fn(async()=>true)}));
let t:SqliteD1;const start='2030-05-10T03:00:00.000Z',end='2030-05-10T04:00:00.000Z';
const env=()=>({DB:t.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings']);
beforeEach(()=>{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2030-05-01T00:00:00Z'));t=createTestD1({now:()=>new Date()});lineSend.mockClear();mail.mockReset();mail.mockResolvedValue(undefined);vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error('real_send_forbidden')}));
 t.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','a','試験','fixture','fixture');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','試験');
 INSERT INTO rt_media(id,code,name,parser_key) VALUES('media','hotpepper','試験媒体','fixture');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone) VALUES('s','org','試験','s','a','Asia/Tokyo');
 INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('table-s','s','1','卓','table',4);
 INSERT INTO rt_inventory_rules(store_id,threshold,notify,stop_line,stop_same_day) VALUES('s',0,1,0,0);
 INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('s','media',1);
 INSERT INTO staff_members(id,name,email,email_verified_at,role,api_key) VALUES('staff','担当','staff@example.test','2027-01-01','owner','fixture');
 INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,staff_id) VALUES('member','org','s','担当','store_manager','active','staff');`);
});
afterEach(()=>{expect(lineSend).not.toHaveBeenCalled();t.raw.close();vi.useRealTimers();vi.unstubAllGlobals()});
function task(kind:'inventory'|'direct'|'closure'){
 if(kind==='inventory'){
 t.raw.prepare("INSERT INTO rt_inventory_slots(id,store_id,starts_at,slot_minutes,total_capacity,line_capacity) VALUES('slot','s',?,30,4,4)").run(start);
 t.raw.exec("INSERT INTO rt_channel_close_tasks(id,store_id,slot_id,channel,status,reason,remaining_seats) VALUES('task','s','slot','hotpepper','close','full',0)");
 }else if(kind==='direct'){
 t.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,table_id) VALUES('reservation','s','manual','試験',1,?,?,'confirmed','table-s')").run(start,end);
 t.raw.prepare("INSERT INTO rt_reservation_close_tasks(id,store_id,reservation_id,channel,starts_at,status) VALUES('task','s','reservation','hotpepper',?,'close')").run(start);
 }else{
 t.raw.prepare("INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,kind,periods_json,notify_media) VALUES('closure','s','2030-05-10','2030-05-10',1,'temporary_closed',?,1)").run(JSON.stringify([{startsAt:start,endsAt:end}]));
 t.raw.exec("UPDATE rt_closure_close_tasks SET id='task' WHERE closure_id='closure'");
 }
}
const boxes={inventory:'rt_inventory_notification_outbox',direct:'rt_reservation_close_outbox',closure:'rt_closure_close_outbox'};
function pending(kind:keyof typeof boxes,id:string,membership:string){t.raw.prepare(`INSERT INTO ${boxes[kind]}(id,task_id,generation,membership_id,retry_key) VALUES(?,'task',1,?,?)`).run(id,membership,'retry-'+id)}

const kinds=['inventory','direct','closure','window'] as const;
type Kind=typeof kinds[number];
function seed(kind:Kind,legacy=false){
 if(kind==='window'){
 t.raw.prepare("INSERT INTO rt_inventory_window_tasks(id,store_id,window_key,starts_at,ends_at,channel,status,reason,remaining_seats) VALUES('task','s','window',?,?,'hotpepper','close','full',0)").run(start,end);
 t.raw.exec("INSERT INTO rt_inventory_window_outbox(id,task_id,generation,membership_id,retry_key) VALUES('box','task',1,'member','retry-box')");
 }else{task(kind);pending(kind,'box','member');}
 if(legacy)t.raw.exec(`UPDATE ${kind==='window'?'rt_inventory_window_outbox':boxes[kind]} SET lease_token='old-line',lease_until='2020-01-01'`);
 t.raw.exec('DELETE FROM rt_inventory_rule_queue');
}
async function sweep(kind:Kind){if(kind==='window')await dispatchInventoryWindowNotices(env(),t.db,restaurantResponsibleMembers);else if(kind==='inventory')await dispatchRestaurantInventoryNotices(env());else await processRestaurantInventoryRuleQueue(env());}
it.each(kinds)('%s: メール未確認でも管理画面に残り、確認後に1回だけ送る',async kind=>{
 seed(kind);t.raw.exec('UPDATE staff_members SET email_verified_at=NULL');await sweep(kind);expect(mail).not.toHaveBeenCalled();
 expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:1});
 t.raw.exec("UPDATE staff_members SET email_verified_at='2027-01-01'");vi.setSystemTime(new Date('2030-05-01T00:06:00Z'));
 await sweep(kind);await sweep(kind);expect(mail).toHaveBeenCalledTimes(1);
});
it.each(kinds)('%s: 旧LINEの借り札がある行は2回回収してもメールを送らない',async kind=>{
 seed(kind,true);await sweep(kind);vi.setSystemTime(new Date('2030-05-01T00:06:00Z'));await sweep(kind);expect(mail).not.toHaveBeenCalled();
 expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:1});
});
it.each(kinds)('%s: 過去の作業をメールでも管理画面でもまとめて出さない',async kind=>{
 seed(kind);vi.setSystemTime(new Date('2030-06-01T00:00:00Z'));await sweep(kind);expect(mail).not.toHaveBeenCalled();
 expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:0});
});

it('違う種類の作業が同じIDでも、知らせもメールも互いに消さない',async()=>{
 seed('direct');seed('closure');await sweep('direct');
 expect(mail).toHaveBeenCalledTimes(2);expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:2});
});

it.each(kinds)('%s: メールの結果不明の行は次の回収の候補にも戻さない',async kind=>{
 seed(kind);mail.mockRejectedValue(new Error('unknown response'));await sweep(kind);
 const table=kind==='window'?'rt_inventory_window_outbox':boxes[kind];
 const before=t.raw.prepare(`SELECT lease_token FROM ${table} WHERE id='box'`).get();
 vi.setSystemTime(new Date('2030-05-01T00:06:00Z'));await sweep(kind);
 expect(mail).toHaveBeenCalledTimes(1);expect(t.raw.prepare(`SELECT lease_token FROM ${table} WHERE id='box'`).get()).toEqual(before);
});
