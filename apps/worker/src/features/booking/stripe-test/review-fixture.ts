import {vi} from 'vitest';
import {gapFixture,seedGapBooking,gapApp,gapCall} from '../../../test-utils/gap1.js';
import {bookingStripeTest} from '../../../routes/booking-stripe-test.js';
import {bookingStripeWebhook} from '../../../routes/booking-stripe-webhook.js';
import type {Operation} from './types.js';
export const reviewEnv={DEPLOY_ENV:'staging',BOOKING_STRIPE_TEST_ENABLED:'true',BOOKING_STRIPE_TEST_SECRET_KEY:'sk_test_fixture',BOOKING_STRIPE_TEST_RETURN_ORIGIN:'https://preview.example.test',BOOKING_STRIPE_TEST_CONNECT_WEBHOOK_SECRET:'whsec_fixture'};
export function reviewFixture(){
 const f=gapFixture();seedGapBooking(f,'bk','cancelled');
 f.raw.exec(`UPDATE bookings SET policy_snapshot_json='{"enabled":true,"version":1}' WHERE id='bk';
 INSERT INTO booking_payment_connections(line_account_id,provider,provider_account_id,test_mode,connected_at) VALUES('a','stripe','acct_fixture',1,'2026-12-21');
 INSERT INTO booking_payment_methods(id,friend_id,line_account_id,setup_id,stripe_customer_id,stripe_payment_method_id,status,idempotency_key,created_at,connected_account,connection_identity)
 VALUES('card','f','a','seti_fixture','cus_fixture','pm_fixture','ready','card','2026-12-21','acct_fixture','2026-12-21');
 INSERT INTO booking_charges(id,booking_id,line_account_id,kind,amount,policy_snapshot_json,status,created_at,updated_at) VALUES('c','bk','a','cancellation_fee',8400,'{}','pending','2026-12-21','2026-12-21');`);
 const op=(kind='charge')=>f.raw.prepare('SELECT * FROM booking_stripe_test_operations WHERE kind=? ORDER BY rowid DESC LIMIT 1').get(kind) as Operation;
 const app=(env={})=>gapApp(f,[bookingStripeTest,bookingStripeWebhook],undefined,false,{...reviewEnv,...env});
 const call=(path:string,input:unknown={},key='key')=>gapCall(app(),'/api/booking/admin/stripe-test'+path+'?account_id=a','POST',input,key);
 const payment=(status='unpaid',amount=8400)=>{f.raw.prepare(`INSERT INTO booking_payments(id,line_account_id,booking_id,amount,currency,status,provider,idempotency_key,created_at,updated_at)
 VALUES('p','a','bk',?,'JPY',?,'stripe','p','2026-12-21','2026-12-21')`).run(amount,status);};
 const pi=(status='succeeded')=>({id:'pi_fixture',object:'payment_intent',livemode:false,status,amount:op().amount,amount_received:status==='succeeded'?op().amount:0,currency:'jpy',customer:'cus_fixture',payment_method:'pm_fixture',metadata:{operation_id:op().id}});
 const session=(kind='checkout',status='open')=>({id:'cs_test_fixture',object:'checkout.session',livemode:false,status,mode:kind==='setup'?'setup':'payment',customer:'cus_fixture',amount_total:op(kind).amount,currency:'jpy',url:'https://checkout.stripe.com/c/pay/cs_test_fixture',metadata:{operation_id:op(kind).id}});
 const refund=(status='succeeded')=>({id:'re_fixture',object:'refund',status,amount:op('refund').amount,currency:'jpy',payment_intent:'pi_fixture',metadata:{operation_id:op('refund').id}});
 const mock=(body:()=>unknown)=>vi.stubGlobal('fetch',vi.fn(async()=>Response.json(body())));
 mock(()=>pi());
 return {...f,op,app,call,payment,pi,session,refund,mock,charge:()=>call('/charges/c/charge',{expectedVersion:1}),version:()=>Number((f.raw.prepare("SELECT version FROM booking_charges WHERE id='c'").get() as {version:number}).version)};
}
