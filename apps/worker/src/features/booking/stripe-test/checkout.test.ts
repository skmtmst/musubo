import {createHmac} from 'node:crypto';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {gapFixture,seedGapBooking,gapApp,gapCall} from '../../../test-utils/gap1.js';
import {bookingStripeTest} from '../../../routes/booking-stripe-test.js';
import {bookingStripeWebhook} from '../../../routes/booking-stripe-webhook.js';
let f:ReturnType<typeof gapFixture>;
let eventCreatedAt:number;
const root='/api/booking/admin/stripe-test';
const env={DEPLOY_ENV:'staging',BOOKING_STRIPE_TEST_ENABLED:'true',BOOKING_STRIPE_TEST_SECRET_KEY:'sk_test_fixture',BOOKING_STRIPE_TEST_RETURN_ORIGIN:'https://preview.example.test',BOOKING_STRIPE_TEST_CONNECT_WEBHOOK_SECRET:'whsec_fixture'};
const app=()=>gapApp(f,[bookingStripeTest,bookingStripeWebhook],undefined,false,env);
const call=(path:string,body={},key='checkout')=>gapCall(app(),root+path+'?account_id=a','POST',body,key);
function op(kind:string){return f.raw.prepare('SELECT * FROM booking_stripe_test_operations WHERE kind=?').get(kind) as {id:string;status:string;provider_object_id:string};}
function session(kind='checkout'){return {id:'cs_test_fixture',object:'checkout.session',livemode:false,mode:kind==='checkout'?'payment':'setup',status:'open',customer:'cus_fixture',amount_total:8400,currency:'jpy',metadata:{operation_id:op(kind).id},url:'https://checkout.stripe.com/c/pay/cs_test_fixture'};}
async function webhook(type:string,object:Record<string,unknown>,eventId='evt_fixture'){
 const t=Math.floor(Date.now()/1000),raw=JSON.stringify({id:eventId,account:'acct_fixture',api_version:'2024-06-20',created:eventCreatedAt,type,livemode:false,data:{object:{livemode:false,...object}}});
 return app().request('/api/booking/stripe-test/webhook',{method:'POST',body:raw,headers:{'stripe-signature':`t=${t},v1=${createHmac('sha256','whsec_fixture').update(t+'.'+raw).digest('hex')}`}});
}
beforeEach(()=>{
 // 通知本文の作成時刻は固定し、署名の時刻だけを送信ごとに作る。
 eventCreatedAt=Math.floor(Date.now()/1000);
 f=gapFixture();seedGapBooking(f,'bk','requested');
 f.raw.exec(`UPDATE bookings SET policy_snapshot_json='{"enabled":true,"version":1}' WHERE id='bk';
 INSERT INTO booking_payment_connections(line_account_id,provider,provider_account_id,test_mode,connected_at) VALUES('a','stripe','acct_fixture',1,'2026-12-21');
 INSERT INTO booking_payments(id,line_account_id,booking_id,amount,currency,status,provider,idempotency_key,created_at,updated_at) VALUES('p','a','bk',8400,'JPY','unpaid','stripe','p','2026-12-21','2026-12-21');`);
 vi.stubGlobal('fetch',vi.fn(async(_u,init)=>{
  const p=new URLSearchParams(String(init?.body??''));
  if(String(_u).endsWith('/customers'))return Response.json({id:'cus_fixture',object:'customer',livemode:false,metadata:{operation_id:p.get('metadata[operation_id]')}});
  return Response.json(session(op('setup')?'setup':'checkout'));
 }));
});
afterEach(()=>{f.raw.close();vi.unstubAllGlobals();});
it('Checkoutは凍結価格から同じURLを返し、署名済みの支払い通知だけで確定する',async()=>{
 const revision=(f.raw.prepare("SELECT confirmation_revision FROM booking_payments WHERE id='p'").get() as {confirmation_revision:number}).confirmation_revision;
 expect(await (await call('/payments/p/checkout',{expectedVersion:revision})).json()).toMatchObject({data:{status:'processing',checkoutUrl:'https://checkout.stripe.com/c/pay/cs_test_fixture'}});
 expect((await call('/payments/p/checkout',{expectedVersion:revision})).status).toBe(200);expect(fetch).toHaveBeenCalledTimes(2);
 const sent=vi.mocked(fetch).mock.calls[1];expect(new URLSearchParams(String(sent[1]?.body)).get('line_items[0][price_data][unit_amount]')).toBe('8400');
 expect(f.raw.prepare("SELECT status FROM booking_payments WHERE id='p'").get()).toEqual({status:'pending'});
 const completed={...session(),status:'complete',payment_status:'paid',payment_intent:'pi_fixture'};
 expect((await webhook('checkout.session.completed',completed)).status).toBe(200);
 expect((await webhook('checkout.session.completed',completed)).status).toBe(200);
 expect((await webhook('checkout.session.completed',{...completed,amount_total:8401})).status).toBe(409);
 expect(f.raw.prepare("SELECT status,provider_payment_id FROM booking_payments WHERE id='p'").get()).toEqual({status:'paid',provider_payment_id:'pi_fixture'});
 await webhook('checkout.session.expired',{...session(),status:'expired'},'evt_late');
 expect(f.raw.prepare("SELECT status FROM booking_payments WHERE id='p'").get()).toEqual({status:'paid'});
 expect(fetch).toHaveBeenCalledTimes(2);
 expect(f.raw.prepare("SELECT status FROM bookings WHERE id='bk'").get()).toEqual({status:'confirmed'});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_operation_runs').get()).toEqual({n:0});
});
it('期限切れは未入金だけをexpiredにし枠を解放する',async()=>{
 const v=(f.raw.prepare("SELECT confirmation_revision FROM booking_payments").get() as {confirmation_revision:number}).confirmation_revision;
 await call('/payments/p/checkout',{expectedVersion:v});
 expect((await webhook('checkout.session.expired',{...session(),status:'expired'})).status).toBe(200);
 expect(f.raw.prepare("SELECT status FROM bookings WHERE id='bk'").get()).toEqual({status:'expired'});
});
it('setupはカードを未登録のまま開始し、Checkout→SetupIntentの署名済み本人情報で確定',async()=>{
 expect((await call('/bookings/bk/setup',{policyAccepted:false},'setup')).status).toBe(400);expect(fetch).not.toHaveBeenCalled();
 expect((await call('/bookings/bk/setup',{policyAccepted:true},'setup')).status).toBe(200);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_payment_methods').get()).toEqual({n:0});
 const setup={id:'seti_fixture',object:'setup_intent',status:'succeeded',customer:'cus_fixture',payment_method:'pm_fixture'};
 expect((await webhook('setup_intent.succeeded',setup,'evt_early')).status).toBe(202);
 expect((await webhook('checkout.session.completed',{...session('setup'),status:'complete',setup_intent:'seti_fixture'})).status).toBe(200);
 expect(op('setup').status).toBe('succeeded');
 expect((await webhook('setup_intent.succeeded',setup,'evt_early')).status).toBe(200);
 expect(f.raw.prepare('SELECT status,setup_id,connected_account,stripe_payment_method_id FROM booking_payment_methods').get()).toEqual({status:'ready',setup_id:'seti_fixture',connected_account:'acct_fixture',stripe_payment_method_id:'pm_fixture'});
});
it('別本人・金額不一致の通知は受信だけ保存し業務を変えない',async()=>{
 const v=(f.raw.prepare('SELECT confirmation_revision FROM booking_payments').get() as {confirmation_revision:number}).confirmation_revision;
 await call('/payments/p/checkout',{expectedVersion:v});
 for(const [n,change] of [{customer:'cus_other'},{amount_total:1},{currency:'usd'}].entries()){
  expect((await webhook('checkout.session.completed',{...session(),status:'complete',payment_status:'paid',payment_intent:'pi_fixture',...change},'evt_bad'+n)).status).toBe(202);
 }
 expect(f.raw.prepare('SELECT status FROM booking_payments').get()).toEqual({status:'pending'});
});
it('同じPaymentIntentの成功は失敗の受信順を越えて確定し、成功を遅い失敗で戻さない',async()=>{
 f.raw.exec(`INSERT INTO booking_payment_methods(id,friend_id,line_account_id,setup_id,stripe_customer_id,stripe_payment_method_id,status,idempotency_key,created_at,connected_account,connection_identity)
 VALUES('card','f','a','seti_card','cus_fixture','pm_fixture','ready','card','2026-12-21','acct_fixture','2026-12-21');
 UPDATE bookings SET status='cancelled' WHERE id='bk';
 INSERT INTO booking_charges(id,booking_id,line_account_id,kind,amount,policy_snapshot_json,status,created_at,updated_at)
 VALUES('charge','bk','a','cancellation_fee',8400,'{}','pending','2026-12-21','2026-12-21');`);
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({id:'pi_fixture',object:'payment_intent',livemode:false,status:'requires_payment_method',customer:'cus_fixture',payment_method:'pm_fixture',amount:8400,currency:'jpy',metadata:{operation_id:op('charge').id}})));
 expect(await (await call('/charges/charge/charge',{expectedVersion:1})).json()).toMatchObject({data:{status:'failed'}});
 const paid={id:'pi_fixture',object:'payment_intent',status:'succeeded',customer:'cus_fixture',payment_method:'pm_fixture',amount:8400,amount_received:8400,currency:'jpy'};
 expect((await webhook('payment_intent.succeeded',paid)).status).toBe(200);
 await webhook('payment_intent.payment_failed',{...paid,status:'requires_payment_method',amount_received:0},'evt_failed_late');
 expect(f.raw.prepare("SELECT status FROM booking_charges WHERE id='charge'").get()).toEqual({status:'succeeded'});expect(fetch).toHaveBeenCalledTimes(1);
});
it('保留期限を過ぎた入金も消さず要確認にし、席や通知を自動で復活させない',async()=>{
 const revision=(f.raw.prepare('SELECT confirmation_revision FROM booking_payments').get() as {confirmation_revision:number}).confirmation_revision;
 await call('/payments/p/checkout',{expectedVersion:revision});
 f.raw.exec("UPDATE booking_payments SET status='expired',hold_until='2020-01-01'; UPDATE bookings SET status='expired' WHERE id='bk'");
 expect((await webhook('checkout.session.completed',{...session(),status:'complete',payment_status:'paid',payment_intent:'pi_fixture'})).status).toBe(200);
 expect(f.raw.prepare('SELECT status FROM booking_payments').get()).toEqual({status:'paid'});
 expect(f.raw.prepare("SELECT status FROM bookings WHERE id='bk'").get()).toEqual({status:'expired'});
 expect(f.raw.prepare("SELECT review_required FROM booking_stripe_test_operations WHERE kind='checkout'").get()).toEqual({review_required:1});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM booking_operation_runs').get()).toEqual({n:0});expect(fetch).toHaveBeenCalledTimes(2);
});
it('非同期の全額返金は署名済みtest通知・元入金・金額を突合して1回だけ確定',async()=>{
 let revision=(f.raw.prepare('SELECT confirmation_revision FROM booking_payments').get() as {confirmation_revision:number}).confirmation_revision;
 await call('/payments/p/checkout',{expectedVersion:revision});
 await webhook('checkout.session.completed',{...session(),status:'complete',payment_status:'paid',payment_intent:'pi_fixture'});
 revision=(f.raw.prepare('SELECT confirmation_revision FROM booking_payments').get() as {confirmation_revision:number}).confirmation_revision;
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({id:'re_fixture',object:'refund',status:'pending',amount:8400,currency:'jpy',payment_intent:'pi_fixture',metadata:{operation_id:op('refund').id}})));
 expect(await (await call('/payments/p/refund',{expectedVersion:revision,reason:'試験返金',confirmed:true,confirmedIrreversible:true},'refund')).json()).toMatchObject({data:{status:'processing'}});
 f.raw.exec("UPDATE booking_payments SET confirmation_revision=confirmation_revision+1 WHERE id='p'");
 const refunded={id:'re_fixture',object:'refund',livemode:undefined,status:'succeeded',amount:8400,currency:'jpy',payment_intent:'pi_fixture'};
 expect((await webhook('refund.updated',{...refunded,payment_intent:'pi_other'},'evt_refund_bad')).status).toBe(202);
 expect(f.raw.prepare('SELECT status FROM booking_payments').get()).toEqual({status:'paid'});
 expect((await webhook('refund.updated',refunded,'evt_refund')).status).toBe(200);
 expect((await webhook('refund.updated',refunded,'evt_refund')).status).toBe(200);
 expect(f.raw.prepare('SELECT status,refunded_amount FROM booking_payments').get()).toEqual({status:'refunded',refunded_amount:8400});
 expect(f.raw.prepare('SELECT provider_refund_id,connected_account FROM booking_payment_refunds').all()).toEqual([{provider_refund_id:'re_fixture',connected_account:'acct_fixture'}]);
 expect(fetch).toHaveBeenCalledTimes(1);
});
