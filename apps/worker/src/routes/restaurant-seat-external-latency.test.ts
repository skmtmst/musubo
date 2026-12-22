import { processRestaurantCustomerNotices } from '../services/restaurant-customer-booking.js';
import * as automaticLine from '../features/booking/booking-automatic-line/index.js';
import { jstDateOffset } from '@line-crm/shared';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { app } from '../index.js';
import { createTestD1,type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { resetVerifiedTokensForTest } from './restaurant-customer-identity.js';
import type { Env } from '../worker-env.js';
const line=vi.hoisted(()=>({workflow:vi.fn()}));
vi.mock('../services/restaurant-write-followups.js',async original=>{const actual=await original<typeof import('../services/restaurant-write-followups.js')>();return {...actual,restaurantWriteFollowups:async(...args:Parameters<typeof actual.restaurantWriteFollowups>)=>{await line.workflow();return actual.restaurantWriteFollowups(...args);}};});
let fixture:SqliteD1;
beforeEach(()=>{fixture=createTestD1();resetVerifiedTokensForTest();vi.spyOn(automaticLine,'sendAutomaticBookingLine');line.workflow.mockReset();line.workflow.mockResolvedValue(undefined);});
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();vi.unstubAllGlobals();fixture.raw.close();});
it.each(['confirm','reschedule','cancel'])('%s replies after the durable transaction while LINE takes 30 seconds',async action=>{
 const date=jstDateOffset(10),start=date+'T03:00:00.000Z',end=date+'T05:00:00.000Z';
 fixture.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]';
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id) VALUES('account','channel','Fixture','synthetic-test-token','','login','liff');
 INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('friend','Ufixture','account','Fixture');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','account','Fixture');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','Fixture','store','account');
 INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('table','store','1','Table','table',4);
 INSERT INTO booking_settings(id,line_account_id,booking_window_days,cutoff_minutes_before,cancel_deadline_minutes_before) VALUES('bs','account',365,0,0);`);
 fixture.raw.prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store',?,'fixture')").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'12:00',closesAt:'18:00'}]}))));
 fixture.raw.prepare(`INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,table_id,status,hold_expires_at,customer_request_id) VALUES('booking','store','line','Fixture','Ufixture',2,?,?,'table',?,?, 'latency-request')`).run(start,end,action==='confirm'?'pending':'confirmed',action==='confirm'?new Date(Date.now()+600000).toISOString():null);
 const jobs:Promise<unknown>[]=[];
 const env={DB:fixture.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings'];
 const context={waitUntil:(job:Promise<unknown>)=>jobs.push(job),passThroughOnException:()=>{},props:{}} as ExecutionContext;
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({sub:'Ufixture',aud:'login',exp:Math.floor(Date.now()/1000)+3600})));
 const clock=Date.now();vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date(clock));
 let release!:()=>void,begin!:()=>void;
 const delivery=new Promise<boolean>(resolve=>{release=()=>resolve(true);});
 const began=new Promise<void>(resolve=>{begin=resolve;});
 if(action==='confirm'){line.workflow.mockImplementation(()=>{begin();return delivery;});vi.mocked(automaticLine.sendAutomaticBookingLine).mockResolvedValue(true);}
 else {
  vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>{
   const url=String(input);
   if(url==='https://api.line.me/oauth2/v2.1/verify')return Response.json({sub:'Ufixture',aud:'login',exp:Math.floor(Date.now()/1000)+3600});
   if(url==='https://api.line.me/v2/bot/message/push'){begin();await delivery;return Response.json({});}
   throw new Error('Unexpected network destination in latency test');
  }));
 }
 const bounded=async<T>(work:Promise<T>)=>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('Customer response waited for external delivery')),1000);})]);}finally{clearTimeout(timer);}};
 const before=performance.now();
 let reply:Response|undefined;
 const response=Promise.resolve(app.request(`/api/liff/restaurant/reservations/booking/${action}?liffId=liff`,{method:'POST',headers:{Authorization:'Bearer fixture.eyJhdWQiOiJsb2dpbiJ9.signature','Content-Type':'application/json'},body:JSON.stringify({expectedVersion:1,...(action==='reschedule'?{startsAt:date+'T04:00:00Z',guestCount:2}:{})})},env,context)).then(r=>{reply=r;return r;});
 try{
  const result=await bounded(response);
  const foregroundMs=Math.round(performance.now()-before);
  expect(result.status).toBe(200);
  expect(foregroundMs).toBeLessThan(1000);
  expect(jobs).toHaveLength(1);
  expect(fixture.raw.prepare("SELECT status,customer_version FROM rt_reservations WHERE id='booking'").get()).toEqual({status:action==='cancel'?'cancelled':'confirmed',customer_version:2});
  await bounded(began);
  if(action==='confirm')expect(fixture.raw.prepare("SELECT COUNT(*) n FROM workflow_steps WHERE subject_id='restaurant-confirmation:booking:2' AND status='pending' AND attempt_count=0").get()).toEqual({n:1});
  else expect(fixture.raw.prepare("SELECT COUNT(*) n FROM rt_customer_notice_outbox WHERE reservation_id='booking' AND customer_version=2 AND sent_at IS NULL").get()).toEqual({n:1});
  // Delivery is still blocked after the response. Simulate 30 seconds of
  // external latency without making the test suite sleep for half a minute.
  vi.setSystemTime(new Date(clock+30_000));
  if(action==='confirm'){
   // The HTTP waitUntil job is blocked before delivery: recover the durable job
   // through the same public consumer used by cron, including concurrent ticks.
   await Promise.all([processRestaurantCustomerNotices(env),processRestaurantCustomerNotices(env)]);
   expect(automaticLine.sendAutomaticBookingLine).toHaveBeenCalledTimes(1);
   expect(fixture.raw.prepare("SELECT status FROM workflow_steps WHERE subject_id='restaurant-confirmation:booking:2'").get()).toEqual({status:'succeeded'});
  }

  if(process.env.SEAT_EXTERNAL_REPORT)writeFileSync(process.env.SEAT_EXTERNAL_REPORT+'-'+action+'.json',JSON.stringify({action,phase:action==='confirm'?'workflow':'LINE',externalDelayMs:30_000,foregroundMs,dbCommitted:true,noticePending:true}));
 }finally{
  release();await response;await Promise.all(jobs);
 }
 if(action==='confirm')expect(automaticLine.sendAutomaticBookingLine).toHaveBeenCalledTimes(1);
 if(action!=='confirm')expect(fixture.raw.prepare("SELECT COUNT(*) n FROM rt_customer_notice_outbox WHERE reservation_id='booking' AND sent_at IS NOT NULL AND valid=1").get()).toEqual({n:1});
},30_000);

it('waits for cold LINE verification, then reuses it without a second LINE call',async()=>{
 fixture.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]';
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id) VALUES('account','channel','Fixture','','','login','liff');
 INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('friend','Ufixture','account','Fixture');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','account','Fixture');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','Fixture','store','account');`);
 let release!:()=>void,begin!:()=>void;
 const blocked=new Promise<void>(resolve=>{release=resolve;});
 const began=new Promise<void>(resolve=>{begin=resolve;});
 const verify=vi.fn(async(input:RequestInfo|URL)=>{
  expect(String(input)).toBe('https://api.line.me/oauth2/v2.1/verify');
  begin();await blocked;
  return Response.json({sub:'Ufixture',aud:'login',exp:Math.floor(Date.now()/1000)+3600});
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
