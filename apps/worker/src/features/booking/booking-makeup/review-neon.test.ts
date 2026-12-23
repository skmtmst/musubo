import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {makeupFixture,staff,testMode} from './test-fixture.js';
import {gapOwner} from '../../../test-utils/gap1.js';
import {grantMakeup} from './grant.js';
import {operateMakeup} from './operate.js';
import {absence,useMakeup,expireMakeup} from '../booking-makeup.js';
let f:ReturnType<typeof makeupFixture>;
beforeEach(()=>{f=makeupFixture();});
afterEach(()=>{f.raw.close();vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();});
const extend={action:'extend',expectedVersion:1,expiresAt:'2030-03-01T00:00:00Z',reason:'休講'};
const revoke={action:'revoke',expectedVersion:1,reason:'誤付与'};
function beforeBatch(change:()=>void):D1Database {const batch=f.db.batch.bind(f.db);return {...f.db,batch:async statements=>{change();return batch(statements);}} as D1Database;}
it('N1 更新直前の別操作に負けたら503でなく409、権利と履歴を追加しない',async()=>{
 const {credit}=await f.grant();
 const db=beforeBatch(()=>{f.raw.prepare("UPDATE booking_makeup_credits SET version=2,status='revoked' WHERE id=?").run(credit.id);});
 await expect(operateMakeup(db,testMode,'a',gapOwner,credit.id,'lose',extend)).rejects.toMatchObject({status:409,code:'makeup_conflict'});
 expect(f.raw.prepare('SELECT status,version FROM booking_makeup_credits').get()).toEqual({status:'revoked',version:2});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_operations').get()).toEqual({n:1});
});
it('N2 付与も延長もUTCへ正規化し、実際の期限順に並べる',async()=>{
 await f.grant('later',{...f.input,expiresAt:'2030-02-10T14:59:59.999Z'});
 const {credit}=await f.grant('earlier',{...f.input,expiresAt:'2030-02-10T20:00:00+09:00'});
 expect(f.raw.prepare('SELECT id,expires_at FROM booking_makeup_credits ORDER BY expires_at,id').all()[0]).toEqual({id:credit.id,expires_at:'2030-02-10T11:00:00.000Z'});
 const r=await f.call('/'+credit.id+'/operations',{...extend,expiresAt:'2030-03-01T09:00:00+09:00'},'extend');expect(r.status).toBe(200);
 expect(f.raw.prepare('SELECT expires_at FROM booking_makeup_credits WHERE id=?').get(credit.id)).toEqual({expires_at:'2030-03-01T00:00:00.000Z'});
 vi.setSystemTime(new Date('2031-01-01T00:00:00Z'));await expireMakeup(f.db);expect(f.raw.prepare("SELECT COUNT(*) n FROM booking_makeup_credits WHERE status='open'").get()).toEqual({n:0});
});
it.each(['2030-02-10T12:00:00+15:00','2030-02-10T12:00:00-14:01','2030-02-10T24:00:00Z','2030-02-10T12:60:00Z','2030-02-10T12:00:60Z','2030-02-30T12:00:00Z','9999-12-31T23:59:59-14:00'])('N2 DBで扱えない期限を拒否する %s',async expiresAt=>{
 expect((await f.call('',{...f.input,expiresAt})).status).toBe(400);expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get()).toEqual({n:0});
});
it.each(['2030-02-10T00:00:00+14:00','2030-02-10T00:00:00-14:00','2030-02-10T00:00:00.1Z'])('N2 有効な時差の境界をUTCへそろえる %s',async expiresAt=>{
 const {credit}=await f.grant('offset',{...f.input,expiresAt});
 expect(f.raw.prepare('SELECT expires_at,julianday(expires_at) instant FROM booking_makeup_credits WHERE id=?').get(credit.id)).toMatchObject({expires_at:new Date(expiresAt).toISOString(),instant:expect.any(Number)});
});
it.each(['manual','absence'])('N3 誤付与の取消後は月上限を空けて正しい振替を渡せる %s',async kind=>{
 f.raw.prepare('UPDATE events SET makeup_rule_json=?').run(JSON.stringify({...f.rule,monthlyCap:1}));
 const {credit}=await f.grant();expect((await f.call('/'+credit.id+'/operations',revoke,'revoke')).status).toBe(200);
 if(kind==='manual')expect((await f.call('',f.input,'corrected',staff)).status).toBe(201);
 else {f.raw.exec("INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at) VALUES('b','a','class','source','f','confirmed','2030-01-01')");expect(await absence(f.db,'a','f','b','customer')).toMatchObject({makeupCredit:{id:expect.any(String)},reasonIfNone:null});}
 expect(f.raw.prepare("SELECT COUNT(*) n FROM booking_makeup_credits WHERE status<>'revoked'").get()).toEqual({n:1});
 expect((await f.call('',f.input,'excess',staff)).status).toBe(409);
});
it.each(['requested','confirmed'])('N4 元の申込が確定してから欠席した場合だけ付与する %s',async status=>{
 f.raw.prepare("INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at) VALUES('b','a','class','source','f',?,'2030-01-01')").run(status);
 await absence(f.db,'a','f','b','customer',false);
 expect((await f.call('',{...f.input,sourceEventBookingId:'b'},'source')).status).toBe(status==='confirmed'?201:409);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get()).toEqual({n:status==='confirmed'?1:0});
});
it('N4 初期確認後に欠席前の確定記録が変わればbatchでも発行を止める',async()=>{
 f.raw.exec("INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at) VALUES('b','a','class','source','f','confirmed','2030-01-01')");await absence(f.db,'a','f','b','customer',false);
 const db=beforeBatch(()=>{f.raw.exec("UPDATE event_booking_transition_runs SET before_json=json_set(before_json,'$.status','requested') WHERE booking_id='b'");});
 await expect(grantMakeup(db,testMode,'a',gapOwner,'source',{...f.input,sourceEventBookingId:'b'})).rejects.toMatchObject({status:409});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get()).toEqual({n:0});
});
it('N5 振替予約の取消で元の通知予定1件だけをheldへ戻す',async()=>{
 f.raw.prepare('UPDATE events SET makeup_rule_json=?').run(JSON.stringify({...f.rule,expiryNoticeEnabled:true}));f.raw.exec("UPDATE friends SET is_following=1 WHERE id='f'");
 const {credit}=await f.grant(),used=await useMakeup(f.db,'a','f',credit.id,'target','use');
 expect(f.raw.prepare('SELECT status FROM booking_makeup_notices').get()).toEqual({status:'canceled'});
 f.raw.prepare("UPDATE event_bookings SET cancelled_by='admin',status='cancelled' WHERE id=?").run(used.bookingId);
 expect(f.raw.prepare('SELECT status,dry_run,sent FROM booking_makeup_notices').all()).toEqual([{status:'held',dry_run:1,sent:0}]);expect(fetch).not.toHaveBeenCalled();
});
it.each(['initial','batch'])('N6 DBが/events単独へ変わったスタッフは付与できない %s',async when=>{
 const remove=()=>f.raw.exec("UPDATE staff_members SET permission_keys='[\"/events\"]' WHERE id='s'");if(when==='initial')remove();
 await expect(grantMakeup(when==='batch'?beforeBatch(remove):f.db,testMode,'a',staff,'staff',f.input)).rejects.toMatchObject({status:when==='initial'?403:409});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get()).toEqual({n:0});
});
it.each(['grant','extend','revoke'])('N6 空白だけの理由で権利も履歴も変えない %s',async action=>{
 const {credit}=await f.grant(),path='/'+credit.id+'/operations';
 const r=action==='grant'?await f.call('',{...f.input,reason:'  \n\t '},'blank'):await f.call(path,{...extend,action,reason:'  \n\t '},'blank');
 expect(r.status).toBe(400);expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_operations').get()).toEqual({n:1});expect(f.raw.prepare('SELECT status,version FROM booking_makeup_credits').get()).toEqual({status:'open',version:1});
});
