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
const app=(bindings=env,staff=gapOwner,impersonation=false)=>gapApp(f,[restaurantPayments,bookingStripeWebhook],staff,impersonation,bindings);
const call=(path:string,body?:unknown,key='request',method='POST')=>gapCall(app(),root+path+'?account_id=a',method,body,key);
const read=()=>f.raw.prepare('SELECT * FROM restaurant_reservation_payments').get() as {id:string;status:string;version:number;checkout_id:string;payment_intent_id:string;refunded_amount:number};
const checkout=()=>call('/reservations/res/checkout',{expectedVersion:1,policyAccepted:true});
async function paid(event='evt_paid',change:Record<string,unknown>={},type='checkout.session.completed'){
 const p=read(),o=f.raw.prepare("SELECT * FROM booking_stripe_test_operations WHERE target_id=? AND kind='checkout'").get(p.id) as {id:string;request_json:string};
 const s=JSON.parse(o.request_json);
 const object={id:p.checkout_id,object:'checkout.session',livemode:false,mode:'payment',status:'complete',payment_status:'paid',customer:s.customer,amount_total:2520,currency:'jpy',payment_intent:'pi_paid',...change};
 const t=Math.floor(Date.now()/1000),raw=JSON.stringify({id:event,account:'acct_fixture',api_version:'2024-06-20',created:t,type,livemode:false,data:{object}});
 return app().request('/api/booking/stripe-test/webhook',{method:'POST',body:raw,headers:{'stripe-signature':`t=${t},v1=${createHmac('sha256','whsec_fixture').update(t+'.'+raw).digest('hex')}`}});
}
beforeEach(()=>{
 f=gapFixture();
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
it('8400円の30%は2520円。支払台帳と席を結び、入金前は確定せず重複受信も1回だけ',async()=>{
 const response=await checkout();expect(response.status,await response.clone().text()).toBe(201);
 expect(await response.json()).toMatchObject({data:{payment:{amountTotal:8400,depositAmount:2520,balanceDue:5880,status:'pending'}}});
 expect(f.raw.prepare("SELECT status FROM rt_reservations WHERE id='res'").get()).toEqual({status:'pending'});
 expect(()=>f.raw.exec("UPDATE rt_reservations SET status='confirmed' WHERE id='res'")).toThrow('restaurant_payment_operation_required');
 expect((await paid()).status).toBe(200);expect((await paid()).status).toBe(200);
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
 for(const bindings of [{...env,DEPLOY_ENV:'production'},{...env,BOOKING_STRIPE_TEST_SECRET_KEY:'sk_live_fixture'}])expect((await gapCall(app(bindings),root+'/reservations/res/checkout?account_id=a','POST',{expectedVersion:1,policyAccepted:true})).status).toBe(503);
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
