import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createTestD1 } from '../../test-utils/d1-sqlite.js';
import { grantEntitlement } from './booking-entitlements.js';
import { eventEntitlementUse, returnEventEntitlement } from '../../services/event-entitlements.js';
import { absence, useMakeup } from './booking-makeup.js';

vi.mock('../../services/reminder-trigger.js',()=>({cancelByTrigger:vi.fn(async()=>({}))}));
import { cancelByTrigger } from '../../services/reminder-trigger.js';
import { gapApp, gapCall } from '../../test-utils/gap1.js';
import { bookingMakeup } from '../../routes/booking-makeup.js';
vi.mock('../../services/account-access.js',()=>({canAccessAllLineAccounts:async()=>true}));
let f: ReturnType<typeof createTestD1>;
beforeEach(()=>{
 f=createTestD1({foreignKeys:true});
 f.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','a','A','synthetic','synthetic');
 INSERT INTO friends(id,line_user_id,line_account_id,is_following) VALUES('f','Uf','a',1);
 INSERT INTO events(id,line_account_id,name,is_published,lifecycle_status,makeup_rule_json) VALUES('class','a','教室',1,'published','{"enabled":true,"cutoffHours":3,"validDays":30,"monthlyCap":10,"target":"same_kind","targetIds":[]}');
 INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity) VALUES('slot','class','2030-01-10T01:00:00Z','2030-01-10T02:00:00Z',10);
 INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,target_scope_json,event_target_scope_json,status,created_by,created_at,idempotency_key,request_json)
 VALUES('plan','a','ticket','券',0,1,365,'[]','["class"]','on_sale','staff','2029-01-01','key','{}');`);
});
afterEach(()=>{f.raw.close();vi.clearAllMocks();});
async function setup(status='confirmed'){
 const e=(await grantEntitlement(f.db,'a','staff','grant',{planId:'plan',friendId:'f',validFrom:'2029-12-01T00:00:00Z',reason:'手動付与'})).data;
 f.raw.prepare(`INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,identity_key) VALUES('booking','a','class','slot','f',?,'2029-12-01','f')`).run(status);
 await (await eventEntitlementUse(f.db,'a','booking',e.id,'2030-01-10T01:00:00Z')).run();
}
function remaining(){return f.raw.prepare('SELECT remaining FROM booking_entitlements').get();}
function credits(){return f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get();}

test.each([undefined,true])('pending absence never grants a makeup or consumes a pass (grant=%s)',async grant=>{
 await setup('requested');
 const result=await absence(f.db,'a','f','booking','staff',grant);
 expect(result).toMatchObject({eventBooking:{status:'absent'},makeupCredit:null,reasonIfNone:'booking_not_confirmed'});
 expect(remaining()).toEqual({remaining:1});expect(credits()).toEqual({n:0});
 expect(f.raw.prepare('SELECT consumed_at,returned_at,makeup_credit_id FROM event_booking_entitlement_uses').get()).toEqual({consumed_at:null,returned_at:null,makeup_credit_id:null});
});
test('a pending booking without a pass also cannot grant a makeup',async()=>{
 await setup('requested');f.raw.exec('DELETE FROM event_booking_entitlement_uses');
 expect(await absence(f.db,'a','f','booking','customer')).toMatchObject({makeupCredit:null,reasonIfNone:'booking_not_confirmed'});
});
test('confirmed absence and concurrent retry grant exactly one makeup and cannot return a pass',async()=>{
 await setup();
 const results=await Promise.all([absence(f.db,'a','f','booking','customer'),absence(f.db,'a','f','booking','customer')]);
 expect(results.map(r=>(r.makeupCredit as {id:string}).id)[0]).toBe((results[1]!.makeupCredit as {id:string}).id);
 expect(credits()).toEqual({n:1});expect(remaining()).toEqual({remaining:0});
 await returnEventEntitlement(f.db,'a','booking');
 expect(remaining()).toEqual({remaining:0});
 expect(f.raw.prepare('SELECT returned_at,makeup_credit_id FROM event_booking_entitlement_uses').get()).toMatchObject({returned_at:null,makeup_credit_id:expect.any(String)});
});
test('a returned pass cannot be exchanged for a makeup even if the booking was restored to confirmed',async()=>{
 await setup();
 f.raw.exec("UPDATE event_bookings SET status='cancelled',cancelled_at='2029-12-01' WHERE id='booking'");
 await returnEventEntitlement(f.db,'a','booking');
 f.raw.exec("UPDATE event_bookings SET status='confirmed' WHERE id='booking'");
 expect(remaining()).toEqual({remaining:1});
 expect(await absence(f.db,'a','f','booking','staff',true)).toMatchObject({makeupCredit:null,reasonIfNone:'entitlement_returned'});
 expect(credits()).toEqual({n:0});expect(remaining()).toEqual({remaining:1});
});
test('an unconsumed selection cannot grant a makeup after a status restore without approval consumption',async()=>{
 await setup('requested');
 f.raw.exec("UPDATE event_bookings SET status='cancelled' WHERE id='booking';UPDATE event_bookings SET status='confirmed' WHERE id='booking'");
 expect(await absence(f.db,'a','f','booking','customer')).toMatchObject({makeupCredit:null,reasonIfNone:'entitlement_not_consumed'});
 expect(credits()).toEqual({n:0});expect(remaining()).toEqual({remaining:1});
});

test.each([true,false])('pending replay preserves the real reason (pass=%s)',async withPass=>{
 await setup('requested');if(!withPass)f.raw.exec('DELETE FROM event_booking_entitlement_uses');
 for(let i=0;i<2;i++)expect(await absence(f.db,'a','f','booking','customer')).toMatchObject({makeupCredit:null,reasonIfNone:'booking_not_confirmed'});
});
test('a return between the initial read and batch reports the latest returned state, not monthly cap',async()=>{
 await setup();
 vi.mocked(cancelByTrigger).mockImplementationOnce(async()=>{f.raw.exec("UPDATE event_booking_entitlement_uses SET returned_at='2029-01-01'");return {} as never;});
 expect(await absence(f.db,'a','f','booking','customer')).toMatchObject({makeupCredit:null,reasonIfNone:'entitlement_returned'});
 expect(remaining()).toEqual({remaining:1});expect(credits()).toEqual({n:0});
});
test.each(['confirmed','cancelled'])('HTTP absence returns 409 after concurrent %s, not a service failure',async status=>{
 await setup('requested');
 vi.mocked(cancelByTrigger).mockImplementationOnce(async()=>{f.raw.prepare("UPDATE event_bookings SET status=? WHERE id='booking'").run(status);return {} as never;});
 const response=await gapCall(gapApp(f,[bookingMakeup]),'/api/events/admin/bookings/booking/absence?account_id=a','POST',{});
 expect(response.status).toBe(409);expect(await response.json()).toMatchObject({success:false,error:'absence_not_available'});
 expect(credits()).toEqual({n:0});
});
test('a confirmed cash booking still receives one makeup',async()=>{
 await setup('requested');f.raw.exec('DELETE FROM event_booking_entitlement_uses');
 f.raw.exec("UPDATE event_bookings SET status='confirmed' WHERE id='booking'");
 expect(await absence(f.db,'a','f','booking','customer')).toMatchObject({makeupCredit:{id:expect.any(String)},reasonIfNone:null});
});
test('a confirmed monthly pass receives one makeup and its monthly usage remains consumed',async()=>{
 f.raw.exec("UPDATE booking_pass_plans SET kind='monthly',count=NULL,monthly_limit=1 WHERE id='plan'");
 await setup();
 expect(await absence(f.db,'a','f','booking','customer')).toMatchObject({makeupCredit:{id:expect.any(String)},reasonIfNone:null});
 await returnEventEntitlement(f.db,'a','booking');
 expect(f.raw.prepare('SELECT consumed_at,returned_at FROM event_booking_entitlement_uses').get()).toMatchObject({consumed_at:expect.any(String),returned_at:null});
});
test.each([false,true])('absence of a makeup booking restores only the original credit with its original expiry (legacy=%s)',async legacy=>{
 await setup();
 const first=(await absence(f.db,'a','f','booking','customer')).makeupCredit as {id:string;expires_at:string};
 f.raw.exec("INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,is_active) VALUES('next','class','2030-01-11T01:00:00Z','2030-01-11T02:00:00Z',10,1)");
 let replacement=(await useMakeup(f.db,'a','f',first.id,'next','use-1')).bookingId!;
 for(let i=0;i<2;i++){
  if(legacy)f.raw.prepare("UPDATE event_bookings SET event_snapshot_json=json_remove(event_snapshot_json,'$.makeupCreditId') WHERE id=?").run(replacement);
  const results=await Promise.all([absence(f.db,'a','f',replacement,'customer'),absence(f.db,'a','f',replacement,'customer')]);
  for(const result of results)expect(result).toMatchObject({makeupCredit:{id:first.id,status:'open',expires_at:first.expires_at},reasonIfNone:null});
  expect(await absence(f.db,'a','f',replacement,'customer')).toMatchObject({makeupCredit:{id:first.id,expires_at:first.expires_at},reasonIfNone:null});
  expect(credits()).toEqual({n:1});expect(remaining()).toEqual({remaining:0});
  const old=replacement;
  replacement=(await useMakeup(f.db,'a','f',first.id,'next',`reuse-${i}`)).bookingId!;
  expect(await absence(f.db,'a','f',old,'customer')).toMatchObject({makeupCredit:null,reasonIfNone:'makeup_already_used'});
 }
});

test('a revoked credit on a legacy replacement still prevents new issuance',async()=>{
 await setup();
 const first=(await absence(f.db,'a','f','booking','customer')).makeupCredit as {id:string};
 f.raw.exec("INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,is_active) VALUES('next','class','2030-01-11T01:00:00Z','2030-01-11T02:00:00Z',10,1)");
 const replacement=(await useMakeup(f.db,'a','f',first.id,'next','revoked-use')).bookingId!;
 f.raw.prepare("UPDATE event_bookings SET event_snapshot_json=json_remove(event_snapshot_json,'$.makeupCreditId') WHERE id=?").run(replacement);
 f.raw.prepare("UPDATE booking_makeup_credits SET status='revoked' WHERE id=?").run(first.id);
 expect(await absence(f.db,'a','f',replacement,'customer')).toMatchObject({makeupCredit:null,reasonIfNone:'makeup_revoked'});
 expect(credits()).toEqual({n:1});
});
