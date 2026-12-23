import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {makeupFixture,staff} from './test-fixture.js';
import {gapCall} from '../../../test-utils/gap1.js';
import {useMakeup} from '../booking-makeup.js';
import {grantEntitlement} from '../booking-entitlements.js';
import {eventEntitlementUse,returnEventEntitlement} from '../../../services/event-entitlements.js';
let f:ReturnType<typeof makeupFixture>;
beforeEach(()=>{f=makeupFixture();});
afterEach(()=>{f.raw.close();vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();});
const extension={action:'extend',expectedVersion:1,expiresAt:'2030-03-01T00:00:00Z',reason:'休講'};
it.each(['open','expired','used','revoked'])('期限切れと利用不可の券を延長で復活させない %s',async status=>{
 const {credit}=await f.grant();f.raw.prepare('UPDATE booking_makeup_credits SET status=?').run(status);vi.setSystemTime(new Date(f.input.expiresAt));
 const r=await f.call('/'+credit.id+'/operations',extension,'extend');expect(r.status).toBe(409);
 expect(f.raw.prepare('SELECT status,version,expires_at FROM booking_makeup_credits').get()).toEqual({status,version:1,expires_at:f.input.expiresAt});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_operations').get()).toEqual({n:1});
});
it('取消は1回だけ、同じキーの再送と別キーの再取消で権利は増えない',async()=>{
 const {credit}=await f.grant(),path='/'+credit.id+'/operations',body={action:'revoke',expectedVersion:1,reason:'誤付与'};
 expect((await f.call(path,body,'revoke')).status).toBe(200);expect((await f.call(path,body,'revoke')).status).toBe(200);
 expect((await f.call(path,body,'again')).status).toBe(409);
 expect(f.raw.prepare('SELECT status,version FROM booking_makeup_credits').get()).toEqual({status:'revoked',version:2});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_operations').get()).toEqual({n:2});
});
it('履歴が失敗した取消も全て戻り、同じキーで復旧できる',async()=>{
 const {credit}=await f.grant(),path='/'+credit.id+'/operations',body={action:'revoke',expectedVersion:1,reason:'誤付与'};
 f.raw.exec("CREATE TRIGGER fail_history BEFORE INSERT ON booking_makeup_operations BEGIN SELECT RAISE(ABORT,'storage_failure'); END");
 expect((await f.call(path,body,'revoke')).status).toBe(503);
 expect(f.raw.prepare('SELECT status,version FROM booking_makeup_credits').get()).toEqual({status:'open',version:1});
 f.raw.exec('DROP TRIGGER fail_history');expect((await f.call(path,body,'revoke')).status).toBe(200);
});
it('期日前通知は明示ONでもdryRunで、延長・取消に古い通知が残らない',async()=>{
 f.raw.prepare('UPDATE events SET makeup_rule_json=?').run(JSON.stringify({...f.rule,expiryNoticeEnabled:true}));
 const {credit}=await f.grant();expect(f.raw.prepare('SELECT status,dry_run,sent FROM booking_makeup_notices').get()).toEqual({status:'held',dry_run:1,sent:0});
 expect((await f.call('/'+credit.id+'/operations',extension,'extend')).status).toBe(200);
 expect(f.raw.prepare('SELECT status FROM booking_makeup_notices ORDER BY expires_at').all()).toEqual([{status:'canceled'},{status:'held'}]);
 expect((await f.call('/'+credit.id+'/operations',{action:'revoke',expectedVersion:2,reason:'誤付与'},'revoke')).status).toBe(200);
 expect(f.raw.prepare("SELECT COUNT(*) n FROM booking_makeup_notices WHERE status='held'").get()).toEqual({n:0});expect(fetch).not.toHaveBeenCalled();
});
it('削除中の利用と延長・付与を止め、削除後は操作の個人情報を消して履歴を残す',async()=>{
 const {credit}=await f.grant();
 f.raw.exec("INSERT INTO operation_audit(id,target_kind,target_id,friend_id,action,actor_id) VALUES('customer-delete:friend_data:f','customer_deletion','f','f','retryable','o')");
 expect((await f.call('/'+credit.id+'/operations',extension,'extend')).status).toBe(409);
 await expect(useMakeup(f.db,'a','f',credit.id,'target','use')).rejects.toThrow();
 expect(f.raw.prepare('SELECT status FROM booking_makeup_credits').get()).toEqual({status:'open'});
 f.raw.exec("DELETE FROM booking_makeup_credits;DELETE FROM friends WHERE id='f'");
 expect(f.raw.prepare('SELECT friend_id,reason,request_json,before_json,after_json,credit_id FROM booking_makeup_operations').get()).toEqual({friend_id:null,reason:'customer_deleted',request_json:'{"redacted":true}',before_json:null,after_json:'{"redacted":true}',credit_id:null});
 expect((await f.call()).status).toBe(404);
});
it('権限・店舗が変わった後は成功キーの再送でも付与しない',async()=>{
 await f.call('',f.input,'staff',staff);f.raw.exec("UPDATE staff_members SET permission_keys='[]' WHERE id='s'");
 expect((await f.call('',f.input,'staff',staff)).status).toBe(403);
 f.raw.exec("UPDATE staff_members SET tenant_id='other' WHERE id='o'");expect((await f.call()).status).toBe(403);
});
it('履歴を店舗内だけで読めて、別店舗の券は操作できない',async()=>{
 const {credit}=await f.grant();const r=await gapCall(f.app(),'/api/booking/admin/makeup-credits/'+credit.id+'/operations?account_id=a');
 expect(r.status).toBe(200);expect((await r.json() as {data:unknown}).data).toHaveLength(1);
 expect((await gapCall(f.app(),'/api/booking/admin/makeup-credits/'+credit.id+'/operations?account_id=b','POST',extension,'other')).status).toBe(404);
});
it('元欠席から手動付与しても回数の返却と振替を両取りできない',async()=>{
 f.raw.exec(`INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,target_scope_json,event_target_scope_json,status,created_by,created_at,idempotency_key,request_json)
 VALUES('plan','a','ticket','券',0,1,365,'[]','["class"]','on_sale','o','2030-01-01','p','{}');
 INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at) VALUES('b1','a','class','source','f','confirmed','2030-01-01');`);
 const e=(await grantEntitlement(f.db,'a','o','pass',{planId:'plan',friendId:'f',validFrom:'2030-01-01T00:00:00Z',reason:'付与'})).data;
 await (await eventEntitlementUse(f.db,'a','b1',e.id,'2030-01-10T01:00:00Z')).run();
 f.raw.exec("UPDATE event_bookings SET status='cancelled',absence_reported_at='2030-01-01' WHERE id='b1'");
 expect((await f.call('',{...f.input,sourceEventBookingId:'b1'},'source')).status).toBe(201);
 expect((await f.call('',{...f.input,sourceEventBookingId:'b1'},'duplicate')).status).toBe(409);
 await returnEventEntitlement(f.db,'a','b1');expect(f.raw.prepare('SELECT remaining FROM booking_entitlements').get()).toEqual({remaining:0});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get()).toEqual({n:1});
});
it('同じ利用キーの別の回との競合は一方だけ成功する',async()=>{
 const {credit}=await f.grant();f.raw.exec("UPDATE friends SET is_following=1 WHERE id='f';INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,is_active) VALUES('other-slot','class','2030-01-21T01:00:00Z','2030-01-21T02:00:00Z',1,1)");
 const result=await Promise.allSettled([useMakeup(f.db,'a','f',credit.id,'target','same'),useMakeup(f.db,'a','f',credit.id,'other-slot','same')]);
 expect(result.filter(r=>r.status==='fulfilled')).toHaveLength(1);
 expect((result.find(r=>r.status==='rejected') as PromiseRejectedResult).reason.message).toBe('idempotency_conflict');
 expect(f.raw.prepare('SELECT COUNT(*) n FROM event_bookings').get()).toEqual({n:1});
});
it('同じ付与キーの期限後の再送でも最初の結果を返す',async()=>{
 const first=await f.grant();vi.setSystemTime(new Date('2030-04-01T00:00:00Z'));
 const r=await f.call();expect(r.status).toBe(201);expect((await r.json() as {data:unknown}).data).toEqual(first);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get()).toEqual({n:1});
});
it('手動の振替を使った回の取消でも、元の振替1枚だけを元の期限で戻す',async()=>{
 const {credit}=await f.grant();f.raw.exec("UPDATE friends SET is_following=1 WHERE id='f'");
 const used=await useMakeup(f.db,'a','f',credit.id,'target','use');
 expect((await f.call('/'+credit.id+'/operations',{action:'revoke',expectedVersion:2,reason:'取消'},'used-revoke')).status).toBe(409);
 f.raw.prepare("UPDATE event_bookings SET cancelled_by='admin',status='cancelled' WHERE id=?").run(used.bookingId);
 expect(f.raw.prepare('SELECT id,status,version,expires_at FROM booking_makeup_credits').get()).toEqual({id:credit.id,status:'open',version:3,expires_at:f.input.expiresAt});
 f.raw.prepare("UPDATE event_bookings SET status='cancelled' WHERE id=?").run(used.bookingId);
 expect(f.raw.prepare('SELECT COUNT(*) n,MAX(version) version FROM booking_makeup_credits').get()).toEqual({n:1,version:3});
});
