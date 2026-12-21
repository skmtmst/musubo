import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createTestD1 } from '../../test-utils/d1-sqlite.js';
import { grantEntitlement } from './booking-entitlements.js';
import { eventEntitlementUse, returnEventEntitlement } from '../../services/event-entitlements.js';
import { absence } from './booking-makeup.js';

vi.mock('../../services/reminder-trigger.js',()=>({cancelByTrigger:vi.fn(async()=>({}))}));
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
