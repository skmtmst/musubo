import { afterEach, expect, it } from 'vitest';
import { gapFixture, gapApp, gapCall } from '../test-utils/gap1.js';
import { restaurantTest } from './restaurant-test.js';
import { bookingPassPlans } from './booking-pass-plans.js';
import { bookingEntitlements } from './booking-entitlements.js';
const d = gapFixture();
afterEach(() => d.raw.close());
it('作成・販売・付与・店頭使用・取消を実ルートで通す', async () => {
 d.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='t'; INSERT INTO rt_organizations(id,account_id,name,tenant_id) VALUES('org','a','店','t'); INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','本店','main','a');`);
 const app = gapApp(d, [restaurantTest, bookingPassPlans, bookingEntitlements], undefined, false, {RESTAURANT_TEST_ENABLED:'true',DEPLOY_ENV:'test'});
 async function call(path:string, method='GET', body?:unknown, key=crypto.randomUUID()) { const r=await gapCall(app,path,method,body,key); const json=await r.json() as any; expect(r.status,JSON.stringify(json)).toBeLessThan(300); return json.data; }
 const plan=await call('/api/booking/admin/pass-plans?account_id=a','POST',{kind:'ticket',name:'店頭10回券',price:1000,count:10,validDays:180,menuIds:[],allowWithoutPass:true,targetKind:'store_checkout',storeId:'store'});
 await call(`/api/booking/admin/pass-plans/${plan.id}/start?account_id=a`,'POST',{expectedVersion:1});
 const grant=await call('/api/booking/admin/entitlements?account_id=a','POST',{planId:plan.id,friendId:'f',reason:'店頭購入'});
 await call('/api/booking/admin/entitlements?account_id=a','POST',{friendId:'f',kind:'ticket',name:'紙券',remaining:10,validFrom:new Date().toISOString(),expiresAt:new Date(Date.now()+86400000).toISOString(),reason:'引継ぎ'});
 const path='/api/restaurant-test/reservations/customer-passes';
 const list=await call(`${path}?account_id=a&storeId=store&friendId=f`);
 expect(list.map((x:any)=>x.id)).toEqual([grant.id]);
 const used=await call(`${path}/${grant.id}/use?account_id=a`,'POST',{storeId:'store',friendId:'f'});
 expect(d.raw.prepare('SELECT remaining FROM booking_entitlements WHERE id=?').get(grant.id)).toEqual({remaining:9});
 await call(`${path}/${grant.id}/operations/${used.operation.id}/reverse?account_id=a`,'POST',{storeId:'store',friendId:'f'});
 expect(d.raw.prepare('SELECT remaining FROM booking_entitlements WHERE id=?').get(grant.id)).toEqual({remaining:10});
});
