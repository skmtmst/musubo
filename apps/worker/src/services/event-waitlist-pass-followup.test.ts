import { afterEach, beforeEach, expect, it } from 'vitest';
import { acceptedFixture, now, token } from './event-waitlist-test-utils/accepted-fixture.js';
import { acceptEventWaitlistOffer } from './event-waitlist.js';
let f: ReturnType<typeof acceptedFixture>;
beforeEach(() => {
 f=acceptedFixture();
 f.raw.exec(`UPDATE event_waitlist SET status='offered',party_size=1,offer_expires_at='2099-06-02T00:00:00Z';
 INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,event_target_scope_json,allow_without_pass,status,created_by,created_at,idempotency_key,request_json)
 VALUES('p','a','ticket','券',0,1,3650,'[]',0,'on_sale','operator','2026-01-01','pass','{}');`);
});
afterEach(()=>f.raw.close());
it('必須券なしは期限内の席を残し購入後の再承諾を許す',async()=>{
 expect(await acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now})).toMatchObject({kind:'pass_required'});
 expect(f.raw.prepare('SELECT * FROM event_bookings').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT * FROM event_waitlist_promotion_jobs').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT status,offer_expires_at FROM event_waitlist').get()).toEqual({status:'offered',offer_expires_at:'2099-06-02T00:00:00Z'});
 grantTicket();
 expect(await acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now})).toMatchObject({kind:'accepted'});
});
it('本人の有効な必須券を予約と一緒に1回消化し再承諾で減らさない',async()=>{
 grantTicket();
 for(let i=0;i<2;i++)expect(await acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now})).toMatchObject({kind:'accepted',newlyConverted:i===0});
 expect(f.raw.prepare('SELECT remaining FROM booking_entitlements').get()).toEqual({remaining:0});
 expect(f.raw.prepare('SELECT * FROM event_booking_entitlement_uses').all()).toHaveLength(1);
});

function grantTicket() {
 f.raw.exec(`INSERT INTO booking_entitlements(id,line_account_id,friend_id,plan_id,kind,name,remaining,valid_from,expires_at,status,created_at,updated_at)
 VALUES('ticket','a','f','p','ticket','券',1,'2026-01-01','2100-01-01','active','2026-01-01','2026-01-01');`);
}

it.each(['empty','expired','other-friend','scope','group'])('使えない券・人数は繰上げない: %s',async kind=>{
 grantTicket();
 if(kind==='empty')f.raw.exec('UPDATE booking_entitlements SET remaining=0');
 if(kind==='expired')f.raw.exec("UPDATE booking_entitlements SET expires_at='2099-06-01T00:00:00Z'");
 if(kind==='other-friend')f.raw.exec("UPDATE booking_entitlements SET friend_id='next'");
 if(kind==='scope'){
   f.raw.exec(`UPDATE booking_pass_plans SET event_target_scope_json='["other-event"]';
   INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,event_target_scope_json,allow_without_pass,status,created_by,created_at,idempotency_key,request_json)
   VALUES('required','a','ticket','必須券',0,1,30,'[]',0,'on_sale','operator','2026-01-01','required','{}');`);
 }
 if(kind==='group')f.raw.exec('UPDATE event_waitlist SET party_size=2');
 expect(await acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now})).toMatchObject({kind:kind==='group'?'unavailable':'pass_required'});
 expect(f.raw.prepare('SELECT * FROM event_bookings').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT * FROM event_booking_entitlement_uses').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT * FROM event_waitlist_promotion_jobs').all()).toHaveLength(kind==='group'?1:0);
 expect(f.raw.prepare('SELECT status FROM event_waitlist').get()).toEqual({status:kind==='group'?'expired':'offered'});
});
it('事前確認後に券が使い切られたら予約・通知を戻して期限まで席を残す',async()=>{
 grantTicket();
 const original=f.db.batch.bind(f.db);
 let changed=false;
 f.db.batch=(async statements=>{
   if(!changed){changed=true;f.raw.exec('UPDATE booking_entitlements SET remaining=0');}
   return original(statements);
 }) as D1Database['batch'];
 expect(await acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now})).toMatchObject({kind:'pass_required'});
 expect(f.raw.prepare('SELECT * FROM event_bookings').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT * FROM event_booking_entitlement_uses').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT * FROM event_booking_reminders').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT * FROM event_waitlist_promotion_jobs').all()).toHaveLength(0);
});

it.each([1,5])('並列承諾は両方成功し残%s回の券を1回だけ消化する',async remaining=>{
 grantTicket(); f.raw.prepare('UPDATE booking_entitlements SET remaining=?').run(remaining);
 const results=await Promise.all([0,1].map(()=>acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now})));
 expect(results.map(r=>r.kind)).toEqual(['accepted','accepted']);
 expect(results.map(r=>r.kind==='accepted'&&r.newlyConverted).sort()).toEqual([false,true]);
 expect(f.raw.prepare('SELECT remaining FROM booking_entitlements').get()).toEqual({remaining:remaining-1});
 expect(f.raw.prepare('SELECT * FROM event_booking_entitlement_uses').all()).toHaveLength(1);
});
it('最後の1回が直前に消えたら2枚目の有効券を取り直す',async()=>{
 grantTicket();
 f.raw.exec(`INSERT INTO booking_entitlements(id,line_account_id,friend_id,plan_id,kind,name,remaining,valid_from,expires_at,status,created_at,updated_at)
 VALUES('ticket2','a','f','p','ticket','券2',5,'2026-01-01','2101-01-01','active','2026-01-01','2026-01-01');`);
 const original=f.db.batch.bind(f.db); let changed=false;
 f.db.batch=(async statements=>{
   if(!changed){changed=true;f.raw.exec("UPDATE booking_entitlements SET remaining=0 WHERE id='ticket'");}
   return original(statements);
 }) as D1Database['batch'];
 expect(await acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now})).toMatchObject({kind:'accepted',newlyConverted:true});
 expect(f.raw.prepare("SELECT remaining FROM booking_entitlements WHERE id='ticket2'").get()).toEqual({remaining:4});
 expect(f.raw.prepare('SELECT entitlement_id FROM event_booking_entitlement_uses').get()).toEqual({entitlement_id:'ticket2'});
});
it('複数人の承諾直前に券必須へ変わってもacceptedを残さず次へ進む',async()=>{
 grantTicket(); f.raw.exec('UPDATE booking_pass_plans SET allow_without_pass=1; UPDATE event_waitlist SET party_size=2');
 const original=f.db.batch.bind(f.db); let changed=false;
 f.db.batch=(async statements=>{
   if(!changed){changed=true;f.raw.exec('UPDATE booking_pass_plans SET allow_without_pass=0');}
   return original(statements);
 }) as D1Database['batch'];
 expect(await acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now})).toMatchObject({kind:'unavailable'});
 expect(f.raw.prepare('SELECT status FROM event_waitlist').get()).toEqual({status:'expired'});
 expect(f.raw.prepare('SELECT * FROM event_waitlist_promotion_jobs').all()).toHaveLength(1);
 expect(f.raw.prepare('SELECT * FROM event_bookings').all()).toHaveLength(0);
});
it('券なしで再承諾を待っても期限ちょうどで席を解放する',async()=>{
 await acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now});
 expect(await acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now:new Date('2099-06-02T00:00:00Z')})).toEqual({kind:'expired'});
 expect(f.raw.prepare('SELECT * FROM event_waitlist_promotion_jobs').all()).toHaveLength(1);
});

it.each(['duplicate','friend-limit','capacity'])('有効券ありの%sは券不足として案内せず、不要な再試行もしない',async reason=>{
 grantTicket(); f.raw.exec("UPDATE booking_entitlements SET remaining=5");
 if(reason==='capacity')f.raw.exec('UPDATE event_slots SET capacity=0');
 else {
  if(reason==='friend-limit') f.raw.exec(`UPDATE events SET max_bookings_per_friend=1;
   INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity) VALUES('other-slot','e','2099-06-03T01:00:00Z','2099-06-03T03:00:00Z',4);`);
  f.raw.prepare(`INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,identity_key,status,party_size,answer_snapshot_json,requested_at)
   VALUES('already','a','e',?,'f','f','confirmed',1,'{}','2099-05-31T00:00:00Z')`).run(reason==='duplicate'?'s':'other-slot');
 }
 const original=f.db.batch.bind(f.db);let batches=0;
 f.db.batch=(async statements=>{batches++;return original(statements);}) as D1Database['batch'];
 expect(await acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now})).toEqual({kind:'unavailable'});
 expect(batches).toBe(1);
 expect(f.raw.prepare('SELECT remaining FROM booking_entitlements').get()).toEqual({remaining:5});
 expect(f.raw.prepare('SELECT * FROM event_booking_entitlement_uses').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM event_bookings').get()).toEqual({n:reason==='capacity'?0:1});
});
