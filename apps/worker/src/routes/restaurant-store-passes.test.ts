import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {gapFixture,gapApp,gapCall,gapOwner} from '../test-utils/gap1.js';
import {restaurantTest} from './restaurant-test.js';
import {bookingPassPlans} from './booking-pass-plans.js';
import {grantEntitlement,operateEntitlement} from '../features/booking/booking-entitlements.js';
import {deleteCustomerData} from '../services/customer-data-deletion.js';
import {passUnusable} from '../features/booking/booking-pass-plans.js';
let d:ReturnType<typeof gapFixture>,entitlement:string;
beforeEach(async()=>{
 d=gapFixture();vi.stubGlobal('fetch',vi.fn(()=>{throw new Error('external_forbidden')}));
 d.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='t';
 INSERT INTO rt_organizations(id,account_id,name,tenant_id) VALUES('org','a','店','t');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','本店','main','a');
 INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,created_by,created_at,idempotency_key,request_json,target_kind,store_id,status)
 VALUES('plan','a','ticket','ランチ',1000,2,180,'o','2026-12-01','plan','{}','store_checkout','store','on_sale');`);
 d.raw.pragma('foreign_keys=ON');
 entitlement=(await grantEntitlement(d.db,'a','o','grant',{planId:'plan',friendId:'f',reason:'店頭',validFrom:new Date().toISOString()})).data.id;
});
afterEach(()=>{d.raw.close();vi.unstubAllGlobals();});
const app=(staff=gapOwner)=>gapApp(d,[restaurantTest,bookingPassPlans],staff,false,{RESTAURANT_TEST_ENABLED:'true',DEPLOY_ENV:'test'});
const path='/api/restaurant-test/reservations/customer-passes';
it('使用→画面再読込→取消に必要な操作IDを取得でき、マイページと同じ残数を返す',async()=>{
 const a=app(),body={storeId:'store',friendId:'f'};
 const used=await gapCall(a,`${path}/${entitlement}/use?account_id=a`,'POST',body,'key');expect(used.status).toBe(200);
 const result=await (await gapCall(a,`${path}?account_id=a&storeId=store&friendId=f`)).json<{data:Array<{remaining:number;unusableReason:string|null;uses:Array<{id:string}>}>}>();
 expect(result.data[0]).toMatchObject({remaining:1,unusableReason:null,uses:[{id:expect.any(String)}]});
 const undo=await gapCall(a,`${path}/${entitlement}/operations/${result.data[0].uses[0].id}/reverse?account_id=a`,'POST',body,'undo');expect(undo.status).toBe(200);
 expect(d.raw.prepare('SELECT remaining FROM booking_entitlements WHERE id=?').get(entitlement)).toEqual({remaining:2});
});
it('冪等キーなし・権限なし・閲覧のみ・代理の更新は保存しない',async()=>{
 const url=`${path}/${entitlement}/use?account_id=a`,body={storeId:'store',friendId:'f'};
 const noKey=await app().request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});expect(noKey.status).toBe(400);
 expect((await gapCall(app({...gapOwner,role:'staff',permissionKeys:[]}),url,'POST',body)).status).toBe(403);
 expect((await gapCall(app({...gapOwner,readOnly:true}),url,'POST',body)).status).toBe(403);
 expect((await gapCall(gapApp(d,[restaurantTest],gapOwner,true,{RESTAURANT_TEST_ENABLED:'true',DEPLOY_ENV:'test'}),url,'POST',body)).status).toBe(403);
 expect(d.raw.prepare('SELECT count(*) n FROM booking_store_pass_operations').get()).toEqual({n:0});
});
it('販売事業者表記は初回・更新・古い版の競合を扱う',async()=>{
 const a=app(),url='/api/booking/admin/pass-sales-disclosure?account_id=a';
 const body={seller_name:'店',responsible_name:'責任者',address:'住所',phone:'0000000000',email:'example@example.test',refund_policy:'未使用のみ全額',expectedVersion:0};
 expect((await gapCall(a,url,'PUT',body)).status).toBe(200);
 expect((await gapCall(a,url,'PUT',{...body,expectedVersion:1,address:'新住所'})).status).toBe(200);
 expect((await gapCall(a,url,'PUT',{...body,expectedVersion:1})).status).toBe(409);
});
it('予約では対象外だが、店頭券自体は期限まで保持し延長上限を守る',async()=>{
 const row=d.raw.prepare('SELECT * FROM booking_entitlements WHERE id=?').get(entitlement) as any;
 expect(await passUnusable(d.db,{...row,monthRemaining:null},'a','menu',new Date().toISOString())).toBe('store_checkout_only');
 await expect(operateEntitlement(d.db,'a',entitlement,'o','extend',{action:'extend',expiresAt:new Date(Date.now()+181*86400000).toISOString(),reason:'延長',expectedVersion:1})).rejects.toThrow('pass_lifetime_exceeded');
 await expect(grantEntitlement(d.db,'a','o','future',{planId:'plan',friendId:'f',reason:'未来',validFrom:new Date(Date.now()+86400000).toISOString()})).rejects.toThrow('pass_lifetime_exceeded');
});
it('古い管理画面のPUTで店頭区分を黙って予約用へ戻さない',async()=>{
 d.raw.exec("UPDATE booking_pass_plans SET status='draft'");
 const response=await gapCall(app(),'/api/booking/admin/pass-plans/plan?account_id=a','PUT',{kind:'ticket',name:'更新',price:1000,count:2,validDays:180,menuIds:[],allowWithoutPass:true,expectedVersion:1});
 expect(response.status).toBe(200);expect((await response.json<{data:Record<string,unknown>}>()).data).toMatchObject({targetKind:'store_checkout',storeId:'store'});
});

it('別店舗・店舗端末の担当者なし・残り0をHTTPでも拒否する',async()=>{
 const url=`${path}/${entitlement}/use?account_id=a`;
 expect((await gapCall(app(),url,'POST',{storeId:'other',friendId:'f'})).status).toBe(403);
 const device=app({...gapOwner,permissionKeys:['store.device','/restaurant-test/reservations']});
 expect((await gapCall(device,url,'POST',{storeId:'store',friendId:'f'})).status).toBe(400);
 d.raw.exec('UPDATE booking_entitlements SET remaining=0');
 expect((await gapCall(app(),url,'POST',{storeId:'store',friendId:'f'})).status).toBe(409);
});
it('正式な顧客データ削除を通しても残回数と利用履歴を保持する',async()=>{
 await gapCall(app(),`${path}/${entitlement}/use?account_id=a`,'POST',{storeId:'store',friendId:'f'});
 await deleteCustomerData({DB:d.db},{kind:'friend_data',id:'f',accountId:'a',friendId:'f',lineUserId:'Uf'},'o');
 expect(d.raw.prepare('SELECT friend_id,remaining FROM booking_entitlements WHERE id=?').get(entitlement)).toEqual({friend_id:null,remaining:1});
 expect(d.raw.prepare('SELECT friend_id,friend_id_history FROM booking_store_pass_operations').get()).toEqual({friend_id:null,friend_id_history:'f'});
});

it('スタイル変更後も購入済み券の使用・取消はでき、予約の新規作成は閉じる',async()=>{
 d.raw.exec(`UPDATE tenants SET feature_packs='[]' WHERE id='t'; INSERT INTO account_styles(line_account_id,style,selected_at,updated_at) VALUES('a','ec','2026-12-01','2026-12-01')`);
 const a=app(),body={storeId:'store',friendId:'f'};
 const used=await gapCall(a,`${path}/${entitlement}/use?account_id=a`,'POST',body,'style-use');expect(used.status).toBe(200);
 const id=(await used.json<{data:{operation:{id:string}}}>()).data.operation.id;
 expect((await gapCall(a,`${path}/${entitlement}/operations/${id}/reverse?account_id=a`,'POST',body,'style-undo')).status).toBe(200);
 expect((await gapCall(a,'/api/restaurant-test/reservations/manual?account_id=a','POST',{storeId:'store'})).status).toBe(404);
});
