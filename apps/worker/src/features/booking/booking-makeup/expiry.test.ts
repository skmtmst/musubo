import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {gapCall} from '../../../test-utils/gap1.js';
import {absence,makeupRule} from '../booking-makeup.js';
import {eventBookingMakeupView} from '../../../routes/events/history-makeup.js';
import {makeupFixture} from './test-fixture.js';
let f:ReturnType<typeof makeupFixture>;
beforeEach(()=>{f=makeupFixture();});afterEach(()=>{f.raw.close();vi.useRealTimers();vi.unstubAllGlobals();});
it.each([
 ['2030-01-31T15:00:00Z','2030-03-31T14:59:59.999Z'],
 ['2031-12-31T14:00:00Z','2032-01-31T14:59:59.999Z'],
 ['2032-01-20T01:00:00Z','2032-02-29T14:59:59.999Z'],
])('翌月末期限は元の回の日本の月で計算し案内と一致 %s',async(start,expiry)=>{
 const rule={...f.rule,expiryMode:'end_of_next_month'};
 f.raw.prepare('UPDATE events SET makeup_rule_json=?').run(JSON.stringify(rule));f.raw.prepare("UPDATE event_slots SET starts_at=? WHERE id='source'").run(start);
 f.raw.exec("INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at) VALUES('booking','a','class','source','f','confirmed','2030-01-01')");
 const result=await absence(f.db,'a','f','booking','customer');expect(result.makeupCredit).toMatchObject({expires_at:expiry});
 const preview=eventBookingMakeupView({_makeup_rule_json:JSON.stringify(rule),_makeup_starts_at:start},Date.now());expect(preview).toHaveProperty('makeup.valid_until',expiry);
});
it.each(['forever',null,1])('期限の新方式は不正値を受け付けない %s',expiryMode=>{expect(()=>makeupRule({...f.rule,expiryMode})).toThrow('invalid_makeup_rule');});
it('期限の新方式と通知ONの保存は試験の明示ONだけ',async()=>{
 const path='/api/events/admin/class/makeup-rule?account_id=a',b={rule:{...f.rule,expiryMode:'end_of_next_month',expiryNoticeEnabled:true},expectedRevision:1};
 expect((await gapCall(f.app(undefined,{DEPLOY_ENV:'production',BOOKING_MAKEUP_TEST_ENABLED:'true'}),path,'PUT',b)).status).toBe(503);
 expect((await gapCall(f.app(),path,'PUT',b)).status).toBe(200);
});
