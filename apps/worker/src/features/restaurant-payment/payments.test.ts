import {createHmac} from 'node:crypto';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {gapFixture,gapApp,gapCall,gapOwner} from '../../test-utils/gap1.js';
import {restaurantPayments} from '../../routes/restaurant-payments.js';
import {recoverRestaurantPayments} from './recovery.js';
import {expireRestaurantHolds} from '../../services/restaurant-booking.js';
import {bookingStripeWebhook} from '../../routes/booking-stripe-webhook.js';
const env={DEPLOY_ENV:'staging',RESTAURANT_TEST_ENABLED:'true',BOOKING_STRIPE_TEST_ENABLED:'true',BOOKING_STRIPE_TEST_SECRET_KEY:'sk_test_fixture',BOOKING_STRIPE_TEST_RETURN_ORIGIN:'https://preview.example.test',BOOKING_STRIPE_TEST_CONNECT_WEBHOOK_SECRET:'whsec_fixture'};
const root='/api/restaurant-test/payments';
const policy={kind:'percent',value:30,conditions:{minPeople:null,weekdays:null,timeBand:null},cancellation:{enabled:true,version:1,tiers:[{beforeHours:24,percent:0},{beforeHours:0,percent:50}],noShowPercent:100}};
let f:ReturnType<typeof gapFixture>;
let eventCreatedAt:number;
const app=(bindings=env,staff=gapOwner,impersonation=false)=>gapApp(f,[restaurantPayments,bookingStripeWebhook],staff,impersonation,bindings);
const call=(path:string,body?:unknown,key='request',method='POST')=>gapCall(app(),root+path+'?account_id=a',method,body,key);
const read=()=>f.raw.prepare('SELECT * FROM restaurant_reservation_payments').get() as {id:string;status:string;version:number;checkout_id:string;payment_intent_id:string;refunded_amount:number};
const checkout=()=>call('/reservations/res/checkout',{expectedVersion:1,policyAccepted:true});
async function paid(event='evt_paid',change:Record<string,unknown>={},type='checkout.session.completed'){
 const p=read(),o=f.raw.prepare("SELECT * FROM booking_stripe_test_operations WHERE target_id=? AND kind='checkout'").get(p.id) as {id:string;request_json:string};
 const s=JSON.parse(o.request_json);
 const object={id:p.checkout_id,object:'checkout.session',livemode:false,mode:'payment',status:'complete',payment_status:'paid',customer:s.customer,amount_total:2520,currency:'jpy',payment_intent:'pi_paid',...change};
 const t=Math.floor(Date.now()/1000),raw=JSON.stringify({id:event,account:'acct_fixture',api_version:'2024-06-20',created:eventCreatedAt,type,livemode:false,data:{object}});
 return app().request('/api/booking/stripe-test/webhook',{method:'POST',body:raw,headers:{'stripe-signature':`t=${t},v1=${createHmac('sha256','whsec_fixture').update(t+'.'+raw).digest('hex')}`}});
}
beforeEach(()=>{
 // 通知本文の作成時刻は固定し、署名の時刻だけを送信ごとに作る。
 eventCreatedAt=Math.floor(Date.now()/1000);
 f=gapFixture();f.raw.exec("UPDATE tenants SET feature_packs='[\"restaurant\"]' WHERE id='t'");
 f.raw.exec(`INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','店');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','店','s','a');
 INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('table','store','t','卓','table',4);
 INSERT INTO rt_menu_items(id,store_id,kind,name,price,duration_minutes) VALUES('course','store','course','コース',4200,120);
 INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,table_id,course_id,status,hold_expires_at)
 VALUES('res','store','line','見本','Uf',2,'2027-12-25T10:00:00.000Z','2027-12-25T12:00:00.000Z','table','course','pending',strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'));
 INSERT INTO booking_payment_connections(line_account_id,provider,provider_account_id,test_mode,connected_at) VALUES('a','stripe','acct_fixture',1,'2026-12-21');`);
 f.raw.prepare("INSERT INTO restaurant_payment_policies VALUES('store','',?,1,'o','2026-12-21')").run(JSON.stringify(policy));
 vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
  const p=new URLSearchParams(String(init?.body??'')),id=p.get('metadata[operation_id]')!;
  if(String(url).endsWith('/customers'))return Response.json({id:'cus_'+id.replaceAll('-',''),object:'customer',livemode:false,metadata:{operation_id:id}});
  if(String(url).endsWith('/refunds'))return Response.json({id:'re_'+id.replaceAll('-',''),object:'refund',status:'succeeded',payment_intent:p.get('payment_intent'),amount:Number(p.get('amount')),currency:'jpy',metadata:{operation_id:id}});
  return Response.json({id:'cs_test_'+id.replaceAll('-',''),object:'checkout.session',livemode:false,mode:'payment',status:'open',customer:p.get('customer'),amount_total:Number(p.get('line_items[0][price_data][unit_amount]')),currency:'jpy',url:'https://checkout.stripe.com/c/pay/test',metadata:{operation_id:id}});
 }));
});
afterEach(()=>{f.raw.close();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();});
it('8400円の30%は2520円。入金確認で席を確定し、重複受信は処理済みを返す',async()=>{
 const response=await checkout();expect(response.status,await response.clone().text()).toBe(201);
 expect(await response.json()).toMatchObject({data:{payment:{amountTotal:8400,depositAmount:2520,balanceDue:5880,status:'pending'}}});
 expect(f.raw.prepare("SELECT status FROM rt_reservations WHERE id='res'").get()).toEqual({status:'pending'});
 expect(()=>f.raw.exec("UPDATE rt_reservations SET status='confirmed' WHERE id='res'")).toThrow('restaurant_payment_operation_required');
 expect((await paid()).status).toBe(200);expect((await paid()).status).toBe(200);
 expect((await paid('evt_paid',{amount_total:2521})).status).toBe(409);
 expect(read().status).toBe('paid');expect(f.raw.prepare("SELECT status FROM rt_reservations WHERE id='res'").get()).toEqual({status:'confirmed'});
 expect(fetch).toHaveBeenCalledTimes(2);
});
it('同じ要求と同時2本で外部送信を二重にせず、別キーも二重請求できない',async()=>{
 const r=await Promise.all([checkout(),checkout()]);expect(r.map(x=>x.status).every(x=>[200,201,409].includes(x))).toBe(true);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM restaurant_reservation_payments').get()).toEqual({n:1});
 expect(fetch).toHaveBeenCalledTimes(2);expect((await checkout()).status).toBe(200);
 expect((await call('/reservations/res/checkout',{expectedVersion:1,policyAccepted:true},'different')).status).toBe(409);expect(fetch).toHaveBeenCalledTimes(2);
});
it('期限内取消と全額返金は別状態。二重返金をしない',async()=>{
 expect((await checkout()).status).toBe(201);await paid();const p=read();
 expect((await call('/'+p.id+'/cancel',{expectedVersion:p.version,kind:'customer'},'cancel')).status).toBe(200);expect(read().status).toBe('refund_required');
 const body={expectedVersion:read().version,reason:'期限内取消',confirmed:true,confirmedIrreversible:true};
 expect((await call('/'+p.id+'/refund',body,'refund')).status).toBe(200);expect(read()).toMatchObject({status:'refunded',refunded_amount:2520});
 expect((await call('/'+p.id+'/refund',body,'refund')).status).toBe(200);expect(fetch).toHaveBeenCalledTimes(3);
});
it('本番・閲覧のみ・代理操作は外部送信前に拒否する',async()=>{
 for(const bindings of [{...env,DEPLOY_ENV:'production'},{...env,BOOKING_STRIPE_TEST_SECRET_KEY:'sk_live_fixture'},{...env,RESTAURANT_TEST_ENABLED:'false'}])expect((await gapCall(app(bindings),root+'/reservations/res/checkout?account_id=a','POST',{expectedVersion:1,policyAccepted:true})).status).toBe(503);
 expect((await gapCall(app(env,{...gapOwner,readOnly:true}),root+'/reservations/res/checkout?account_id=a','POST',{})).status).toBe(403);
 expect((await gapCall(app(env,gapOwner,true),root+'/reservations/res/checkout?account_id=a','POST',{})).status).toBe(403);expect(fetch).not.toHaveBeenCalled();
});
it('価格変更でも既存決済額は固定。人数・日時・コースの無断変更を防ぐ',async()=>{
 expect((await checkout()).status).toBe(201);f.raw.exec("UPDATE rt_menu_items SET price=9999 WHERE id='course'");expect((await checkout()).status).toBe(200);
 for(const sql of ["guest_count=3","starts_at='2028-01-01'","course_id=NULL"])expect(()=>f.raw.exec('UPDATE rt_reservations SET '+sql+" WHERE id='res'")).toThrow('restaurant_payment_operation_required');
});
it('保存時に一部返金が必要な割合・上限超過を拒否する',async()=>{
 expect((await call('/stores/store/policy',{expectedVersion:1,policy:{...policy,value:60}},'policy','PUT')).status).toBe(409);
 f.raw.exec("UPDATE rt_menu_items SET price=99999999 WHERE id='course'");expect((await checkout()).status).toBe(400);expect(fetch).not.toHaveBeenCalled();
});
it.each(['customer','no_show'])('期限後の%sは予約金2520円で打ち切り、追加請求しない',async kind=>{
 const start=new Date(Date.now()+3600000).toISOString();
 f.raw.prepare("UPDATE rt_reservations SET starts_at=?,ends_at=? WHERE id='res'").run(start,new Date(Date.parse(start)+7200000).toISOString());
 expect((await checkout()).status).toBe(201);await paid();
 if(kind==='no_show'){vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(Date.parse(start)+1000);}
 expect((await call('/'+read().id+'/cancel',{expectedVersion:read().version,kind},'cancel')).status).toBe(200);
 expect(read()).toMatchObject({status:'retained',refunded_amount:0});expect(()=>f.raw.exec("UPDATE rt_reservations SET status='confirmed' WHERE id='res'")).toThrow('restaurant_payment_operation_required');expect(fetch).toHaveBeenCalledTimes(2);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_charges').get()).toEqual({n:0});
});
it('店都合は期限後でも全額返金。現地精算の記録後は取消を停止',async()=>{
 f.raw.prepare("UPDATE rt_reservations SET starts_at=?,ends_at=? WHERE id='res'").run(new Date(Date.now()+3600000).toISOString(),new Date(Date.now()+10800000).toISOString());
 await checkout();await paid();
 expect((await call('/'+read().id+'/cancel',{expectedVersion:read().version,kind:'store'},'cancel')).status).toBe(200);
 expect(read().status).toBe('refund_required');
 const b={expectedVersion:read().version,reason:'店都合',confirmed:true,confirmedIrreversible:true};
 const r=await Promise.all([call('/'+read().id+'/refund',b,'refund-a'),call('/'+read().id+'/refund',b,'refund-b')]);
 expect(r.filter(x=>x.status===200)).toHaveLength(1);expect(read().refunded_amount).toBe(2520);expect(fetch).toHaveBeenCalledTimes(3);
});
it('現地残額は記録だけ。再操作もStripeへ送らず、取消は停止',async()=>{
 await checkout();await paid();f.raw.exec("UPDATE rt_reservations SET status='seated' WHERE id='res'");
 const b={expectedVersion:read().version},p=read().id;
 expect((await call('/'+p+'/onsite',b,'onsite')).status).toBe(200);expect((await call('/'+p+'/onsite',b,'onsite')).status).toBe(200);
 expect((await call('/'+p+'/cancel',{expectedVersion:read().version,kind:'store'},'cancel')).status).toBe(409);
 expect(f.raw.prepare('SELECT onsite_paid FROM restaurant_reservation_payments').get()).toEqual({onsite_paid:5880});expect(fetch).toHaveBeenCalledTimes(2);
});
it('税抜・未同意・他店・スタッフ・古い版は送信前に止める',async()=>{
 expect((await call('/reservations/res/checkout',{expectedVersion:1,policyAccepted:false})).status).toBe(400);
 expect((await call('/reservations/res/checkout',{expectedVersion:9,policyAccepted:true})).status).toBe(409);
 expect((await gapCall(app(env,{...gapOwner,id:'s',role:'staff'}),root+'/reservations/res/checkout?account_id=a','POST',{})).status).toBe(403);
 expect((await gapCall(app(),root+'/reservations/res/checkout?account_id=b','POST',{expectedVersion:1,policyAccepted:true})).status).toBe(404);
 f.raw.exec("UPDATE rt_menu_items SET tax_mode='tax_excluded' WHERE id='course'");expect((await checkout()).status).toBe(409);expect(fetch).not.toHaveBeenCalled();
});
it.each(['amount_total','currency','customer'])('署名が正しくても%s不一致の入金は確定しない',async field=>{
 await checkout();await paid('evt_bad',{[field]:field==='amount_total'?2521:'wrong'});
 expect(read().status).toBe('pending');expect(f.raw.prepare("SELECT status FROM rt_reservations WHERE id='res'").get()).toEqual({status:'pending'});
});
it.each(['empty','occupied','closed'])('取り置き失効後の遅延入金: %s',async state=>{
 await checkout();f.raw.exec("UPDATE rt_reservations SET hold_expires_at='2020-01-01' WHERE id='res'");
 await expireRestaurantHolds(f.db,new Date().toISOString(),'store');expect(read().status).toBe('expired');
 if(state==='occupied')f.raw.exec("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES('other','store','manual','別',4,'2027-12-25T10:00:00.000Z','2027-12-25T12:00:00.000Z','table','confirmed')");
 if(state==='closed')f.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='table'");
 const r=await paid();expect(r.status,await r.clone().text()).toBe(200);
 expect(read().status).toBe(state==='empty'?'paid':'refund_required');
 if(state!=='empty'){
  await recoverRestaurantPayments(f.db,env as never);await recoverRestaurantPayments(f.db,env as never);
  expect(read()).toMatchObject({status:'refunded',refunded_amount:2520});expect(fetch).toHaveBeenCalledTimes(3);
 }
});
it('失効通知の後の入金を処理し、逆順の失効通知は入金済みを戻さない',async()=>{
 await checkout();expect((await paid('evt_expired',{},'checkout.session.expired')).status).toBe(200);
 expect(read().status).toBe('expired');expect((await paid()).status).toBe(200);expect(read().status).toBe('paid');
 await paid('evt_expired2',{},'checkout.session.expired');expect(read().status).toBe('paid');
});
it('接続・担当者権限の変更後は返金を外部送信しない',async()=>{
 await checkout();await paid();await call('/'+read().id+'/cancel',{expectedVersion:read().version,kind:'store'},'cancel');
 const b={expectedVersion:read().version,reason:'取消',confirmed:true,confirmedIrreversible:true};
 f.raw.exec("UPDATE staff_members SET is_active=0 WHERE id='o'");expect((await call('/'+read().id+'/refund',b,'refund')).status).toBe(403);
 f.raw.exec("UPDATE staff_members SET is_active=1 WHERE id='o'; UPDATE booking_payment_connections SET connected_at='2026-12-22' WHERE line_account_id='a'");
 expect((await call('/'+read().id+'/refund',b,'refund')).status).toBe(409);expect(fetch).toHaveBeenCalledTimes(2);
});
it('遅延入金時にLINEの受付枠が減っていたら確定せず全額返金待ち',async()=>{
 await checkout();f.raw.exec("INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,line_capacity) VALUES('slot','store','2027-12-25T10:00:00.000Z',4,1)");
 await paid();expect(read().status).toBe('refund_required');expect(f.raw.prepare("SELECT status FROM rt_reservations WHERE id='res'").get()).toEqual({status:'cancelled'});
});
it('配席リンクを後から変更した入金は予約を確定しない',async()=>{
 await checkout();f.raw.exec("DELETE FROM rt_reservation_table_links WHERE reservation_id='res'");
 await paid();expect(read().status).toBe('refund_required');
});
it('席の読取後の並行変更は受信確定batch全体を戻し、再受信で返金待ちにする',async()=>{
 await checkout();const batch=f.db.batch.bind(f.db);let injected=false;
 vi.spyOn(f.db,'batch').mockImplementation(async statements=>{
  if(!injected&&statements.some(s=>String((s as unknown as {sql:string}).sql).includes('RESTAURANT_CAPACITY_CHANGED'))){injected=true;f.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='table'");}
  return batch(statements);
 });
 await paid();expect(injected).toBe(true);expect(read().status).toBe('pending');
 expect((await paid()).status).toBe(200);expect(read().status).toBe('refund_required');
});
it('返金の外部成功後にDB保存が失敗しても再POSTせずGETで復旧',async()=>{
 await checkout();await paid();await call('/'+read().id+'/cancel',{expectedVersion:read().version,kind:'store'},'cancel');
 const b={expectedVersion:read().version,reason:'店都合',confirmed:true,confirmedIrreversible:true},original=vi.mocked(fetch).getMockImplementation()!;
 let refund:unknown;
 vi.mocked(fetch).mockImplementation(async(url,init)=>{
  const response=await original(url,init);
  if(String(url).endsWith('/refunds')){refund=await response.clone().json();f.raw.exec("CREATE TRIGGER fail_refund BEFORE UPDATE OF refunded_amount ON restaurant_reservation_payments BEGIN SELECT RAISE(ABORT,'injected'); END");}
  return response;
 });
 const failed=await call('/'+read().id+'/refund',b,'refund');expect(await failed.json()).toMatchObject({data:{operation:{status:'unknown'}}});expect(read().status).toBe('refund_required');
 const count=vi.mocked(fetch).mock.calls.length;await call('/'+read().id+'/refund',b,'refund');expect(fetch).toHaveBeenCalledTimes(count);
 f.raw.exec('DROP TRIGGER fail_refund');vi.mocked(fetch).mockImplementation(async()=>Response.json({data:[refund],has_more:false}));
 const op=f.raw.prepare("SELECT id FROM booking_stripe_test_operations WHERE kind='refund'").get() as {id:string};
 expect((await call('/'+read().id+'/reconcile',{operationId:op.id},'read')).status).toBe(200);expect(read().status).toBe('refunded');
 expect(vi.mocked(fetch).mock.calls.slice(count).every(c=>c[1]?.method==='GET')).toBe(true);
});
it.each(['deleted','anonymized','friend'])('予約の%s後は返金を止め、元の接続を勝手に読み替えない',async kind=>{
 await checkout();await paid();await call('/'+read().id+'/cancel',{expectedVersion:read().version,kind:'store'},'cancel');
 if(kind==='deleted')f.raw.exec("DELETE FROM rt_reservations WHERE id='res'");
 if(kind==='anonymized')f.raw.exec("UPDATE rt_reservations SET customer_anonymized=1 WHERE id='res'");
 if(kind==='friend')f.raw.exec("UPDATE friends SET line_user_id='Uchanged' WHERE id='f'");
 await call('/'+read().id+'/refund',{expectedVersion:read().version,reason:'取消',confirmed:true,confirmedIrreversible:true},'refund');
 expect(fetch).toHaveBeenCalledTimes(2);expect(read().refunded_amount).toBe(0);
});
it('設定は現在版で更新でき、同時保存の後勝ちは拒否する',async()=>{
 const body={expectedVersion:1,policy:{...policy,value:25}};
 const r=await Promise.all([call('/stores/store/policy',body,'save-a','PUT'),call('/stores/store/policy',body,'save-b','PUT')]);
 expect(r.map(x=>x.status).sort()).toEqual([200,409]);
 expect(f.raw.prepare('SELECT version FROM restaurant_payment_policies').get()).toEqual({version:2});
});
it('定額の保存中にコース価格が変われば設定を保存しない',async()=>{
 const batch=f.db.batch.bind(f.db);let changed=false;
 vi.spyOn(f.db,'batch').mockImplementation(async statements=>{
  if(!changed){changed=true;f.raw.exec("UPDATE rt_menu_items SET price=1000 WHERE id='course'");}
  return batch(statements);
 });
 expect((await call('/stores/store/policy',{expectedVersion:1,policy:{...policy,kind:'amount',value:2000}},'save','PUT')).status).toBe(409);
 expect(f.raw.prepare('SELECT version FROM restaurant_payment_policies').get()).toEqual({version:1});
});
it.each(['unassigned','waitlist','closure'])('入金時に%sが席を消費していれば確定しない',async kind=>{
 await checkout();f.raw.exec("UPDATE rt_reservations SET hold_expires_at='2020-01-01' WHERE id='res'");await expireRestaurantHolds(f.db,new Date().toISOString(),'store');
 if(kind==='unassigned')f.raw.exec("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES('other','store','manual','別',4,'2027-12-25T10:00:00.000Z','2027-12-25T12:00:00.000Z','confirmed')");
 if(kind==='waitlist')f.raw.exec("INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,identity_key,status,table_id,hold_expires_at) VALUES('wait','store','2027-12-25T10:00:00.000Z','2027-12-25T12:00:00.000Z',4,'別','wait','invited','table','2027-12-25T09:00:00.000Z')");
 if(kind==='closure')f.raw.prepare("INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,kind,periods_json) VALUES('close','store','2027-12-25','2027-12-25',1,'temporary_closed',?)").run(JSON.stringify([{startsAt:'2027-12-25T10:00:00.000Z',endsAt:'2027-12-25T12:00:00.000Z'}]));
 expect((await paid()).status).toBe(200);expect(read().status).toBe('refund_required');
});
it('返金失敗の再発行は元の外部失敗をGETで確かめ、別キーで一度だけ送る',async()=>{
 await checkout();await paid();await call('/'+read().id+'/cancel',{expectedVersion:read().version,kind:'store'},'cancel');
 const b={expectedVersion:read().version,reason:'店都合',confirmed:true,confirmedIrreversible:true},original=vi.mocked(fetch).getMockImplementation()!;
 let failed:unknown;
 vi.mocked(fetch).mockImplementation(async(url,init)=>{
  const response=await original(url,init);
  if(String(url).endsWith('/refunds')){failed={...await response.json() as Record<string,unknown>,status:'failed'};return Response.json(failed);}
  return response;
 });
 await call('/'+read().id+'/refund',b,'refund-a');expect(read().status).toBe('refund_required');
 vi.mocked(fetch).mockImplementation(async(url,init)=>init?.method==='GET'?Response.json(failed):original(url,init));
 const retried=await call('/'+read().id+'/refund',b,'refund-b');expect(retried.status,await retried.clone().text()).toBe(200);expect(read().status).toBe('refunded');
 expect(vi.mocked(fetch).mock.calls.filter(c=>c[1]?.method==='GET')).toHaveLength(1);
 expect(vi.mocked(fetch).mock.calls.filter(c=>c[1]?.method==='POST'&&String(c[0]).endsWith('/refunds'))).toHaveLength(2);
 const n=vi.mocked(fetch).mock.calls.length;await call('/'+read().id+'/refund',b,'refund-a');expect(fetch).toHaveBeenCalledTimes(n);
});
it('台帳の予約ID・店・金額・接続・要求の写しはSQLでも書き換えられない',async()=>{
 await checkout();
 for(const update of ["amount_total=8401","tenant_id='other'","reservation_id_history='other'","reservation_id='other'","hold_until='2030-01-01'","request_key='other'","policy_version=99"]){
  expect(()=>f.raw.exec('UPDATE restaurant_reservation_payments SET '+update)).toThrow('restaurant_payment_snapshot_frozen');
 }
 expect(()=>f.raw.exec('UPDATE restaurant_reservation_payments SET refunded_amount=1')).toThrow();
});
it.each(['store','customer'])('%sの全額返金は回復処理でも一度だけ行い、権限を失った担当者からは送らない',async kind=>{
 await checkout();await paid();await call('/'+read().id+'/cancel',{expectedVersion:read().version,kind},'cancel');
 f.raw.exec("UPDATE staff_members SET is_active=0 WHERE id='o'");await recoverRestaurantPayments(f.db,env as never);expect(fetch).toHaveBeenCalledTimes(2);
 f.raw.exec("UPDATE staff_members SET is_active=1 WHERE id='o'");
 await recoverRestaurantPayments(f.db,env as never);await recoverRestaurantPayments(f.db,env as never);
 expect(read()).toMatchObject({status:'refunded',refunded_amount:2520});expect(fetch).toHaveBeenCalledTimes(3);
});
