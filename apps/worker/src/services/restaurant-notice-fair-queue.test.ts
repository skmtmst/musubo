import {seedRestaurantStaffMailFixture} from '../test-utils/restaurant-staff-mail-fixture.js';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {dispatchRestaurantInventoryNotices,processRestaurantInventoryRuleQueue} from './restaurant-inventory-rules.js';
import {dispatchWaitlistInvites} from '../features/booking/booking-waitlist.js';
import {prepareRestaurantConfirmation,processRestaurantConfirmationDeliveries} from './restaurant-confirmation-delivery.js';
import {featureJobCanRun} from './feature-enforcement.js';
import {readFollowupEngineSnapshot} from './restaurant-followup-engine-approval.js';
import {isRestaurantFollowupSending} from './restaurant-followup-enabled.js';
import type {Env} from '../worker-env.js';
const mocks=vi.hoisted(()=>({staffSend:vi.fn(async(_env:unknown,input:{accountId:string;[key:string]:unknown})=>input.accountId!=='bad'),send:vi.fn(async(_env:unknown,input:{accountId:string;[key:string]:unknown})=>input.accountId!=='bad')}));
vi.mock('../features/booking/booking-automatic-line.js',()=>({sendAutomaticBookingLine:mocks.send}));
vi.mock('./restaurant-events.js',()=>({processRestaurantEvents:vi.fn(async()=>({processed:0}))}));
vi.mock('../features/scenarios/scenario-source-jobs/index.js',()=>({processScenarioSourceJobs:vi.fn(async()=>({processed:0}))}));
vi.mock('../features/booking/booking-notice-template.js',()=>({bookingNoticeMessages:vi.fn(async()=>null)}));
vi.mock('./feature-enforcement.js',async importOriginal=>({...await importOriginal<typeof import('./feature-enforcement.js')>(),featureJobCanRun:vi.fn(async()=>true)}));
let t:SqliteD1;const start='2030-05-10T03:00:00.000Z',end='2030-05-10T04:00:00.000Z';
const uid=(n:number)=>'U'+n.toString(16).padStart(32,'0');
const env=()=>({DB:t.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings']);
beforeEach(()=>{vi.mocked(featureJobCanRun).mockResolvedValue(true);mocks.send.mockImplementation(async(_env,input)=>input.accountId!=='bad');vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2030-05-01T00:00:00Z'));t=createTestD1({now:()=>new Date()});seedRestaurantStaffMailFixture(t);mocks.send.mockClear();mocks.staffSend.mockReset();mocks.staffSend.mockImplementation(async(_env,input)=>input.accountId!=='bad');vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error('real_network_disabled')}));
 t.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','a','試験','fixture','fixture');INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','試験');INSERT INTO rt_media(id,code,name,parser_key) VALUES('media','hotpepper','試験媒体','fixture')");store('s','a');t.raw.exec("UPDATE line_accounts SET liff_id='test-liff'");
});
afterEach(()=>{vi.restoreAllMocks();t.raw.close();vi.useRealTimers();vi.unstubAllGlobals()});
function store(id:string,account:string){t.raw.prepare("INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone) VALUES(?,'org','試験',?,?,'Asia/Tokyo')").run(id,id,account);t.raw.prepare("INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES(?,?,'1','卓','table',4)").run('table-'+id,id);t.raw.prepare("INSERT INTO rt_inventory_rules(store_id,threshold,notify,stop_line,stop_same_day) VALUES(?,0,1,0,0)").run(id);t.raw.prepare("INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES(?,'media',1)").run(id);}
function member(id:string,line:string|null,role='store_manager',store='s'){t.raw.prepare("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,line_uid) VALUES(?,'org',?,'担当',?,'active',?)").run(id,store,role,line)}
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
async function sweep(kind:keyof typeof boxes){if(kind==='inventory')await dispatchRestaurantInventoryNotices(env());else await processRestaurantInventoryRuleQueue(env())}
it.each(['inventory','direct','closure'] as const)('%s: 未連携の古い100行があっても次の通知を止めず、後から連携すれば1通だけ届く',async kind=>{
 task(kind);for(let i=0;i<100;i++){member('old-'+i,null);pending(kind,'old-'+i,'old-'+i)}member('ready',uid(999));pending(kind,'ready','ready');t.raw.exec('DELETE FROM rt_inventory_rule_queue');
 await sweep(kind);await sweep(kind);expect(mocks.staffSend).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({to:uid(999)}));vi.setSystemTime(new Date('2030-05-01T00:02:00Z'));await sweep(kind);
 expect(mocks.staffSend).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({to:uid(999),retryKey:'retry-ready'}));
 expect(t.raw.prepare(`SELECT COUNT(*) n FROM ${boxes[kind]} WHERE sent_at IS NULL AND membership_id LIKE 'old-%'`).get()).toEqual({n:100});
 t.raw.prepare("UPDATE rt_memberships SET line_uid=? WHERE id='old-0'").run(uid(1000));vi.setSystemTime(new Date('2030-05-01T00:06:00Z'));await sweep(kind);await sweep(kind);
 expect(mocks.staffSend.mock.calls.filter(c=>(c[1] as unknown as {to:string}).to===uid(1000))).toHaveLength(1);
});
it('キャンセル待ち: フォロー待ち100行があっても別の新しい案内が出る',async()=>{
 t.raw.exec("INSERT INTO automation_definitions(id,line_account_id,name,status) VALUES('auto','a','案内','active')");
 t.raw.prepare("INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,action_config) VALUES('v','auto',1,'published','restaurant.waitlist.invited',?)").run(JSON.stringify([{id:'message-1',type:'send_message',params:{content:'案内'},onFailure:'stop'}]));
 t.raw.exec("UPDATE automation_definitions SET current_published_version_id='v' WHERE id='auto'");
 const snapshot=await readFollowupEngineSnapshot(t.db,{engine:'automation',targetId:'auto',lineAccountId:'a',storeId:'s'});
 t.raw.prepare("INSERT INTO rt_approval_requests(id,organization_id,store_id,kind,title,status,payload_json) VALUES('approval','org','s','line_message','開始','approved',?)").run(JSON.stringify({operation:'start_restaurant_followup_engines',lineAccountId:'a',targets:[{trigger:'waitlist_invited',engine:'automation',targetId:'auto',versionId:'v',contentHash:snapshot!.contentHash}]}));
 t.raw.prepare("INSERT INTO rt_store_followup_targets(store_id,trigger,engine,automation_id,enabled,sending_status,approved_version_id,approved_content_hash,approval_id) VALUES('s','waitlist_invited','automation','auto',1,'active','v',?,'approval')").run(snapshot!.contentHash);
 expect(await isRestaurantFollowupSending(t.db,'s','waitlist_invited')).toBe(true);
 for(let i=0;i<=100;i++){
 const id=i===100?'zz-ready':'old-wait-'+String(i).padStart(3,'0');const user=uid(i);t.raw.prepare("INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES(?,'a',?,'試験')").run('friend-'+i,user);
 t.raw.prepare("INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,line_uid,identity_key,status,invited_at,hold_expires_at,notification_retry_key,created_at) VALUES(?,'s',?,?,1,'試験',?,?,'invited','2030-05-01T00:00:00Z','2030-05-01T01:00:00Z',?,'2029-01-01T00:00:00Z')").run(id,start,end,user,user,'invite-'+i);
 if(i<100){t.raw.prepare("INSERT INTO rt_reservation_events(id,store_id,event_type,reservation_version,occurred_at,request_id,line_account_id,payload_json) VALUES(?,'s','restaurant.waitlist.invited',1,'2030-05-01T00:00:00Z',?,'a',?)").run('event-'+i,'invite-'+i,JSON.stringify({waitlistId:id}));t.raw.prepare("INSERT OR REPLACE INTO rt_reservation_event_receipts(event_id,consumer_key,status) VALUES(?,'followup','pending')").run('event-'+i)}
 }
 const {processBookingWaitlists}=await import('./waitlist-tick.js');
 for(const minute of [0,2,4,6]){vi.setSystemTime(new Date(Date.parse('2030-05-01T00:00:00Z')+minute*60000));await Promise.all([processBookingWaitlists(env()),processBookingWaitlists(env())])}
 expect(mocks.send).toHaveBeenCalledTimes(1);
 expect(mocks.send).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({to:uid(100),retryKey:'invite-100'}));
 expect(t.raw.prepare("SELECT COUNT(*) n FROM rt_seat_waitlist WHERE id LIKE 'old-wait-%' AND notified_at IS NULL AND notification_claim_until IS NULL AND last_processed_at IS NOT NULL").get()).toEqual({n:100});
});
it('予約確認: 古い送信不能50行は再試行待ちへ退避し、次の回収で新しい確認が1通届く',async()=>{
 t.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('bad','bad','未設定','','fixture')");store('bad-store','bad');t.raw.exec("UPDATE line_accounts SET liff_id='bad-liff' WHERE id='bad'");
 for(const [account,user] of [['bad',uid(1)],['a',uid(2)]])t.raw.prepare("INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES(?,?,?,'試験')").run('friend-'+account,account,user);
 for(let i=0;i<=50;i++){
 const account=i===50?'a':'bad',storeId=i===50?'s':'bad-store',at=new Date(Date.parse(start)+i*86400000).toISOString();
 t.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,status,hold_expires_at,table_id) VALUES(?,?,'line','試験',?,1,?,?,'pending','2030-05-01T01:00:00Z',?)").run('confirm-'+i,storeId,uid(i===50?2:1),at,new Date(Date.parse(at)+3600000).toISOString(),'table-'+storeId);
 const plan=await prepareRestaurantConfirmation(t.db,{accountId:account,storeId,storeName:'試験',timezone:'Asia/Tokyo',reservationId:'confirm-'+i,version:2,startsAt:at,guestCount:1,to:uid(i===50?2:1)});
 await t.db.batch([t.db.prepare("UPDATE rt_reservations SET status='confirmed',customer_version=2 WHERE id=?").bind('confirm-'+i),plan]);
 }
 await processRestaurantConfirmationDeliveries(env());vi.setSystemTime(new Date('2030-05-01T00:02:00Z'));await processRestaurantConfirmationDeliveries(env());
 expect(mocks.send).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({accountId:'a',to:uid(2)}),expect.any(Function));
 await processRestaurantConfirmationDeliveries(env());expect(mocks.send.mock.calls.filter(c=>c[1].accountId==='a')).toHaveLength(1);
});
it('通常のキャンセル待ち: 送れない店の100行を毎回拾い直して別の店を止めない',async()=>{
 t.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('bad','bad','未設定','','fixture')");
 for(const account of ['bad','a']){
 t.raw.prepare("INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES(?,?,'試験',60,0)").run('menu-'+account,account);
 t.raw.prepare("INSERT INTO staff(id,line_account_id,name,display_name) VALUES(?,?,'試験','試験')").run('person-'+account,account);
 }
 for(let i=0;i<=100;i++){
 const account=i===100?'a':'bad';t.raw.prepare("INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES(?,?,?,'試験')").run('friend-person-'+i,account,uid(i));
 t.raw.prepare("INSERT INTO booking_waitlist(id,line_account_id,staff_id,menu_id,starts_at,friend_id,identity_key,status,hold_expires_at,notification_retry_key) VALUES(?,?,?,?,?,?,?,'invited','2030-05-01T01:00:00Z',?)").run('person-wait-'+i,account,'person-'+account,'menu-'+account,new Date(Date.parse(start)+i*3600000).toISOString(),'friend-person-'+i,'friend:friend-person-'+i,'person-invite-'+i);
 }
 await dispatchWaitlistInvites(env());vi.setSystemTime(new Date('2030-05-01T00:02:00Z'));await dispatchWaitlistInvites(env());
 expect(mocks.send).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({accountId:'a',to:uid(100),retryKey:'person-invite-100'}));
});

it.each(['inventory','direct','closure'] as const)('%s: 当日の担当でなくなった100行は再試行へ回し、未送信の行を消さない',async kind=>{
 task(kind);for(let i=0;i<100;i++){member('old-'+i,uid(i),'staff');pending(kind,'old-'+i,'old-'+i)}member('ready',uid(999));pending(kind,'ready','ready');t.raw.exec('DELETE FROM rt_inventory_rule_queue');
 await sweep(kind);vi.setSystemTime(new Date('2030-05-01T00:06:00Z'));await sweep(kind);
 expect(mocks.staffSend.mock.calls.filter(c=>(c[1] as unknown as {to:string}).to===uid(999))).toHaveLength(1);
 expect(t.raw.prepare(`SELECT COUNT(*) n FROM ${boxes[kind]} WHERE sent_at IS NULL AND membership_id LIKE 'old-%'`).get()).toEqual({n:100});
 expect(t.raw.prepare(`SELECT lease_until FROM ${boxes[kind]} WHERE id='old-0'`).get()).toEqual({lease_until:expect.any(String)});
});
it('実枠: 100店それぞれに未送信の残りがあっても、未回収の別店を次の回収で扱う',async()=>{
 for(let i=0;i<=100;i++){
 const id=i===100?'zz-ready':'old-'+String(i).padStart(3,'0');t.raw.prepare("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES(?,?,'試験','fixture','fixture')").run(id,id);store(id,id);
 const slot='slot-'+id,taskId='task-'+id;t.raw.prepare("INSERT INTO rt_inventory_slots(id,store_id,starts_at,slot_minutes,total_capacity,line_capacity) VALUES(?,?,?,30,4,4)").run(slot,id,start);
 t.raw.prepare("INSERT INTO rt_channel_close_tasks(id,store_id,slot_id,channel,status,reason,remaining_seats) VALUES(?,?,?,'hotpepper','close','full',0)").run(taskId,id,slot);
 for(let n=0;n<(i===100?1:2);n++){
 const m=id+'-'+n;member(m,uid(i*2+n),i===100?'store_manager':'staff',id);
 t.raw.prepare("INSERT INTO rt_inventory_notification_outbox(id,task_id,generation,membership_id,retry_key) VALUES(?,?,1,?,?)").run('box-'+m,taskId,m,'retry-'+m);
 }
 }
 t.raw.exec('DELETE FROM rt_inventory_rule_queue');await dispatchRestaurantInventoryNotices(env());vi.setSystemTime(new Date('2030-05-01T00:06:00Z'));await dispatchRestaurantInventoryNotices(env());
 expect(mocks.staffSend).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({to:uid(200)}));
 expect(t.raw.prepare("SELECT COUNT(*) n FROM account_settings WHERE key LIKE 'queue.notice.inventory.%'").get()).toEqual({n:101});
 expect(t.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_rule_queue').get()).toEqual({n:0});
});
it('予約ごと: 未連携100店のお知らせを残しても次の回収でメールを送る',async()=>{
 for(let i=0;i<=100;i++){
 const id=i===100?'zz-ready':'old-'+String(i).padStart(3,'0');t.raw.prepare("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES(?,?,'試験','fixture','fixture')").run(id,id);store(id,id);const m='member-'+id;member(m,i===100?uid(999):null,'store_manager',id);
 t.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,table_id) VALUES(?,?,'manual','試験',1,?,?,'confirmed',?)").run('r-'+id,id,start,end,'table-'+id);
 t.raw.prepare("INSERT INTO rt_reservation_close_tasks(id,store_id,reservation_id,channel,starts_at,status) VALUES(?,?,?,'hotpepper',?,'close')").run('task-'+id,id,'r-'+id,start);
 t.raw.prepare("INSERT INTO rt_reservation_close_outbox(id,task_id,generation,membership_id,retry_key) VALUES(?,?,1,?,?)").run('box-'+id,'task-'+id,m,'retry-'+id);
 }
 t.raw.exec('DELETE FROM rt_inventory_rule_queue');await processRestaurantInventoryRuleQueue(env());await processRestaurantInventoryRuleQueue(env());
 expect(mocks.staffSend).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({to:uid(999),retryKey:'retry-zz-ready'}));
});
it.each(['window','slot'] as const)('予約ごと: %s の満席作業が優先される100店は店候補から除く',async kind=>{
 for(let i=0;i<=100;i++){
  const id=i===100?'zz-ready':'old-'+String(i).padStart(3,'0');
  t.raw.prepare("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES(?,?,'試験','fixture','fixture')").run(id,id);store(id,id);
  const m='member-'+id;member(m,uid(i),'store_manager',id);
  t.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,table_id) VALUES(?,?,'manual','試験',1,?,?,'confirmed',?)").run('r-'+id,id,start,end,'table-'+id);
  t.raw.prepare("INSERT INTO rt_reservation_close_tasks(id,store_id,reservation_id,channel,starts_at,status) VALUES(?,?,?,'hotpepper',?,'close')").run('task-'+id,id,'r-'+id,start);
  t.raw.prepare("INSERT INTO rt_reservation_close_outbox(id,task_id,generation,membership_id,retry_key) VALUES(?,?,1,?,?)").run('box-'+id,'task-'+id,m,'retry-'+id);
  if(i===100)continue;
  if(kind==='window')t.raw.prepare("INSERT INTO rt_inventory_window_tasks(id,store_id,window_key,starts_at,ends_at,channel,status,reason,remaining_seats) VALUES(?,?,?,?,?,'hotpepper','done','full',0)").run('window-'+id,id,id,start,end);
  else {
   t.raw.prepare("INSERT INTO rt_inventory_slots(id,store_id,starts_at,slot_minutes,total_capacity,line_capacity) VALUES(?,?,?,30,4,4)").run('slot-'+id,id,start);
   t.raw.prepare("INSERT INTO rt_channel_close_tasks(id,store_id,slot_id,channel,status,reason,remaining_seats) VALUES(?,?,?,'hotpepper','done','full',0)").run('slot-task-'+id,id,'slot-'+id);
  }
 }
 t.raw.exec('DELETE FROM rt_inventory_rule_queue');await processRestaurantInventoryRuleQueue(env());
 expect(mocks.staffSend).toHaveBeenCalledTimes(1);
 expect(mocks.staffSend).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({to:uid(100),retryKey:'retry-zz-ready'}));
 expect(t.raw.prepare("SELECT COUNT(*) n FROM rt_reservation_close_outbox WHERE sent_at IS NULL").get()).toEqual({n:100});
});
it.each(['both','outbox'] as const)('新しい表が無い場合も実枠の担当者通知を回収する: %s',async missing=>{
 task('inventory');member('ready',uid(999));pending('inventory','ready','ready');
 t.raw.prepare("INSERT INTO rt_inventory_window_tasks(id,store_id,window_key,starts_at,ends_at,channel,status,reason,remaining_seats) VALUES('window','s','window',?,?,'hotpepper','done','full',0)").run(start,end);
 t.raw.exec('DROP TABLE rt_inventory_window_outbox');
 if(missing==='both')t.raw.exec('DROP TABLE rt_inventory_window_tasks');
 await dispatchRestaurantInventoryNotices(env());await dispatchRestaurantInventoryNotices(env());
 expect(mocks.staffSend).toHaveBeenCalledTimes(1);
 expect(mocks.staffSend).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({to:uid(999),retryKey:'retry-ready'}));
});
it('フォロー待ちの回収記録は、フォローの送信用の借りや招待内容を変えない',async()=>{
 const {noteManagedWaitlistInspection}=await import('../features/booking/booking-waitlist-queue.js');
 t.raw.prepare("INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,line_uid,identity_key,status,hold_expires_at,notification_retry_key) VALUES('managed','s',?,1,'試験',?,'test','invited','2030-05-01T01:00:00Z','retry-managed')").run(start,uid(1));
 const before=t.raw.prepare("SELECT confirmation_revision,notification_claim_until,notification_retry_key,status,hold_expires_at FROM rt_seat_waitlist WHERE id='managed'").get();
 await noteManagedWaitlistInspection(t.db,'managed',new Date().toISOString());
 expect(t.raw.prepare("SELECT confirmation_revision,notification_claim_until,notification_retry_key,status,hold_expires_at FROM rt_seat_waitlist WHERE id='managed'").get()).toEqual(before);
 expect(t.raw.prepare("SELECT last_processed_at FROM rt_seat_waitlist WHERE id='managed'").get()).toEqual({last_processed_at:new Date().toISOString()});
});

it('所属が別の会社へ変わった宛先を上限の前で除き、誤送信も候補詰まりも防ぐ',async()=>{
 task('inventory');t.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('other','other','別の会社','fixture','fixture');INSERT INTO rt_organizations(id,account_id,name) VALUES('other-org','other','別の会社')");
 for(let i=0;i<100;i++){
 t.raw.prepare("INSERT INTO rt_memberships(id,organization_id,staff_name,role,status,line_uid) VALUES(?,'other-org','担当','store_manager','active',?)").run('other-'+i,uid(i));pending('inventory','old-'+i,'other-'+i);
 }
 member('ready',uid(999));pending('inventory','ready','ready');await dispatchRestaurantInventoryNotices(env());
 expect(mocks.staffSend).toHaveBeenCalledTimes(1);expect(mocks.staffSend).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({accountId:'a',to:uid(999)}));
});
it.each(['inventory','direct','closure'] as const)('%s: 並行回収と再回収でも同じ通知を2通にしない',async kind=>{
 task(kind);member('ready',uid(999));pending(kind,'ready','ready');t.raw.exec('DELETE FROM rt_inventory_rule_queue');
 await Promise.all([sweep(kind),sweep(kind)]);await sweep(kind);expect(mocks.staffSend).toHaveBeenCalledTimes(1);
 expect(t.raw.prepare(`SELECT sent_at FROM ${boxes[kind]} WHERE id='ready'`).get()).toEqual({sent_at:expect.any(String)});
});

it.each(['blocked','paused','hidden','feature','operation'] as const)('予約確認: authorizeで%sとなる古い50件を候補に残し続けない',async reason=>{
 const {featureJobCanRun}=await import('./feature-enforcement.js');
 t.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id) VALUES('blocked','blocked','停止側','fixture','fixture','blocked-liff')");store('blocked-store','blocked');
 for(const [account,user] of [['blocked',uid(1)],['a',uid(2)]])t.raw.prepare("INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES(?,?,?,'試験')").run('friend-'+account,account,user);
 for(let i=0;i<=50;i++){
 const account=i===50?'a':'blocked',storeId=i===50?'s':'blocked-store',at=new Date(Date.parse(start)+i*86400000).toISOString();
 t.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,status,hold_expires_at,table_id) VALUES(?,?,'line','試験',?,1,?,?,'pending','2030-05-01T01:00:00Z',?)").run('blocked-'+i,storeId,uid(i===50?2:1),at,new Date(Date.parse(at)+3600000).toISOString(),'table-'+storeId);
 const plan=await prepareRestaurantConfirmation(t.db,{accountId:account,storeId,storeName:'試験',timezone:'Asia/Tokyo',reservationId:'blocked-'+i,version:2,startsAt:at,guestCount:1,to:uid(i===50?2:1)});
 await t.db.batch([t.db.prepare("UPDATE rt_reservations SET status='confirmed',customer_version=2 WHERE id=?").bind('blocked-'+i),plan]);
 }
 if(reason==='blocked')t.raw.exec("UPDATE friends SET is_following=0 WHERE line_account_id='blocked'");
 if(reason==='hidden')t.raw.exec("UPDATE friends SET is_hidden=1 WHERE line_account_id='blocked'");
 if(reason==='paused')t.raw.exec("UPDATE rt_stores SET status='paused' WHERE id='blocked-store'");
 if(reason==='feature')vi.mocked(featureJobCanRun).mockImplementation(async(_db,input)=>input.accountId!=='blocked');
 if(reason==='operation')t.raw.exec("INSERT INTO operation_control_sets(scope_key,line_account_id,states_json,updated_at) VALUES('blocked','blocked','{\"broadcast_dispatch\":\"stopped\"}','2030-05-01')");
 await processRestaurantConfirmationDeliveries(env());vi.setSystemTime(new Date('2030-05-01T00:02:00Z'));await processRestaurantConfirmationDeliveries(env());
 expect(mocks.send.mock.calls.filter(c=>c[1].accountId==='a')).toHaveLength(1);
 expect(mocks.send.mock.calls.filter(c=>c[1].accountId==='blocked')).toHaveLength(0);
 const deferred=t.raw.prepare("SELECT COUNT(*) n FROM workflow_steps WHERE process_kind='booking_line_delivery' AND scope_id='line:blocked' AND next_attempt_at IS NOT NULL").get();
 expect(deferred).toEqual({n:reason==='feature'||reason==='operation'?50:0});
 t.raw.exec("UPDATE friends SET is_following=1,is_hidden=0;UPDATE rt_stores SET status='active';DELETE FROM operation_control_sets");vi.mocked(featureJobCanRun).mockResolvedValue(true);
 vi.setSystemTime(new Date('2030-05-01T00:10:00Z'));
 await Promise.all([processRestaurantConfirmationDeliveries(env()),processRestaurantConfirmationDeliveries(env())]);await processRestaurantConfirmationDeliveries(env());
 expect(mocks.send.mock.calls.filter(c=>c[1].accountId==='blocked')).toHaveLength(50);
 expect(mocks.send.mock.calls.filter(c=>c[1].accountId==='a')).toHaveLength(1);
});
it('通常待ち: cronで同じ枠の100件が送信失敗しても101件目を送る',async()=>{
 t.raw.exec("INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('menu','a','試験',60,0);INSERT INTO staff(id,line_account_id,name,display_name) VALUES('staff','a','試験','試験')");
 for(let i=0;i<=100;i++){
 t.raw.prepare("INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES(?,'a',?,'試験')").run('friend-cron-'+i,uid(i));
 t.raw.prepare("INSERT INTO booking_waitlist(id,line_account_id,staff_id,menu_id,starts_at,friend_id,identity_key,status,hold_expires_at,notification_retry_key,created_at) VALUES(?,'a','staff','menu',?,?,?,'invited','2030-05-01T01:00:00Z',?,'2029-01-01T00:00:00Z')").run(i===100?'zz-ready':'old-'+String(i).padStart(3,'0'),start,'friend-cron-'+i,'cron-'+i,'cron-'+i);
 }
 mocks.send.mockImplementation(async(_e,input)=>'to' in input&&input.to===uid(100));
 const {processBookingWaitlists}=await import('./waitlist-tick.js');
 for(const minute of [0,2,4,6]){vi.setSystemTime(new Date(Date.parse('2030-05-01T00:00:00Z')+minute*60000));await Promise.all([processBookingWaitlists(env()),processBookingWaitlists(env())])}
 expect(mocks.send.mock.calls.filter(c=>'to' in c[1]&&c[1].to===uid(100))).toHaveLength(1);
});
it.each(['inventory','direct','closure'] as const)('%s: 停止店では送らず、再開したら同じ記録で1通送る',async kind=>{
 task(kind);member('ready',uid(999));pending(kind,'ready','ready');t.raw.exec("UPDATE rt_stores SET status='paused' WHERE id='s';DELETE FROM rt_inventory_rule_queue");
 await sweep(kind);expect(mocks.staffSend).not.toHaveBeenCalled();expect(t.raw.prepare(`SELECT sent_at FROM ${boxes[kind]}`).get()).toEqual({sent_at:null});
 t.raw.exec("UPDATE rt_stores SET status='active' WHERE id='s';DELETE FROM rt_inventory_rule_queue");await sweep(kind);await sweep(kind);expect(mocks.staffSend).toHaveBeenCalledTimes(1);
});
it('通常待ち: 未連携の行は上限前に外し、連携後は同じ再送キーで送る',async()=>{
 t.raw.exec("INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('menu','a','試験',60,0);INSERT INTO staff(id,line_account_id,name,display_name) VALUES('staff','a','試験','試験')");
 for(let i=0;i<=1;i++){
 t.raw.prepare("INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES(?,'a',?,'試験')").run('missing-'+i,i===1?uid(100):'');
 t.raw.prepare("INSERT INTO booking_waitlist(id,line_account_id,staff_id,menu_id,starts_at,friend_id,identity_key,status,hold_expires_at,notification_retry_key) VALUES(?,'a','staff','menu',?,?,?,'invited','2030-05-01T01:00:00Z',?)").run(i===1?'zz-ready':'old-'+String(i).padStart(3,'0'),start,'missing-'+i,'missing-'+i,'missing-'+i);
 }
 await dispatchWaitlistInvites(env());expect(mocks.send).toHaveBeenCalledTimes(1);
 t.raw.prepare("UPDATE friends SET line_user_id=? WHERE id='missing-0'").run(uid(999));await dispatchWaitlistInvites(env());await dispatchWaitlistInvites(env());expect(mocks.send).toHaveBeenCalledTimes(2);
});

it('店の設定コピーは通知の順番を複製せず、普通の設定を複製する',async()=>{
 const {copyLineAccountSettings}=await import('./account-copy.js');
 t.raw.exec("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('cursor','a','queue.notice.inventory.s','9999999999999999'),('setting','a','sidebar.order','[]')");
 await copyLineAccountSettings(t.db,'a','target',['accountSettings']);
 expect(t.raw.prepare("SELECT key FROM account_settings WHERE line_account_id='target' ORDER BY key").all()).toEqual([{key:'sidebar.order'}]);
});
it.each(['inventory','direct'] as const)('%s: 順番の保存が失敗しても送信と後続の休業通知を続ける',async kind=>{
 task(kind);member('ready',uid(999));pending(kind,'ready','ready');if(kind==='direct'){task('closure');pending('closure','ready','ready')}
 t.raw.exec('DELETE FROM rt_inventory_rule_queue');const prepare=t.db.prepare.bind(t.db);
 vi.spyOn(t.db,'prepare').mockImplementation(sql=>{if(sql.includes('FROM json_each(?) WHERE 1'))throw new Error('synthetic cursor storage error');return prepare(sql)});
 await Promise.all([sweep(kind),sweep(kind)]);await sweep(kind);expect(mocks.staffSend).toHaveBeenCalledTimes(kind==='direct'?2:1);
});
it('順番に未来値や非数値が残っていても読み順から直し、保存で現在時刻へ戻す',async()=>{
 const {noteNoticeQueueScopes,noticeQueueOrderSql}=await import('./notice-queue-cursor.js');
 for(const [id,value] of [['future','9999999999999999'],['broken','not-a-number']])t.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES(?,'a',?,?)").run(id,'queue.notice.inventory.'+id,value);
 const order=noticeQueueOrderSql('scope','created','scope');
 const rows=t.raw.prepare(`WITH items(scope,created) AS(VALUES('future',1),('broken',1),('valid',1)) SELECT scope FROM items LEFT JOIN account_settings queue_cursor ON key='queue.notice.inventory.'||scope ${order}`).all();
 expect(rows).toEqual([{scope:'broken'},{scope:'future'},{scope:'valid'}]);
 await noteNoticeQueueScopes(t.db,'inventory',[{accountId:'a',scopeId:'future'},{accountId:'a',scopeId:'broken'}]);
 expect(t.raw.prepare("SELECT DISTINCT value FROM account_settings WHERE key LIKE 'queue.notice.inventory.%'").all()).toEqual([{value:String(Date.now())}]);
});
it.each(['confirmation','waitlist'] as const)('%s: 順番の保存失敗でも既存の送り方だけで1通送る',async kind=>{
 t.raw.prepare("INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES('friend','a',?,'試験')").run(uid(999));
 if(kind==='waitlist'){
 t.raw.exec("INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('menu','a','試験',60,0);INSERT INTO staff(id,line_account_id,name,display_name) VALUES('staff','a','試験','試験')");
 t.raw.prepare("INSERT INTO booking_waitlist(id,line_account_id,staff_id,menu_id,starts_at,friend_id,identity_key,status,hold_expires_at,notification_retry_key) VALUES('ready','a','staff','menu',?,'friend','friend','invited','2030-05-01T01:00:00Z','retry')").run(start);
 }else{
 t.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,status,table_id) VALUES('ready','s','line','試験',?,1,?,?,'confirmed','table-s')").run(uid(999),start,end);
 const plan=await prepareRestaurantConfirmation(t.db,{accountId:'a',storeId:'s',storeName:'試験',timezone:'Asia/Tokyo',reservationId:'ready',version:1,startsAt:start,guestCount:1,to:uid(999)});await plan.run();
 }
 const prepare=t.db.prepare.bind(t.db),{logger}=await import('@line-crm/shared/server');const warning=vi.spyOn(logger,'warn');
 vi.spyOn(t.db,'prepare').mockImplementation(sql=>{if(sql.includes('FROM json_each(?) WHERE 1'))throw new Error('synthetic cursor storage error');return prepare(sql)});
 const collect=()=>kind==='confirmation'?processRestaurantConfirmationDeliveries(env()):dispatchWaitlistInvites(env());
 await Promise.all([collect(),collect()]);await collect();expect(mocks.send).toHaveBeenCalledTimes(1);
 expect(warning).toHaveBeenCalledWith(expect.stringContaining('cursor_write_failed'),{failedCount:1});warning.mockRestore();
});
it('通常待ち: 作成の新しさより、通知がまだ未試行であることを優先する',async()=>{
 const {waitlistQueueOrderSql}=await import('../features/booking/booking-waitlist-queue.js');
 t.raw.exec("INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('menu','a','試験',60,0);INSERT INTO staff(id,line_account_id,name,display_name) VALUES('staff','a','試験','試験')");
 for(const [id,created,processed] of [['old','2029-01-01','2030-05-01T00:00:00Z'],['new','2030-05-01T00:01:00Z',null]]){
 t.raw.prepare("INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES(?,'a',?,'試験')").run(id,id);
 t.raw.prepare("INSERT INTO booking_waitlist(id,line_account_id,staff_id,menu_id,starts_at,friend_id,identity_key,status,hold_expires_at,notification_retry_key,created_at,last_processed_at) VALUES(?,'a','staff','menu',?,?,?,'invited','2030-05-01T01:00:00Z',?,?,?)").run(id,start,id,id,id,created,processed);
 }
 expect(t.raw.prepare(`SELECT id FROM booking_waitlist w ${waitlistQueueOrderSql('w.line_account_id',true)} LIMIT 1`).get()).toEqual({id:'new'});
});

vi.mock('./restaurant-staff-notice-mail.js',()=>({sendRestaurantStaffNotice:async(env:{DB:D1Database},input:{membershipId:string;noticeId:string;accountId:string;retryKey:string;text:string})=>{
 const member=await env.DB.prepare('SELECT line_uid FROM rt_memberships WHERE id=?').bind(input.membershipId).first<{line_uid:string|null}>();
 await env.DB.prepare("INSERT OR IGNORE INTO notifications(id,event_type,title,body,channel,status,line_account_id,category,created_at) VALUES(?,'fixture','試験',?,'dashboard','sent',?,'info',datetime('now'))").bind(input.noticeId,input.text,input.accountId).run();
 if(!member?.line_uid)return false;
 return mocks.staffSend(env as never,{accountId:input.accountId,to:member.line_uid,text:input.text,retryKey:input.retryKey,featureId:'restaurant_test'});
}}));
