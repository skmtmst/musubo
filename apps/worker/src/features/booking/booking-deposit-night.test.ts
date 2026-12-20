import { afterEach, beforeEach, expect, test } from 'vitest';
import { gapFixture, gapApp, gapCall } from '../../test-utils/gap1.js';
import { bookingGap3 } from '../../routes/booking-gap3.js';
import { depositEstimate, validDeposit } from './booking-deposit.js';
import { getAvailability } from '../../services/availability.js';
let d: ReturnType<typeof gapFixture>;
const rule={kind:'percent',value:30,conditions:{always:false,minPeople:null,weekdays:[5,6],timeBand:'17:00-24:00'},expectedVersion:0,inherit:false};
beforeEach(()=>{d=gapFixture();d.raw.prepare('INSERT INTO booking_deposit_rules(account_id,scope_id,rule_json,inherit,updated_at) VALUES(?,?,?,0,?)').run('a','menu',JSON.stringify(rule),'2026-12-11');});
afterEach(()=>d.raw.close());
test('画面の条件をPUTし、GETで同じ条件を読み戻せる',async()=>{
 d.raw.exec('DELETE FROM booking_deposit_rules');
 const app=gapApp(d,[bookingGap3]);const path='/api/booking/admin/menus/menu/deposit?account_id=a';
 const saved=await gapCall(app,path,'PUT',rule);expect(saved.status).toBe(200);
 expect(await (await gapCall(app,path)).json()).toMatchObject({data:{conditions:rule.conditions}});
});
test.each([
 ['2026-12-11T16:59:00+09:00',0],['2026-12-11T17:00:00+09:00',2520],
 ['2026-12-11T23:59:59+09:00',2520],['2026-12-12T00:00:00+09:00',0],
 ['2026-12-12T17:00:00+09:00',2520],['2026-12-12T23:59:59+09:00',2520],
 ['2026-12-13T00:00:00+09:00',0],['2026-12-13T17:00:00+09:00',0],
 ['2026-12-10T17:00:00+09:00',0],['2026-12-11T08:00:00Z',2520],
])('日本時間・暦日の夜の境界 %s',async(starts,amount)=>{
 expect((await depositEstimate(d.db,'a','menu',8400,starts,1,'Asia/Tokyo')).amount).toBe(amount);
});
test('閉店までの枠だけを受け付ける既存の営業時間判定を保つ',async()=>{
 d.raw.exec(`UPDATE booking_settings SET business_hours_configured=1,booking_window_days=60,cutoff_minutes_before=0;
 INSERT INTO booking_business_hours(id,booking_settings_id,weekday,start_time,end_time) VALUES('friday','settings',5,'16:00','22:00');
 INSERT INTO staff_shifts(id,staff_id,work_date,start_time,end_time) VALUES('shift','bs','2026-12-11','16:00','23:00');`);
 const result=await getAvailability(d.db,{lineAccountId:'a',menuId:'menu',from:'2026-12-11',to:'2026-12-11',now:new Date('2026-12-01T00:00:00Z'),minLeadTimeMinutes:0});
 const slots=result.by_staff.flatMap(s=>s.slots);
 expect(slots.length).toBeGreaterThan(0);
 expect(slots.every(s=>s.end<='22:00')).toBe(true);
 expect(slots.some(s=>s.start==='21:00'&&s.end==='22:00')).toBe(true);
 expect((await depositEstimate(d.db,'a','menu',8400,'2026-12-11T21:00:00+09:00')).amount).toBe(2520);
});
test.each(['24:00-24:00','17:00-24:01','24:00-23:00','17:00-02:00','22:00-18:00','17:00-17:00'])('日終端以外の24時は保存しない: %s',timeBand=>{
 expect(()=>validDeposit({...rule,conditions:{...rule.conditions,timeBand}})).toThrow();
});

test('既存の任意時間帯18〜22時も保存でき、開始以上・終了未満を保つ',async()=>{
 const custom={...rule,conditions:{...rule.conditions,timeBand:'18:00-22:00'}};
 expect(()=>validDeposit(custom)).not.toThrow();
 d.raw.prepare('UPDATE booking_deposit_rules SET rule_json=?').run(JSON.stringify(custom));
 for(const [time,amount] of [['17:59',0],['18:00',2520],['21:59',2520],['22:00',0]] as const)
  expect((await depositEstimate(d.db,'a','menu',8400,`2026-12-11T${time}:00+09:00`)).amount).toBe(amount);
});
