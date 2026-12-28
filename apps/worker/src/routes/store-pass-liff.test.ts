import {afterEach,expect,it,vi} from 'vitest';
import {Hono} from 'hono';
import type {Env} from '../worker-env.js';
import {gapFixture} from '../test-utils/gap1.js';
import {bookingEntitlements} from './booking-entitlements.js';
vi.mock('./booking.js',async original=>({...await original<Record<string,unknown>>(),resolveAccountIdFromLiff:async()=> 'a',verifyCallerLineUserId:async()=> 'Uf',resolveFriendId:async()=> 'f'}));
const fixtures:ReturnType<typeof gapFixture>[]=[];afterEach(()=>{fixtures.splice(0).forEach(d=>d.raw.close());});
it('メニューなしのマイページでは使える券を保持し、予約メニュー指定では対象外にする',async()=>{
 const d=gapFixture();fixtures.push(d);
 d.raw.exec(`INSERT INTO booking_entitlements(id,line_account_id,friend_id,kind,name,remaining,valid_from,expires_at,created_at,updated_at,issuing_store_id,issued_count) VALUES('e','a','f','ticket','店頭券',2,'2020-01-01','2099-01-01','2020-01-01','2020-01-01','store',2)`);
 const a=new Hono<Env>();a.route('/',bookingEntitlements);
 const mine=await a.request('/api/liff/booking/entitlements?liffId=liff-a',{}, {DB:d.db} as Env['Bindings']);
 expect(mine.status).toBe(200);expect((await mine.json<{data:Array<Record<string,unknown>>}>()).data[0]).toMatchObject({remaining:2,usable:true});
 const booking=await a.request('/api/liff/booking/entitlements?liffId=liff-a&menu_id=menu',{}, {DB:d.db} as Env['Bindings']);
 expect(booking.status).toBe(200);expect((await booking.json<{data:Array<Record<string,unknown>>}>()).data[0]).toMatchObject({remaining:2,usable:false,unusableReason:'store_checkout_only'});
});
