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
it('必須券なしは予約せず席を解放し次の案内を残す',async()=>{
 expect(await acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now})).toMatchObject({kind:'unavailable'});
 expect(f.raw.prepare('SELECT * FROM event_bookings').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT * FROM event_waitlist_promotion_jobs').all()).toHaveLength(1);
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
 expect(await acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now})).toMatchObject({kind:'unavailable'});
 expect(f.raw.prepare('SELECT * FROM event_bookings').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT * FROM event_booking_entitlement_uses').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT * FROM event_waitlist_promotion_jobs').all()).toHaveLength(1);
});
it('事前確認後に券が使い切られても予約・通知を戻して次へ進む',async()=>{
 grantTicket();
 const original=f.db.batch.bind(f.db);
 let changed=false;
 f.db.batch=(async statements=>{
   if(!changed){changed=true;f.raw.exec('UPDATE booking_entitlements SET remaining=0');}
   return original(statements);
 }) as D1Database['batch'];
 expect(await acceptEventWaitlistOffer(f.db,{token,callerLineUserId:'Uf',now})).toMatchObject({kind:'unavailable'});
 expect(f.raw.prepare('SELECT * FROM event_bookings').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT * FROM event_booking_entitlement_uses').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT * FROM event_booking_reminders').all()).toHaveLength(0);
 expect(f.raw.prepare('SELECT * FROM event_waitlist_promotion_jobs').all()).toHaveLength(1);
});
