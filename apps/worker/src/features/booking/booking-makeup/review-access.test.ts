import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {makeupFixture,staff,testMode} from './test-fixture.js';
import {gapOwner,gapApp,gapCall} from '../../../test-utils/gap1.js';
import {bookingMakeup} from '../../../routes/booking-makeup.js';
import {grantMakeup} from './grant.js';
import {operateMakeup} from './operate.js';
let f:ReturnType<typeof makeupFixture>;
beforeEach(()=>{f=makeupFixture();});afterEach(()=>{f.raw.close();vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();});
function beforeBatch(sql:string):D1Database {const batch=f.db.batch.bind(f.db);return {...f.db,batch:async statements=>{f.raw.exec(sql);return batch(statements);}} as D1Database;}
it.each([
 ["is_active=0",'initial'],["is_active=0",'batch'],
 ["access_level='read_only'",'initial'],["access_level='read_only'",'batch'],
 ["tenant_id='other'",'initial'],["tenant_id='other'",'batch'],
 ["account_scope='accounts'",'initial'],["account_scope='accounts'",'batch'],
])('N6 DBの最新条件 %s が変わった段階 %s で付与を拒否する',async(change,when)=>{
 const sql=`UPDATE staff_members SET ${change} WHERE id='s'`;if(when==='initial')f.raw.exec(sql);
 await expect(grantMakeup(when==='batch'?beforeBatch(sql):f.db,testMode,'a',staff,'denied',f.input)).rejects.toMatchObject({status:when==='initial'?403:409});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get()).toEqual({n:0});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_operations').get()).toEqual({n:0});
});
it.each(['initial','batch'])('N6 DBで管理者からスタッフへ変わった後は古い本人情報でも延長しない %s',async when=>{
 const {credit}=await f.grant(),sql=`UPDATE staff_members SET role='staff',permission_keys='["/booking/bookings"]' WHERE id='o'`;if(when==='initial')f.raw.exec(sql);
 await expect(operateMakeup(when==='batch'?beforeBatch(sql):f.db,testMode,'a',gapOwner,credit.id,'extend',{action:'extend',reason:'休講',expectedVersion:1,expiresAt:'2030-03-01T00:00:00Z'})).rejects.toMatchObject({status:when==='initial'?403:409});
 expect(f.raw.prepare('SELECT status,version FROM booking_makeup_credits').get()).toEqual({status:'open',version:1});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_makeup_operations').get()).toEqual({n:1});
});
it('N6 限定アカウントに明示された予約の担当者は付与できる',async()=>{
 f.raw.exec("UPDATE staff_members SET account_scope='accounts' WHERE id='s';INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('s','a','2030-01-01T00:00:00Z')");
 expect((await f.call('',f.input,'scoped',staff)).status).toBe(201);
});
it('N1 競合をHTTPでも409として返し障害扱いにしない',async()=>{
 const {credit}=await f.grant(),db=beforeBatch("UPDATE booking_makeup_credits SET version=2,status='revoked'");
 const app=gapApp({...f,db},[bookingMakeup],gapOwner,false,testMode);
 const r=await gapCall(app,'/api/booking/admin/makeup-credits/'+credit.id+'/operations?account_id=a','POST',{action:'extend',reason:'休講',expectedVersion:1,expiresAt:'2030-03-01T00:00:00Z'},'lose');
 expect(r.status).toBe(409);expect(await r.json()).toMatchObject({success:false,error:'makeup_conflict'});
});
