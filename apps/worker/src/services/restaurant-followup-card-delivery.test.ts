import { prepareRestaurantConfirmation, processRestaurantConfirmationDeliveries } from './restaurant-confirmation-delivery.js';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { RESTAURANT_FOLLOWUP_LABELS,RESTAURANT_REVIEW_URL_REQUIRED,buildRestaurantFollowupCard,initialRestaurantFollowupCard,initialRestaurantFollowupParts,type RestaurantFollowupPart,type RestaurantFollowupTrigger } from '@line-crm/shared';
import { publishScenarioVersion } from '@line-crm/db';
import { createTestD1,type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { processAutomationRun,startAutomationRun } from '../features/automations/automation-engine.js';
import { createAutomationActionExecutors } from '../features/automations/automation-action-executors.js';
import { processScenarioSourceJobs } from '../features/scenarios/scenario-source-jobs.js';
import { processFriendFieldReminders } from '../features/friends/friend-field-reminders/index.js';
import { processReminderDeliveries } from './reminder-delivery.js';
import { readLegacyFollowupEditorContents } from './restaurant-followup-editor-content.js';
import { saveRestaurantFollowupStoreDrafts } from './restaurant-followup-engine-draft.js';
import { startRestaurantFollowupEngine } from './restaurant-followup-engine-start.js';
import { testRestaurantFollowupEngine } from './restaurant-followup-test-send.js';
import { readRestaurantFollowupRows,setRestaurantFollowupRow } from './restaurant-followup-rows.js';
import { requestRestaurantFollowupApproval } from './restaurant-followup.js';
import { readRestaurantFollowupCouponProblems } from './restaurant-followup-card-values.js';
import { readStoreReviewUrl } from './restaurant-store-google-profile.js';
import { processRestaurantEvents } from './restaurant-events.js';
import { syncRestaurantReminderTargets } from './restaurant-reminder-targets.js';
import type { RestaurantEvent } from './restaurant-event-types.js';
import type { Env } from '../worker-env.js';
vi.mock('./feature-enforcement.js',async importOriginal=>({...await importOriginal<typeof import('./feature-enforcement.js')>(),featureJobCanRun:vi.fn(async()=>true)}));

const TRIGGERS=Object.keys(RESTAURANT_FOLLOWUP_LABELS) as RestaurantFollowupTrigger[];
const REVIEW='https://search.google.com/local/writereview?placeid=own';
let t:SqliteD1;
const push=vi.fn(async(_to:string,_messages:unknown[])=>({data:null,requestId:'request'}));
const at=(iso:string)=>vi.setSystemTime(new Date(iso));
beforeEach(()=>{
 vi.useFakeTimers({toFake:['Date']});at('2027-01-02T03:00:00Z');push.mockClear();
 t=createTestD1({foreignKeys:true,now:()=>new Date()});t.raw.exec(`
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id) VALUES('a','c','公式','token','s','111-own'),('b','c2','別の公式','token2','s2','222-other');
 INSERT INTO friends(id,line_account_id,line_user_id,display_name,is_following) VALUES('f','a','UID','花子',1);
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','組織'),('org-b','b','別の組織');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone) VALUES('store','org','むすぼ食堂','S','a','Asia/Tokyo'),('other','org-b','別の店','O','b','Asia/Tokyo');
 INSERT INTO rt_menu_items(id,store_id,kind,name,price,duration_minutes) VALUES('course','store','course','冬のおまかせ',5000,120);
 INSERT INTO rt_reservation_links(store_id,token) VALUES('store','own-token'),('other','other-token');
 INSERT INTO friend_field_values(friend_id,field_id,value) VALUES('f','fixed-birthday','2000-01-09');
 INSERT INTO account_settings(line_account_id,key,value) VALUES('a','test_recipients','["f"]');`);
 google('store','a','own','03-1234-5678',REVIEW);google('other','b','other','06-9999-9999','https://search.google.com/local/writereview?placeid=other');
});
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();t.raw.close();});

function google(store:string,account:string,key:string,phone:string|null,reviewUri:string|null){
 t.raw.prepare(`INSERT INTO rt_google_connections(id,store_id,line_account_id,location_name,status) VALUES(?,?,?,?,'connected')`).run(`g-${key}`,store,account,`accounts/1/locations/${key}`);
 t.raw.prepare(`INSERT INTO rt_google_profiles(store_id,connection_id,location_name,profile_json,fingerprint,fetched_at) VALUES(?,?,?,?,'fp','2027-01-01T00:00:00Z')`)
  .run(store,`g-${key}`,`accounts/1/locations/${key}`,JSON.stringify({profile:{name:`locations/${key}`,phone,reviewUri}}));
}
function coupon(id:string,account='a',extra:{version?:number;stopped?:string;ends?:string}={}){
 t.raw.prepare(`INSERT INTO broadcast_message_assets(id,line_account_id,kind,name,payload_json,created_at,updated_at,published_version,coupon_stopped_at) VALUES(?,?,'coupon','お祝い',?,'x','x',?,?)`)
  .run(id,account,JSON.stringify({description:'デザートを1つ',startsAt:'2026-12-01',endsAt:extra.ends??'2027-03-01'}),extra.version??1,extra.stopped??null);
}
function reserve(values:{course?:string|null;guests?:number;startsAt?:string}={}){
 const starts=values.startsAt??'2027-01-03T09:30:00Z';
 t.raw.prepare(`INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,course_id,starts_at,ends_at,status) VALUES('r','store','line','花子','UID',?,?,?,?,'confirmed')`)
  .run(values.guests??2,values.course===undefined?'course':values.course,starts,new Date(Date.parse(starts)+7_200_000).toISOString());
}
function depart(){t.raw.exec(`INSERT INTO rt_seat_visit_marks(id,reservation_id,store_id,kind,marked_at) VALUES('visit','r','store','visited','2027-01-03T09:30:00Z');
 UPDATE rt_reservations SET status='visited',departed_at='2027-01-03T11:00:00Z',customer_version=customer_version+1 WHERE id='r'`);}
function invite(hold='2027-01-02T08:30:00Z'){
 t.raw.exec("INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,line_uid,identity_key,status) VALUES('w','store','2027-01-03T09:30:00Z','2027-01-03T11:30:00Z',2,'花子','UID','uid','waiting')");
 t.raw.prepare("UPDATE rt_seat_waitlist SET status='invited',invited_at='2027-01-02T03:00:00Z',hold_expires_at=?,notification_retry_key='wait-key' WHERE id='w'").run(hold);
}
const event=(type:string)=>t.raw.prepare('SELECT * FROM rt_reservation_events WHERE event_type=? ORDER BY rowid DESC LIMIT 1').get(type) as unknown as RestaurantEvent;

/** 初期の内容のまま7つを保存し、テスト送信をしてから送り始める。 */
async function startEngines(parts:Partial<Record<RestaurantFollowupTrigger,RestaurantFollowupPart[]>>={},delayMinutes=0){
 const rows=await readRestaurantFollowupRows(t.db,'store'),contents=await readLegacyFollowupEditorContents(t.db,'store',await readStoreReviewUrl(t.db,'store','a'));
 await saveRestaurantFollowupStoreDrafts(t.db,'store',rows.map(row=>{
  const content=contents.find(item=>item.trigger===row.trigger)!.content!;
  const waits=!['reservation_24h','reservation_2h','anniversary_before'].includes(row.trigger);
  return {trigger:row.trigger,input:{expectedRowVersion:row.version,expectedTargetVersion:0,expectedContentRevision:null,enabled:true,timing:waits?{mode:'countdown' as const,offsetMinutes:delayMinutes}:content.timing,
   messageBubbles:(parts[row.trigger]??content.messageParts).map((part,i)=>({id:String(i),type:part.messageType,content:part.messageType==='flex'?{flexJson:part.messageContent}:{text:part.messageContent}}))}};
 }),'owner');
}
const testSend=(trigger:RestaurantFollowupTrigger)=>testRestaurantFollowupEngine(t.db,{storeId:'store',trigger,expectedTargetVersion:1,staffId:'owner'},{createClient:()=>({pushMessageWithRequestId:push as never})});
async function start(trigger:RestaurantFollowupTrigger){
 const tested=await testSend(trigger);
 await startRestaurantFollowupEngine(t.db,{storeId:'store',trigger,expectedTargetVersion:1,expectedContentHash:tested.contentHash,staffId:'owner',canApprove:true});push.mockClear();
}
async function runAutomation(trigger:RestaurantFollowupTrigger,type:string){
 const id=(t.raw.prepare('SELECT automation_id id FROM rt_store_followup_targets WHERE trigger=?').get(trigger) as {id:string}).id,source=event(type);
 const now=new Date().toISOString(),run=await startAutomationRun(t.db,{lineAccountId:'a',automationId:id,friendId:'f',sourceEventId:source.id,idempotencyKey:`${trigger}-run`,inputEvent:{type},conditionMatched:true,now});
 const executors=createAutomationActionExecutors({now:()=>now,resolveLineAccessToken:async()=>'token',createLineClient:()=>({pushMessage:push as never,linkRichMenuToUser:vi.fn(),unlinkRichMenuFromUser:vi.fn()})});
 return run.runId?processAutomationRun(t.db,run.runId,{now,executors}):null;
}
const runReminders=()=>processReminderDeliveries(t.db,{pushMessageWithRequestId:push} as never,{now:new Date(),pause:async()=>{},resolveClient:async()=>({pushMessageWithRequestId:push}) as never});

type Node=Record<string,any>;
function nodes(value:unknown):Node[]{return Array.isArray(value)?value.flatMap(nodes):value&&typeof value==='object'?[value as Node,...Object.values(value).flatMap(nodes)]:[];}
/** 実際に渡したメッセージが、LINEのカードの決まりに収まるか。 */
function checkCard(message:Node):{text:string;links:string[];alt:string}{
 expect(message.type).toBe('flex');const json=JSON.stringify(message);
 expect(json).not.toMatch(/\{\{|undefined|null|NaN/);expect(new TextEncoder().encode(json).length).toBeLessThan(30_000);
 expect(message.altText.trim()).not.toBe('');expect([...message.altText].length).toBeLessThanOrEqual(400);
 const all=nodes(message.contents),buttons=all.filter(node=>node.type==='button');
 expect(buttons.length).toBeGreaterThanOrEqual(1);expect(buttons.length).toBeLessThanOrEqual(3);
 for(const node of all.filter(node=>node.type==='text'))expect(node.text.trim()).not.toBe('');
 for(const node of all.filter(node=>node.type==='box'))expect(node.contents.length).toBeGreaterThan(0);
 for(const node of all.filter(node=>node.action)){
  expect([...node.action.label].length).toBeLessThanOrEqual(20);
  if(node.action.type==='uri'){expect(node.action.uri).toMatch(/^(https:\/\/|tel:\+?\d)/);expect(node.action.uri.length).toBeLessThanOrEqual(1000);}
  else expect(node.action.data.length).toBeGreaterThan(0);
 }
 return {text:all.filter(node=>node.type==='text').map(node=>node.text).join('\n'),links:buttons.map(node=>node.action.uri??node.action.data),alt:message.altText};
}
const sent=(index=0)=>checkCard((push.mock.calls.at(-1)![1] as Node[])[index]);

describe('新しい送り手',()=>{
 it.each(TRIGGERS)('テスト送信は初期のカードを1枚で送る: %s',async trigger=>{
  await startEngines();await testSend(trigger);
  const messages=push.mock.calls[0][1] as Node[];expect(messages).toHaveLength(2);
  const card=checkCard(messages[1]);
  if(trigger==='reservation_24h')expect(card.alt).toBe('明日のご来店をお待ちしております');
  if(trigger==='reservation_2h')expect(card.alt).toBe('本日18時から2名さまで、ご来店をお待ちしております。');
 });
 it('予約した時は、確定した日時・人数・コース・店名と本人の予約のページを送る',async()=>{
  await startEngines();await start('reservation_created');reserve();
  // 確定時にフォローを選んだ記録がある時だけ送る守りは、そのまま通す。
  t.raw.prepare(`UPDATE workflow_steps SET status=status WHERE subject_id='r'`).run();
  expect(await runAutomation('reservation_created','restaurant.reservation.created')).toBe('success');
  const card=sent();expect(card.alt).toBe('ご予約が確定しました');
  expect(card.text).toContain('日時\n1月3日（日）18時30分から\n人数\n2名さま');expect(card.text).toContain('冬のおまかせ');expect(card.text).toContain('むすぼ食堂');
  expect(card.links).toEqual(['https://liff.line.me/111-own/?page=restaurant&token=own-token&view=mine']);
 });
 it('前日の確認は明日の予約と3つの返事を、当日は本日の時刻・人数と店の電話を送る',async()=>{
  at('2026-12-30T03:00:00Z');await startEngines();await start('reservation_24h');await start('reservation_2h');reserve();
  await syncRestaurantReminderTargets(t.db,event('restaurant.reservation.created'));
  at('2027-01-02T10:00:00Z');await runReminders();expect(push).toHaveBeenCalledTimes(1);
  let card=sent();expect(card.alt).toBe('明日のご来店をお待ちしております');expect(card.text).toContain('日時\n1月3日（日）18時30分から\n人数\n2名さま');
  expect(card.links).toEqual([expect.stringMatching(/^rc:.+:going$/),expect.stringMatching(/:change_requested$/),expect.stringMatching(/:cancel$/)]);
  at('2027-01-03T07:31:00Z');await runReminders();expect(push).toHaveBeenCalledTimes(2);
  card=sent();expect(card.alt).toBe('本日18時30分から2名さまで、ご来店をお待ちしております。');
  expect(card.text).toContain('お気をつけてお越しください。');expect(card.text).toContain('日時\n1月3日（日）18時30分から\n人数\n2名さま');expect(card.text).toContain('03-1234-5678');expect(JSON.stringify(push.mock.calls)).toContain('tel:0312345678');
  expect(JSON.stringify(push.mock.calls)).not.toMatch(/別の店|06-9999|other-token|222-other/);
 });
 it('キャンセル済みの予約に、前日の確認と当日の案内を送らない',async()=>{
  at('2026-12-30T03:00:00Z');await startEngines();await start('reservation_24h');await start('reservation_2h');reserve();
  const created=event('restaurant.reservation.created');await syncRestaurantReminderTargets(t.db,created);
  t.raw.exec("UPDATE rt_reservations SET status='cancelled',customer_version=customer_version+1 WHERE id='r'");
  at('2027-01-03T07:31:00Z');await runReminders();expect(push).not.toHaveBeenCalled();
 });
 it('予約を変えた後は、変える前の日時のままの案内を送らない',async()=>{
  at('2026-12-30T03:00:00Z');await startEngines();await start('reservation_2h');reserve();
  await syncRestaurantReminderTargets(t.db,event('restaurant.reservation.created'));
  t.raw.exec("UPDATE rt_reservations SET starts_at='2027-01-05T10:00:00Z',ends_at='2027-01-05T12:00:00Z',guest_count=3,customer_version=customer_version+1 WHERE id='r'");
  at('2027-01-03T07:31:00Z');await runReminders();expect(push).not.toHaveBeenCalled();
  await syncRestaurantReminderTargets(t.db,event('restaurant.reservation.changed'));
  at('2027-01-05T08:01:00Z');await runReminders();expect(sent().alt).toBe('本日19時から3名さまで、ご来店をお待ちしております。');
 });
 it('来店後のお礼と口コミのお願いは別の内容で、口コミはその店のページだけを開く',async()=>{
  await startEngines();await start('post_visit');await start('review_request');reserve();depart();at('2027-01-03T11:05:00Z');
  expect(await runAutomation('post_visit','restaurant.departed')).toBe('success');
  expect(sent().text).not.toContain('口コミ');expect(sent().links).toEqual(['https://liff.line.me/111-own/?page=restaurant&token=own-token']);
  expect(await runAutomation('review_request','restaurant.departed')).toBe('success');
  expect(sent().links).toEqual([REVIEW]);expect(sent().text).not.toMatch(/特典|割引|高評価|星/);
 });
 it('キャンセル待ちは日時・人数・期限と2つの入口を送り、期限を過ぎたら送らない',async()=>{
  await startEngines();await start('waitlist_invited');invite();
  expect(await runAutomation('waitlist_invited','restaurant.waitlist.invited')).toBe('success');
  const card=sent();expect(card.text).toContain('日時\n1月3日（日）18時30分から\n人数\n2名さま');expect(card.text).toContain('1月2日（土）17時30分まで');
  expect(card.links).toEqual(['https://liff.line.me/111-own/booking?seat_waitlist=w','https://liff.line.me/111-own/booking?seat_waitlist=w&action=decline']);
  push.mockClear();t.raw.exec("UPDATE rt_seat_waitlist SET notified_at=NULL WHERE id='w';DELETE FROM automation_run_steps;DELETE FROM automation_runs");at('2027-01-02T08:31:00Z');
  await runAutomation('waitlist_invited','restaurant.waitlist.invited');expect(push).not.toHaveBeenCalled();
 });
 async function birthday(couponId:string){
  at('2027-01-01T03:00:00Z');await startEngines({anniversary_before:[{messageType:'flex',messageContent:buildRestaurantFollowupCard('anniversary_before',{...initialRestaurantFollowupCard('anniversary_before'),couponId})}]});
  await start('anniversary_before');at('2027-01-01T15:10:00Z');await processFriendFieldReminders(t.db,new Date());
 }
 it('誕生日の案内で、選んだクーポンを開くボタンを送る',async()=>{
  coupon('birthday');await birthday('birthday');at('2027-01-02T01:10:00Z');await runReminders();
  const card=sent();expect(card.alt).toBe('もうすぐお誕生日ですね');expect(card.text).toContain('むすぼ食堂');expect(card.links).toEqual(['https://liff.line.me/111-own/?page=coupons&couponId=birthday']);
 });
 it('誕生日の案内で、クーポンを選ばなければ予約のボタンを送る',async()=>{
  await birthday('');at('2027-01-02T01:10:00Z');await runReminders();expect(sent().links).toEqual(['https://liff.line.me/111-own/?page=restaurant&token=own-token']);
 });
 it.each([['停止',"coupon_stopped_at='2027-01-02'"],['期限切れ',`payload_json='{"description":"x","startsAt":"2026-12-01","endsAt":"2027-01-01"}'`],['未公開','published_version=0'],['ほかの店',"line_account_id='b'"]])
 ('送り始めた後にクーポンが使えなくなったら、クーポンを外して予約のボタンにする: %s',async(_name,change)=>{
  coupon('birthday');await birthday('birthday');t.raw.exec(`UPDATE broadcast_message_assets SET ${change}`);
  at('2027-01-02T01:10:00Z');await runReminders();expect(push).toHaveBeenCalledTimes(1);
  expect(sent().links).toEqual(['https://liff.line.me/111-own/?page=restaurant&token=own-token']);
 });
 it('使えないクーポンは、どの行かと理由を画面へ返す',async()=>{
  coupon('birthday','b');
  const legacyContents=[{trigger:'anniversary_before' as const,content:{timing:{mode:'time' as const,offsetDays:-7,sendAtTime:'10:00'},messageParts:[{messageType:'flex',messageContent:buildRestaurantFollowupCard('anniversary_before',{...initialRestaurantFollowupCard('anniversary_before'),couponId:'birthday'})}]}}];
  expect(await readRestaurantFollowupCouponProblems(t.db,'a',{engines:[],legacyContents})).toEqual([{trigger:'anniversary_before',couponId:'birthday',reason:expect.stringContaining('見つかりません')}]);
  t.raw.exec("UPDATE broadcast_message_assets SET line_account_id='a'");expect(await readRestaurantFollowupCouponProblems(t.db,'a',{engines:[],legacyContents})).toEqual([]);
 });
 it('口コミのページが決まっていなければ、試すことも送り始めることもできない',async()=>{
  t.raw.exec('DELETE FROM rt_google_profiles');await startEngines();
  await expect(testSend('review_request')).rejects.toMatchObject({code:'invalid_followup',field:'messageBubbles',message:RESTAURANT_REVIEW_URL_REQUIRED});
  await expect(startRestaurantFollowupEngine(t.db,{storeId:'store',trigger:'review_request',expectedTargetVersion:1,expectedContentHash:'x',staffId:'owner',canApprove:true})).rejects.toMatchObject({message:RESTAURANT_REVIEW_URL_REQUIRED});
  expect(push).not.toHaveBeenCalled();
 });
 it.each(['http://example.com/review','https://example.com/a b','javascript:alert(1)'])('口コミのページに使えないURLは下書きにも残さない: %s',async reviewUrl=>{
  await expect(startEngines({review_request:[{messageType:'flex',messageContent:buildRestaurantFollowupCard('review_request',{...initialRestaurantFollowupCard('review_request'),reviewUrl})}]})).rejects.toMatchObject({field:'messageBubbles',message:expect.stringContaining('https://')});
 });
 it('値が無い項目は行とボタンごと消え、題や「さま」だけを残さない',async()=>{
  t.raw.exec("UPDATE line_accounts SET liff_id=NULL WHERE id='a';DELETE FROM rt_google_profiles WHERE store_id='store'");
  at('2026-12-30T03:00:00Z');await startEngines();await start('reservation_2h');reserve({course:null});
  await syncRestaurantReminderTargets(t.db,event('restaurant.reservation.created'));
  at('2027-01-03T07:31:00Z');await runReminders();
  const message=(push.mock.calls.at(-1)![1] as Node[])[0];expect(message.altText).toBe('本日18時30分から2名さまで、ご来店をお待ちしております。');
  expect(nodes(message.contents).filter(node=>node.type==='button')).toEqual([]);expect(message.contents.footer).toBeUndefined();
  expect(JSON.stringify(message)).not.toMatch(/お電話|コース|tel:|\{\{/);
 });
 it('Googleに電話が無ければ、そのアカウントの共通情報の電話を使う',async()=>{
  t.raw.exec("DELETE FROM rt_google_profiles WHERE store_id='store';INSERT INTO common_vars(id,line_account_id,name,var_key,type,value) VALUES('p','a','電話','store_phone','text','03-7777-7777'),('q','b','電話','store_phone','text','06-8888-8888')");
  at('2026-12-30T03:00:00Z');await startEngines();await start('reservation_2h');reserve();await syncRestaurantReminderTargets(t.db,event('restaurant.reservation.created'));
  at('2027-01-03T07:31:00Z');await runReminders();expect(sent().text).toContain('03-7777-7777');expect(JSON.stringify(push.mock.calls)).not.toContain('8888');
 });
});

describe('以前のシナリオの送り手',()=>{
 const env=()=>({DB:t.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true',WORKER_PUBLIC_URL:'https://worker.example.test'}) as Env['Bindings'];
 async function approveAll(triggers:readonly RestaurantFollowupTrigger[]){
  for(const trigger of triggers){const row=(await readRestaurantFollowupRows(t.db,'store')).find(item=>item.trigger===trigger)!;await setRestaurantFollowupRow(t.db,'store',trigger,row.version,true);}
  const {scenario_id}=t.raw.prepare('SELECT scenario_id FROM rt_store_followup_templates').get() as {scenario_id:string};
  await publishScenarioVersion(t.db,scenario_id,{staffId:null,idempotencyKey:crypto.randomUUID()});
  const {template_version}=t.raw.prepare('SELECT template_version FROM rt_store_followup_templates').get() as {template_version:number};
  const approval=await requestRestaurantFollowupApproval(t.db,'store',template_version,'owner');
  if(approval)t.raw.prepare("UPDATE rt_approval_requests SET status='approved' WHERE id=?").run(approval.id);
  return approval;
 }
 const run=async()=>{const out:Node[]=[];await processScenarioSourceJobs(env(),async(_env,_job,messages)=>{out.push(...messages as Node[]);});return out.map(checkCard);};
 it('7つの初期のカードを、同じ値で送る',async()=>{
  at('2026-12-30T03:00:00Z');t.raw.exec("UPDATE friend_field_values SET value='2000-01-06'");
  expect(await approveAll(TRIGGERS)).not.toBeNull();reserve();await processRestaurantEvents(env());
  const first=await run();expect(first.map(card=>card.alt).sort()).toEqual(['ご予約が確定しました','もうすぐお誕生日ですね'].sort());
  invite();at('2027-01-02T08:00:00Z');await processRestaurantEvents(env());const wait=await run();expect(wait.map(card=>card.alt)).toEqual(['お席のご用意ができました']);expect(wait[0].text).toContain('1月2日（土）17時30分まで');expect(wait[0].links).toHaveLength(2);
  at('2027-01-02T09:31:00Z');expect((await run()).map(card=>[card.alt,card.links.length])).toEqual([['明日のご来店をお待ちしております',3]]);
  at('2027-01-03T07:31:00Z');const day=await run();expect(day.map(card=>card.alt)).toEqual(['本日18時30分から2名さまで、ご来店をお待ちしております。']);expect(day[0].text).toContain('03-1234-5678');
  at('2027-01-03T11:00:00Z');depart();await processRestaurantEvents(env());at('2027-01-04T11:01:00Z');
  const after=await run();expect(after.map(card=>card.alt).sort()).toEqual(['ご感想をお聞かせください','ご来店ありがとうございました'].sort());
 });
 it('口コミのページが決まっていない版は、承認へ進めない',async()=>{
  t.raw.exec('DELETE FROM rt_google_profiles');expect(await approveAll(['review_request'])).toBeNull();
 });
});

describe('初期の内容と保存済みの内容',()=>{
 it('まだ本文が無い店だけに新しいカードを入れ、保存済みの本文は1文字も変えない',async()=>{
  const fresh=await readLegacyFollowupEditorContents(t.db,'store',REVIEW);
  for(const item of fresh)expect(item.content!.messageParts).toEqual(initialRestaurantFollowupParts(item.trigger,{reviewUrl:REVIEW}));
  const row=(await readRestaurantFollowupRows(t.db,'store')).find(item=>item.trigger==='post_visit')!,saved=await setRestaurantFollowupRow(t.db,'store','post_visit',row.version,true);
  t.raw.prepare("UPDATE scenario_steps SET message_type='text',message_content='店が書いた本文' WHERE id=?").run(saved!.step_id);
  expect((await readLegacyFollowupEditorContents(t.db,'store',REVIEW)).find(item=>item.trigger==='post_visit')!.content!.messageParts).toEqual([{messageType:'text',messageContent:'店が書いた本文'}]);
 });
 it('つないだ場所が2つある店・別の店・切れた接続からは、口コミのページを決めない',async()=>{
  expect(await readStoreReviewUrl(t.db,'store','a')).toBe(REVIEW);expect(await readStoreReviewUrl(t.db,'store','b')).toBeNull();
  t.raw.exec("UPDATE rt_google_connections SET status='expired' WHERE id='g-own'");expect(await readStoreReviewUrl(t.db,'store','a')).toBeNull();
 });
});

it.each(['before','after','bundle','queued','waiting'] as const)('機能オフ%sで標準確定を1回だけ送り、オンに戻しても再送しない',async timing=>{
 await startEngines({},timing==='waiting'?15:0);await start('reservation_created');reserve();
 if(timing==='queued')await startAutomationRun(t.db,{lineAccountId:'a',automationId:(t.raw.prepare("SELECT automation_id id FROM rt_store_followup_targets WHERE trigger='reservation_created'").get() as {id:string}).id,friendId:'f',sourceEventId:event('restaurant.reservation.created').id,idempotencyKey:'reservation_created-run',inputEvent:{type:'restaurant.reservation.created'},conditionMatched:true,now:new Date().toISOString()});
 if(timing==='waiting'){await runAutomation('reservation_created','restaurant.reservation.created');expect(t.raw.prepare('SELECT status FROM automation_runs').get()).toMatchObject({status:'waiting'});}
 const off=()=>t.raw.exec("INSERT OR REPLACE INTO account_settings(line_account_id,key,value) VALUES('a','feature.automations','false')");
 if(timing==='before')off();
 if(timing==='bundle')t.raw.exec(`INSERT INTO account_settings(line_account_id,key,value) VALUES('a','feature.automations','true'),('a','feature.settings_bundle_v1','{"data":{"features":{"automations":false}}}')`);
 const plan=await prepareRestaurantConfirmation(t.db,{accountId:'a',storeId:'store',storeName:'むすぼ食堂',timezone:'Asia/Tokyo',reservationId:'r',version:1,startsAt:'2027-01-03T09:30:00Z',guestCount:2,to:'UID'});
 await t.db.batch([t.db.prepare("UPDATE rt_reservations SET guest_count=2 WHERE id='r'"),plan]);
 if(['after','queued','waiting'].includes(timing))off();
 const fetch=vi.fn(async()=>new Response('{}',{status:200,headers:{'x-line-request-id':'test-request'}}));vi.stubGlobal('fetch',fetch);
 try{
  const env={DB:t.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true',WORKER_URL:'https://worker.invalid'} as Env['Bindings'];
  await Promise.all([processRestaurantConfirmationDeliveries(env),processRestaurantConfirmationDeliveries(env)]);
  expect(fetch).toHaveBeenCalledTimes(1);
  t.raw.exec("UPDATE account_settings SET value='true' WHERE key='feature.automations'; DELETE FROM account_settings WHERE key='feature.settings_bundle_v1'");
  if(timing==='waiting')at('2027-01-02T03:20:00Z');
  await runAutomation('reservation_created','restaurant.reservation.created');
  await processRestaurantConfirmationDeliveries(env);
  expect(fetch).toHaveBeenCalledTimes(1);expect(push).not.toHaveBeenCalled();
 }finally{vi.unstubAllGlobals();}
});
