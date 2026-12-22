import * as notices from '../services/restaurant-customer-booking.js';
import * as automaticLine from '../features/booking/booking-automatic-line/index.js';
import { logger } from '@line-crm/shared/server';
import * as slackRelay from '../services/codex-slack-relay.js';
import { jstDateOffset } from '@line-crm/shared';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import worker, { app } from '../index.js';
import { SCHEDULED_CRONS, STAGING_BANNER_GENERATION_CRON } from '../services/scheduled-job-isolation.js';
import { createTestD1,type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { resetVerifiedTokensForTest } from './restaurant-customer-identity.js';
import { readFollowupEngineSnapshot } from '../services/restaurant-followup-engine-approval.js';
import type { Env } from '../worker-env.js';
const line=vi.hoisted(()=>({workflow:vi.fn()}));
vi.mock('../services/restaurant-write-followups.js',async original=>{const actual=await original<typeof import('../services/restaurant-write-followups.js')>();return {...actual,restaurantWriteFollowups:async(...args:Parameters<typeof actual.restaurantWriteFollowups>)=>{await line.workflow();return actual.restaurantWriteFollowups(...args);}};});
let fixture:SqliteD1;
beforeEach(()=>{fixture=createTestD1();resetVerifiedTokensForTest();vi.spyOn(automaticLine,'sendAutomaticBookingLine');line.workflow.mockReset();line.workflow.mockResolvedValue(undefined);});
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();vi.unstubAllGlobals();fixture.raw.close();});
async function cronConfig(production=false){
 const {unstable_readConfig}=await import('wrangler');
 const {fileURLToPath}=await import('node:url');
 return unstable_readConfig({config:fileURLToPath(new URL(production?'../../wrangler.toml':'../../wrangler.staging.toml',import.meta.url))});
}
async function stagingBindings(){
 const config=await cronConfig();
 return {...config.vars,DB:fixture.db} as Env['Bindings'];
}
function seedReservation(action:string){
 const date=jstDateOffset(10),start=date+'T03:00:00.000Z',end=date+'T05:00:00.000Z';
 fixture.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]';
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id) VALUES('account','channel','Fixture','synthetic-test-token','','login','liff');
 INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('friend','U11111111111111111111111111111111','account','Fixture');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','account','Fixture');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','Fixture','store','account');
 INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('table','store','1','Table','table',4);
 INSERT INTO booking_settings(id,line_account_id,booking_window_days,cutoff_minutes_before,cancel_deadline_minutes_before) VALUES('bs','account',365,0,0);`);
 fixture.raw.prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store',?,'fixture')").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'12:00',closesAt:'18:00'}]}))));
 fixture.raw.prepare(`INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,table_id,status,hold_expires_at,customer_request_id) VALUES('booking','store','line','Fixture','U11111111111111111111111111111111',2,?,?,'table',?,?, 'latency-request')`).run(start,end,action==='confirm'?'pending':'confirmed',action==='confirm'?new Date(Date.now()+600000).toISOString():null);
 return date;
}
it.each(['confirm','reschedule','cancel'].flatMap(action=>['slow','failed','discarded','frequent','internal-revision'].map(fault=>[action,fault])))(
 '%s delivers exactly once despite %s background work, including the configured staging tick',async(action,fault)=>{
 const date=seedReservation(action);
 const clock=Date.now();
 vi.useFakeTimers({toFake:['Date']});
 vi.setSystemTime(clock);
 const env=await stagingBindings();
 const accepted=new Set<string>();
 let sentAt:number|undefined;
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=String(input);
  if(url==='https://api.line.me/oauth2/v2.1/verify')return Response.json({sub:'U11111111111111111111111111111111',aud:'login',exp:Math.floor(Date.now()/1000)+3600});
  if(url==='https://api.line.me/v2/bot/message/push'){
   const key=new Headers(init?.headers).get('X-Line-Retry-Key')!;
   expect(key).toBeTruthy();
   if(accepted.has(key))return new Response('{}',{status:409,headers:{'x-line-accepted-request-id':'accepted'}});
   accepted.add(key);sentAt=Date.now();
   return Response.json({}, {headers:{'x-line-request-id':'accepted'}});
  }
  throw new Error('unexpected network destination');
 }));
 let reached!:()=>void,release!:()=>void;
 const began=new Promise<void>(resolve=>{reached=resolve;});
 const blocked=new Promise<void>(resolve=>{release=resolve;});
 line.workflow.mockImplementation(async()=>{
  reached();
  if(fault==='failed')throw new Error('workflow unavailable');
  await blocked;
 });
 if(['discarded','frequent','internal-revision'].includes(fault)){
  const original=notices.processRestaurantCustomerNotices;
  vi.spyOn(notices,'processRestaurantCustomerNotices').mockImplementationOnce(async(...args)=>{
   reached();await blocked;return original(...args);
  });
 }
 const jobs:Promise<unknown>[]=[];
 const ctx={waitUntil:(job:Promise<unknown>)=>jobs.push(job),passThroughOnException:()=>{},props:{}} as ExecutionContext;
 const before=performance.now();
 try {
  const response=await app.request(`/api/liff/restaurant/reservations/booking/${action}?liffId=liff`,{method:'POST',
   headers:{Authorization:'Bearer fixture.eyJhdWQiOiJsb2dpbiJ9.signature','Content-Type':'application/json'},
   body:JSON.stringify({expectedVersion:1,...(action==='reschedule'?{startsAt:date+'T04:00:00Z',guestCount:2}:{})})},env,ctx);
  expect(response.status).toBe(200);
  expect(performance.now()-before).toBeLessThan(1000);
  await began;
  if(!['discarded','frequent','internal-revision'].includes(fault)){
   let timer:ReturnType<typeof setTimeout>|undefined;
   try{await Promise.race([jobs[0],new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('Notice waited for unrelated work')),3000);})]);}
   finally{clearTimeout(timer);}
  }
  if(fault==='failed')await Promise.all(jobs);
  if(['discarded','frequent','internal-revision'].includes(fault)){
   if(fault==='internal-revision')fixture.raw.exec("UPDATE rt_reservations SET customer_version=customer_version+1 WHERE id='booking'");
   // Simulate a Worker ending after 30s while the background promise is still blocked.
   vi.setSystemTime(clock+30_000);
   const cron=fault==='frequent'?SCHEDULED_CRONS.frequentHeavy:STAGING_BANNER_GENERATION_CRON;
   const config=await cronConfig(fault==='frequent');
   expect(config.triggers?.crons).toContain(cron);
   const interval=fault==='frequent'?300_000:120_000;
   vi.setSystemTime(clock+interval);
   // 本番と同じ5分レーンを、飲食店の機能を許された開発環境で実行する。
   const bindings=fault==='frequent'?{...env,DEPLOY_ENV:'test',WORKER_NAME:undefined}:env;
   await worker.scheduled({cron,scheduledTime:Date.now()} as ScheduledEvent,bindings,ctx);
  }
  expect(accepted.size).toBe(1);
  expect(sentAt! - clock).toBeLessThanOrEqual(fault==='frequent'?300_000:120_000);
  expect(fixture.raw.prepare("SELECT count(*) n FROM messages_log WHERE direction='outgoing'").get()).toEqual({n:1});
 } finally { release();await Promise.all(jobs); }
 expect(accepted.size).toBe(1);
},30_000);

it.each(['confirm','reschedule','cancel'].flatMap(action=>['before','after','cut'].map(fault=>[action,fault])))(
 '%s recovers an interrupted send %s LINE acceptance on the next staging tick without duplicating delivery',async(action,fault)=>{
 const date=seedReservation(action);
 const clock=Date.now();
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(clock);
 const env=await stagingBindings();
 const accepted=new Set<string>(), keys:string[]=[];
 let sendStarted!:()=>void,release!:()=>void;
 const started=new Promise<void>(resolve=>{sendStarted=resolve;});
 const held=new Promise<void>(resolve=>{release=resolve;});
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  if(String(input)==='https://api.line.me/oauth2/v2.1/verify')return Response.json({sub:'U11111111111111111111111111111111',aud:'login',exp:Math.floor(Date.now()/1000)+3600});
  if(String(input)!=='https://api.line.me/v2/bot/message/push')throw new Error('unexpected network destination');
  const key=new Headers(init?.headers).get('X-Line-Retry-Key')!;
  keys.push(key);
  if(keys.length===1){
   if(fault==='after'||fault==='cut')accepted.add(key);
   sendStarted();
   if(fault==='cut'){await held;return Response.json({}, {headers:{'x-line-request-id':'accepted'}});}
   throw new Error('synthetic connection closed');
  }
  if(accepted.has(key))return new Response('{}',{status:409,headers:{'x-line-accepted-request-id':'accepted'}});
  accepted.add(key);return Response.json({}, {headers:{'x-line-request-id':'accepted'}});
 }));
 const jobs:Promise<unknown>[]=[];
 const ctx={waitUntil:(job:Promise<unknown>)=>jobs.push(job),passThroughOnException:()=>{},props:{}} as ExecutionContext;
 const response=await app.request(`/api/liff/restaurant/reservations/booking/${action}?liffId=liff`,{method:'POST',
  headers:{Authorization:'Bearer fixture.eyJhdWQiOiJsb2dpbiJ9.signature','Content-Type':'application/json'},
  body:JSON.stringify({expectedVersion:1,...(action==='reschedule'?{startsAt:date+'T04:00:00Z',guestCount:2}:{})})},env,ctx);
 expect(response.status).toBe(200);
 if(fault==='cut')await started;else await Promise.all(jobs);
 try {
 expect(keys).toHaveLength(1);
 // The pending/unknown durable record must survive the terminated invocation.
 if(action==='confirm')expect(fixture.raw.prepare("SELECT status FROM workflow_steps WHERE subject_id='restaurant-confirmation:booking:2'").get()).toEqual({status:'unknown'});
 else expect(fixture.raw.prepare("SELECT sent_at FROM rt_customer_notice_outbox WHERE reservation_id='booking'").get()).toEqual({sent_at:null});
 vi.setSystemTime(clock+120_000);
 const event={cron:STAGING_BANNER_GENERATION_CRON,scheduledTime:Date.now()} as ScheduledEvent;
 await Promise.all([worker.scheduled(event,env,ctx),worker.scheduled(event,env,ctx)]);
 expect(accepted.size).toBe(1);expect(keys).toHaveLength(2);expect(keys[0]).toBe(keys[1]);
 expect(fixture.raw.prepare("SELECT count(*) n FROM messages_log WHERE direction='outgoing'").get()).toEqual({n:1});
 await worker.scheduled(event,env,ctx);
 expect(keys).toHaveLength(2);
 if(action==='confirm')expect(fixture.raw.prepare("SELECT status FROM workflow_steps WHERE subject_id='restaurant-confirmation:booking:2'").get()).toEqual({status:'succeeded'});
 else expect(fixture.raw.prepare("SELECT count(*) n FROM rt_customer_notice_outbox WHERE sent_at IS NOT NULL").get()).toEqual({n:1});
 } finally {release();await Promise.all(jobs);}
 expect(fixture.raw.prepare("SELECT count(*) n FROM messages_log WHERE direction='outgoing'").get()).toEqual({n:1});
},30_000);

it.each(['reschedule','cancel'])('within one minute only the newest %s notice is sent after interrupted background tasks',async(last)=>{
 const date=seedReservation('confirm');
 const clock=Date.now();vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(clock);
 const env=await stagingBindings();
 const messages:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  if(String(input)==='https://api.line.me/oauth2/v2.1/verify')return Response.json({sub:'U11111111111111111111111111111111',aud:'login',exp:Math.floor(Date.now()/1000)+3600});
  if(String(input)!=='https://api.line.me/v2/bot/message/push')throw new Error('unexpected network destination');
  messages.push(JSON.parse(String(init?.body)).messages[0].text);
  return Response.json({}, {headers:{'x-line-request-id':'accepted'}});
 }));
 let release!:()=>void;
 const blocked=new Promise<void>(resolve=>{release=resolve;});
 const original=notices.processRestaurantCustomerNotices;
 vi.spyOn(notices,'processRestaurantCustomerNotices').mockImplementation(async(...args)=>{
  if(args[2])await blocked;
  return original(...args);
 });
 const jobs:Promise<unknown>[]=[];
 const ctx={waitUntil:(job:Promise<unknown>)=>jobs.push(job),passThroughOnException:()=>{},props:{}} as ExecutionContext;
 const request=(action:string,body:object)=>app.request(`/api/liff/restaurant/reservations/booking/${action}?liffId=liff`,{method:'POST',
  headers:{Authorization:'Bearer fixture.eyJhdWQiOiJsb2dpbiJ9.signature','Content-Type':'application/json'},body:JSON.stringify(body)},env,ctx);
 try{
  expect((await request('confirm',{expectedVersion:1})).status).toBe(200);
  expect((await request('reschedule',{expectedVersion:2,startsAt:date+'T03:00:00Z',guestCount:2})).status).toBe(200);
  expect((await request(last,last==='cancel'?{expectedVersion:3}:{expectedVersion:3,startsAt:date+'T03:00:00Z',guestCount:2})).status).toBe(200);
  expect(messages).toHaveLength(0);
  vi.setSystemTime(clock+120_000);
  await worker.scheduled({cron:STAGING_BANNER_GENERATION_CRON,scheduledTime:Date.now()} as ScheduledEvent,env,ctx);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain(last==='cancel'?'取り消しました':'変更しました');
 }finally{release();await Promise.all(jobs);}
 expect(messages).toHaveLength(1);
},30_000);

it.each(['retry','accepted','cut','wait','wait-overdue','overdue','expired','frequent'])('recovers only the selected automation confirmation after %s',async fault=>{
 seedReservation('confirm');
 const now=Date.now();vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(now);
 const plannedWait=fault.startsWith('wait');
 const actions=[...(plannedWait?[{id:'wait',type:'wait',params:{durationMinutes:5},onFailure:'stop'}]:[]),{id:'send',type:'send_message',params:{content:'行別の予約確認'},onFailure:'stop'}];
 fixture.raw.exec("INSERT INTO automation_definitions(id,line_account_id,name,status) VALUES('confirm-auto','account','予約確認','active'),('unrelated-auto','account','その他','stopped')");
 fixture.raw.prepare("INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,action_config) VALUES('confirm-v','confirm-auto',1,'published','restaurant.reservation.created',?)").run(JSON.stringify(actions));
 fixture.raw.exec("UPDATE automation_definitions SET current_published_version_id='confirm-v' WHERE id='confirm-auto'; INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,action_config) SELECT 'unrelated-v','unrelated-auto',1,'published','restaurant.reservation.created',action_config FROM automation_versions WHERE id='confirm-v'; UPDATE automation_definitions SET current_published_version_id='unrelated-v' WHERE id='unrelated-auto'");
 const snapshot=await readFollowupEngineSnapshot(fixture.db,{engine:'automation',targetId:'confirm-auto',lineAccountId:'account',storeId:'store'});
 expect(snapshot).not.toBeNull();
 fixture.raw.prepare("INSERT INTO rt_approval_requests(id,organization_id,store_id,kind,title,status,payload_json) VALUES('confirm-approval','org','store','line_message','開始','approved',?)").run(JSON.stringify({operation:'start_restaurant_followup_engines',lineAccountId:'account',targets:[{trigger:'reservation_created',engine:'automation',targetId:'confirm-auto',versionId:'confirm-v',contentHash:snapshot!.contentHash}]}));
 fixture.raw.prepare("INSERT INTO rt_store_followup_targets(store_id,trigger,engine,automation_id,enabled,sending_status,approved_version_id,approved_content_hash,approval_id) VALUES('store','reservation_created','automation','confirm-auto',1,'active','confirm-v',?,'confirm-approval')").run(snapshot!.contentHash);
 const config=await cronConfig();
 expect(config.triggers?.crons).toContain(STAGING_BANNER_GENERATION_CRON);
 const env={...config.vars,DB:fixture.db} as Env['Bindings'];
 const accepted=new Set<string>(),keys:string[]=[];
 let started!:()=>void,release!:()=>void;
 const sending=new Promise<void>(resolve=>{started=resolve;});
 const held=new Promise<void>(resolve=>{release=resolve;});
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  if(String(input)==='https://api.line.me/oauth2/v2.1/verify')return Response.json({sub:'U11111111111111111111111111111111',aud:'login',exp:Math.floor(Date.now()/1000)+3600});
  if(String(input)!=='https://api.line.me/v2/bot/message/push')throw new Error('unexpected network destination');
  const key=new Headers(init?.headers).get('X-Line-Retry-Key')!;expect(key).toBeTruthy();keys.push(key);
  expect(JSON.parse(String(init?.body)).messages[0].text).toBe('行別の予約確認');
  if(accepted.has(key))return new Response('{}',{status:409,headers:{'x-line-accepted-request-id':'accepted'}});
  if(fault==='cut'&&keys.length===1){accepted.add(key);started();await held;throw new Error('connection terminated');}
  if(['accepted','expired'].includes(fault)&&keys.length===1){accepted.add(key);throw new Error('connection lost after acceptance');}
  if(fault.endsWith('overdue')||(!plannedWait&&keys.length===1))return new Response('{}',{status:503});
  accepted.add(key);return Response.json({}, {headers:{'x-line-request-id':'accepted'}});
 }));
 const error=vi.spyOn(logger,'error').mockImplementation(()=>{});
 const jobs:Promise<unknown>[]=[];
 const ctx={waitUntil:(job:Promise<unknown>)=>jobs.push(job),passThroughOnException:()=>{},props:{}} as ExecutionContext;
 const response=await app.request('/api/liff/restaurant/reservations/booking/confirm?liffId=liff',{method:'POST',headers:{Authorization:'Bearer fixture.eyJhdWQiOiJsb2dpbiJ9.signature','Content-Type':'application/json'},body:JSON.stringify({expectedVersion:1})},env,ctx);
 expect(response.status).toBe(200);if(fault==='cut')await sending;else await Promise.all(jobs);
 try {
 fixture.raw.exec("UPDATE automation_definitions SET status='active' WHERE id='unrelated-auto'");
 // 別の仕事は待機中のまま残す。予約のイベントIDが一致しても選択された行以外は回さない。
 fixture.raw.exec("INSERT INTO automation_runs(id,line_account_id,automation_id,automation_version_id,friend_id,source_event_id,idempotency_key) VALUES('unrelated','account','unrelated-auto','unrelated-v','friend','rt:booking:2:restaurant.reservation.created','unrelated')");
 const runStatus=()=>fixture.raw.prepare("SELECT status FROM automation_runs WHERE automation_id='confirm-auto'").get();
 expect(runStatus()).toEqual({status:fault==='cut'?'running':'waiting'});
 const cron=fault==='frequent'?SCHEDULED_CRONS.frequentHeavy:STAGING_BANNER_GENERATION_CRON;
 const bindings=fault==='frequent'?{...env,DEPLOY_ENV:'test',WORKER_NAME:undefined}:env;
 if(fault==='frequent')expect((await cronConfig(true)).triggers?.crons).toContain(cron);
 const tick=async(minutes:number)=>{vi.setSystemTime(now+minutes*60_000);const event={cron,scheduledTime:Date.now()} as ScheduledEvent;await Promise.all([worker.scheduled(event,bindings,ctx),worker.scheduled(event,bindings,ctx)]);};
 if(plannedWait){await tick(2);await tick(4);expect(keys).toHaveLength(0);expect(error).not.toHaveBeenCalledWith('restaurant_booking.customer_notice_overdue',expect.anything());}
 if(fault==='cut'){await tick(2);expect(keys).toHaveLength(1);await tick(4);expect(keys).toHaveLength(1);}
 await tick(fault==='expired'?1441:plannedWait||['overdue','cut'].includes(fault)?6:fault==='frequent'?5:2);
 expect(fixture.raw.prepare("SELECT status FROM automation_runs WHERE id='unrelated'").get()).toEqual({status:'queued'});
 if(fault==='wait-overdue'){
  expect(accepted.size).toBe(0);expect(error).not.toHaveBeenCalledWith('restaurant_booking.customer_notice_overdue',expect.anything());
  await tick(10);expect(error).toHaveBeenCalledWith('restaurant_booking.customer_notice_overdue',{failedCount:1});
 }else if(fault==='expired'){
  expect(accepted.size).toBe(1);expect(keys).toHaveLength(1);
 }else if(fault==='overdue'){
  expect(accepted.size).toBe(0);expect(error).toHaveBeenCalledWith('restaurant_booking.customer_notice_overdue',{failedCount:1});
 }else{
  expect(accepted.size).toBe(1);expect(runStatus()).toEqual({status:'success'});
  expect(fixture.raw.prepare("SELECT status FROM workflow_steps WHERE subject_id='restaurant-confirmation:booking:2'").get()).toEqual({status:'succeeded'});
  expect(keys).toHaveLength(fault==='wait'?1:2);expect(new Set(keys).size).toBe(1);
  await tick(8);expect(keys).toHaveLength(fault==='wait'?1:2);
  expect(fixture.raw.prepare("SELECT count(*) n FROM messages_log WHERE direction='outgoing'").get()).toEqual({n:1});
 }
 } finally { release();await Promise.all(jobs); }
},30_000);

it('reports an overdue notice in the existing error path without customer contents, throttles repeats and stops after expiry',async()=>{
 seedReservation('cancel');
 const now=Date.now();vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(now);
 fixture.raw.exec("UPDATE rt_reservations SET status='cancelled' WHERE id='booking'; UPDATE line_accounts SET channel_access_token='' WHERE id='account'");
 fixture.raw.prepare(`INSERT INTO rt_customer_notice_outbox(id,store_id,reservation_id,customer_version,line_uid,message,retry_key,created_at)
  VALUES('notice','store','booking',2,'U11111111111111111111111111111111','synthetic private text','test-retry',?)`).run(new Date(now-300_000).toISOString());
 const env={...await stagingBindings(),SLACK_BOT_TOKEN:'synthetic',SLACK_ERROR_CHANNEL_ID:'synthetic'};
 vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error('unexpected network');}));
 const failure=vi.spyOn(logger,'error').mockImplementation(()=>{});
 const report=vi.spyOn(slackRelay,'reportHarnessErrorToSlack').mockResolvedValue(true);
 await notices.recoverRestaurantCustomerNotices(env);
 expect(failure).toHaveBeenCalledWith('restaurant_booking.customer_notice_overdue',{failedCount:1});
 expect(report).toHaveBeenCalledOnce();
 expect(report.mock.calls[0]![1]).toEqual({source:'worker',message:'restaurant_booking.customer_notice_overdue',path:'/api/restaurant-test'});
 vi.setSystemTime(now+120_000);await notices.recoverRestaurantCustomerNotices(env);
 expect(report).toHaveBeenCalledOnce();
 expect(JSON.stringify(failure.mock.calls)).not.toMatch(/synthetic private text|U1111|test-retry/);
 vi.setSystemTime(now+86_400_000);failure.mockClear();await notices.recoverRestaurantCustomerNotices(env);
 expect(failure).not.toHaveBeenCalledWith('restaurant_booking.customer_notice_overdue',expect.anything());
 expect(report).toHaveBeenCalledOnce();
},30_000);

it.each(['confirm','reschedule','cancel'])('%s replies after the durable transaction while LINE takes 30 seconds',async action=>{
 const date=seedReservation(action);
 const jobs:Promise<unknown>[]=[];
 const env={DB:fixture.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings'];
 const context={waitUntil:(job:Promise<unknown>)=>jobs.push(job),passThroughOnException:()=>{},props:{}} as ExecutionContext;
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({sub:'U11111111111111111111111111111111',aud:'login',exp:Math.floor(Date.now()/1000)+3600})));
 const clock=Date.now();vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date(clock));
 let release!:()=>void,begin!:()=>void;
 const delivery=new Promise<boolean>(resolve=>{release=()=>resolve(true);});
 const began=new Promise<void>(resolve=>{begin=resolve;});
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>{
  const url=String(input);
  if(url==='https://api.line.me/oauth2/v2.1/verify')return Response.json({sub:'U11111111111111111111111111111111',aud:'login',exp:Math.floor(Date.now()/1000)+3600});
  if(url==='https://api.line.me/v2/bot/message/push'){begin();await delivery;return Response.json({});}
  throw new Error('Unexpected network destination in latency test');
 }));
 const bounded=async<T>(work:Promise<T>)=>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('Customer response waited for external delivery')),1000);})]);}finally{clearTimeout(timer);}};
 const before=performance.now();
 const response=Promise.resolve(app.request(`/api/liff/restaurant/reservations/booking/${action}?liffId=liff`,{method:'POST',headers:{Authorization:'Bearer fixture.eyJhdWQiOiJsb2dpbiJ9.signature','Content-Type':'application/json'},body:JSON.stringify({expectedVersion:1,...(action==='reschedule'?{startsAt:date+'T04:00:00Z',guestCount:2}:{})})},env,context));
 try{
  const result=await bounded(response);
  const foregroundMs=Math.round(performance.now()-before);
  expect(result.status).toBe(200);
  expect(foregroundMs).toBeLessThan(1000);
  expect(jobs).toHaveLength(2);
  expect(fixture.raw.prepare("SELECT status,customer_version FROM rt_reservations WHERE id='booking'").get()).toEqual({status:action==='cancel'?'cancelled':'confirmed',customer_version:2});
  await bounded(began);
  if(action==='confirm')expect(fixture.raw.prepare("SELECT COUNT(*) n FROM workflow_steps WHERE subject_id='restaurant-confirmation:booking:2' AND status='unknown' AND attempt_count=1").get()).toEqual({n:1});
  else expect(fixture.raw.prepare("SELECT COUNT(*) n FROM rt_customer_notice_outbox WHERE reservation_id='booking' AND customer_version=2 AND sent_at IS NULL").get()).toEqual({n:1});
  // Delivery is still blocked after the response. Simulate 30 seconds of
  // external latency without making the test suite sleep for half a minute.
  vi.setSystemTime(new Date(clock+30_000));

  if(process.env.SEAT_EXTERNAL_REPORT)writeFileSync(process.env.SEAT_EXTERNAL_REPORT+'-'+action+'.json',JSON.stringify({action,phase:'LINE',externalDelayMs:30_000,foregroundMs,dbCommitted:true,noticePending:true}));
 }finally{
  release();await response;await Promise.all(jobs);
 }
 if(action==='confirm')expect(automaticLine.sendAutomaticBookingLine).toHaveBeenCalledTimes(1);
 if(action!=='confirm')expect(fixture.raw.prepare("SELECT COUNT(*) n FROM rt_customer_notice_outbox WHERE reservation_id='booking' AND sent_at IS NOT NULL AND valid=1").get()).toEqual({n:1});
},30_000);

it('waits for cold LINE verification, then reuses it without a second LINE call',async()=>{
 fixture.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]';
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id) VALUES('account','channel','Fixture','','','login','liff');
 INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('friend','U11111111111111111111111111111111','account','Fixture');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','account','Fixture');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','Fixture','store','account');`);
 let release!:()=>void,begin!:()=>void;
 const blocked=new Promise<void>(resolve=>{release=resolve;});
 const began=new Promise<void>(resolve=>{begin=resolve;});
 const verify=vi.fn(async(input:RequestInfo|URL)=>{
  expect(String(input)).toBe('https://api.line.me/oauth2/v2.1/verify');
  begin();await blocked;
  return Response.json({sub:'U11111111111111111111111111111111',aud:'login',exp:Math.floor(Date.now()/1000)+3600});
 });
 vi.stubGlobal('fetch',verify);
 const env={DB:fixture.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings'];
 const request=()=>app.request('/api/liff/restaurant/reservations?storeId=store&liffId=liff',{headers:{Authorization:'Bearer fixture-token'}},env);
 let replied=false;
 const cold=Promise.resolve(request()).then(response=>{replied=true;return response;});
 await began;
 expect(replied).toBe(false);
 // Only the cold identity check must wait: never trust an unverified token.
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(Date.now()+30_000);
 release();expect((await cold).status).toBe(200);
 const warmStarted=performance.now();
 const warm=await request();
 expect(warm.status).toBe(200);
 expect(performance.now()-warmStarted).toBeLessThan(1000);
 expect(verify).toHaveBeenCalledTimes(1);
 expect(warm.headers.get('Server-Timing')).toMatch(/line_id_token;dur=/);
 // Cached identity must not cache following permission.
 fixture.raw.exec("UPDATE friends SET is_following=0 WHERE id='friend'");
 expect((await request()).status).toBe(403);
 expect(verify).toHaveBeenCalledTimes(1);
});
