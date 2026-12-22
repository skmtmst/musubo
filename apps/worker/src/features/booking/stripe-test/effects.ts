import {accountAdminFence} from './admin.js';
import { restaurantPaymentConsumer } from './consumers.js';
import { paidBookingPaymentStatements } from '../booking-payment-recovery.js';
import { prepareBookingStripeBinding, type BookingStripeBinding } from '../booking-stripe-webhooks/index.js';
import { scopeFence } from './targets.js';
import type { Operation,ProviderResult,RequestSnapshot } from './types.js';
const checkChanges=(db:D1Database)=>db.prepare("SELECT json(CASE WHEN changes()=1 THEN 'true' ELSE 'stripe_test_business_conflict' END)");
export function startStatements(db:D1Database,o:Operation,s:RequestSnapshot):D1PreparedStatement[]{
 const now=new Date().toISOString(),q=[scopeFence(db,o),accountAdminFence(db,o.line_account_id,s.actorId)];
 if(s.targetType==='restaurant_payment'){
  q.push(...restaurantPaymentConsumer().start(db,o,s));
 }else if(o.kind==='charge'){
  q.push(db.prepare(`UPDATE booking_charges SET status='processing',source_operation_id=?,idempotency_key=?,amount=?,version=version+1,updated_at=?
   WHERE id=? AND line_account_id=? AND status='pending' AND version=?
   AND amount=? AND (SELECT COALESCE(SUM(p.amount-p.refunded_amount),0) FROM booking_payments p WHERE p.booking_id=booking_charges.booking_id AND p.line_account_id=booking_charges.line_account_id AND p.status='paid')=?
   AND NOT EXISTS(SELECT 1 FROM booking_payments p WHERE p.booking_id=booking_charges.booking_id AND p.line_account_id=booking_charges.line_account_id AND p.status='pending')
   AND NOT EXISTS(SELECT 1 FROM booking_charges other WHERE other.booking_id=booking_charges.booking_id AND other.id<>booking_charges.id AND other.status IN('processing','unknown','succeeded','refunded'))
   AND EXISTS(SELECT 1 FROM bookings b WHERE b.id=booking_charges.booking_id AND b.line_account_id=booking_charges.line_account_id AND b.friend_id=? AND b.status IN('cancelled','no_show'))`)
   .bind(o.id,o.request_key,o.amount,now,o.target_id,o.line_account_id,s.expectedVersion,s.chargeTotal,s.paidTotal,o.friend_id),checkChanges(db));
 }else if(o.kind==='checkout'){
  q.push(db.prepare(`UPDATE booking_payments SET provider='stripe_test_connect',status='pending',confirmation_revision=confirmation_revision+1,updated_at=?
   WHERE id=? AND line_account_id=? AND status IN('unpaid','pending') AND confirmation_revision=? AND amount=? AND currency='JPY'
   AND EXISTS(SELECT 1 FROM bookings b WHERE b.id=booking_payments.booking_id AND b.line_account_id=booking_payments.line_account_id AND b.friend_id=? AND b.status IN('requested','confirmed'))`)
   .bind(now,o.target_id,o.line_account_id,s.expectedVersion,o.amount,o.friend_id),checkChanges(db));
 }else if(o.kind==='refund'){
  q.push(db.prepare(s.targetType==='charge'?`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM booking_charges WHERE id=? AND line_account_id=? AND status='succeeded' AND version=?) THEN 'true' ELSE 'stripe_test_refund_conflict' END)`:
  `SELECT json(CASE WHEN EXISTS(SELECT 1 FROM booking_payments WHERE id=? AND line_account_id=? AND status='paid' AND refunded_amount=0 AND confirmation_revision=?) THEN 'true' ELSE 'stripe_test_refund_conflict' END)`)
  .bind(o.target_id,o.line_account_id,s.expectedVersion));
 }
 q.push(db.prepare("UPDATE booking_stripe_test_operations SET status='processing',updated_at=? WHERE id=? AND status='pending' AND active_slot=1").bind(now,o.id),checkChanges(db));return q;
}
export async function resultStatements(db:D1Database,o:Operation,s:RequestSnapshot,v:ProviderResult):Promise<D1PreparedStatement[]>{
 if(s.targetType==='restaurant_payment')return restaurantResultStatements(db,o,s,v);
 const now=new Date().toISOString(),q=[scopeFence(db,o),
  db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM booking_stripe_test_operations WHERE id=? AND status NOT IN('succeeded','expired','canceled')) THEN 'true' ELSE 'stripe_test_terminal_conflict' END)").bind(o.id)];
 q.push(db.prepare(`UPDATE booking_stripe_test_operations SET status=?,provider_object_id=?,provider_payment_id=COALESCE(?,provider_payment_id),checkout_url=?,updated_at=?
 WHERE id=? AND status NOT IN('succeeded','expired','canceled')`).bind(v.status,v.id,v.paymentIntent,v.url,now,o.id));
 if(o.kind!=='customer'&&o.kind!=='refund'){
  const binding:BookingStripeBinding={tenantId:o.tenant_id,accountId:o.line_account_id,friendId:o.friend_id,connectAccount:o.connected_account,
   purpose:o.kind==='setup'?'payment_method':o.kind==='checkout'?'booking_payment':'cancellation_charge',targetId:o.id,
   objectId:v.id,objectKind:o.kind==='charge'?'payment_intent':'checkout.session',amount:o.kind==='setup'?null:o.amount,currency:o.kind==='setup'?null:'jpy',customerId:s.customer!};
  q.push(...prepareBookingStripeBinding(db,binding));
 }
 if(o.kind==='charge'){
  q.push(db.prepare(`UPDATE booking_charges SET status=?,stripe_payment_intent_id=?,version=version+1,updated_at=?
   WHERE id=? AND line_account_id=? AND source_operation_id=? AND status IN('processing','unknown','failed')`)
   .bind(v.status==='succeeded'?'succeeded':['failed','canceled'].includes(v.status)?'failed':'processing',v.id,now,o.target_id,o.line_account_id,o.id));
  if(v.status==='succeeded')q.push(db.prepare(`INSERT INTO booking_cancellation_events(id,charge_id,actor_id,action,created_at)
   VALUES(?,?,?,'charge_stripe_test',?) ON CONFLICT(id) DO NOTHING`).bind(o.id,o.target_id,s.actorId,now));
 }
 if(o.kind==='checkout'){
  if(v.status==='succeeded')q.push(db.prepare(`UPDATE booking_payments SET status='paid',provider_payment_id=?,paid_at=?,updated_at=?,confirmation_revision=confirmation_revision+1
   WHERE id=? AND line_account_id=? AND status IN('pending','expired') AND provider='stripe_test_connect' AND amount=? AND currency='JPY'`).bind(v.paymentIntent,now,now,o.target_id,o.line_account_id,o.amount),checkChanges(db));
  if(v.status==='succeeded'){
   const timely={sql:`EXISTS(SELECT 1 FROM booking_payments timely WHERE timely.id=? AND (timely.hold_until IS NULL OR julianday(timely.hold_until)>julianday(?)))`,args:[o.target_id,now]};
   q.push(...paidBookingPaymentStatements(db,{id:o.target_id,line_account_id:o.line_account_id,booking_id:s.bookingId!,status:'paid'},now,false,timely,false));
   q.push(db.prepare(`UPDATE booking_stripe_test_operations SET review_required=1 WHERE id=? AND EXISTS(
    SELECT 1 FROM booking_payments p JOIN bookings b ON b.id=p.booking_id WHERE p.id=?
    AND (b.status IN('expired','cancelled','no_show') OR (p.hold_until IS NOT NULL AND julianday(p.hold_until)<=julianday(?))))`).bind(o.id,o.target_id,now));
   q.push(db.prepare(`INSERT INTO operation_audit(id,target_kind,target_id,action,actor_id,detail_json)
    SELECT ?,'booking_payment',?,'payment_review_required','system:stripe-test',json_object('accountId',?,'code','stripe_test_late_payment')
    WHERE EXISTS(SELECT 1 FROM booking_stripe_test_operations WHERE id=? AND review_required=1) ON CONFLICT(id) DO NOTHING`)
    .bind('stripe-test-review:'+o.id,o.target_id,o.line_account_id,o.id));
   q.push(...prepareBookingStripeBinding(db,{tenantId:o.tenant_id,accountId:o.line_account_id,friendId:o.friend_id,connectAccount:o.connected_account,
    purpose:'booking_payment',targetId:o.id,objectId:v.paymentIntent!,objectKind:'payment_intent',amount:o.amount,currency:'jpy',customerId:s.customer!}));
  }
  if(v.status==='expired')q.push(db.prepare(`UPDATE booking_payments SET status='expired',updated_at=?,confirmation_revision=confirmation_revision+1 WHERE id=? AND line_account_id=? AND status='pending'`).bind(now,o.target_id,o.line_account_id),
   db.prepare(`UPDATE bookings SET status='expired' WHERE id=? AND line_account_id=? AND status='requested'`).bind(s.bookingId,o.line_account_id));
 }
 if(o.kind==='setup'&&v.setupIntent){
  q.push(...prepareBookingStripeBinding(db,{tenantId:o.tenant_id,accountId:o.line_account_id,friendId:o.friend_id,connectAccount:o.connected_account,
   purpose:'payment_method',targetId:o.id,objectId:v.setupIntent,objectKind:'setup_intent',amount:null,currency:null,customerId:s.customer!}));
 }
 if(o.kind==='setup'&&v.paymentMethod){
  q.push(db.prepare(`INSERT INTO booking_payment_methods(id,friend_id,line_account_id,setup_id,stripe_customer_id,stripe_payment_method_id,status,idempotency_key,created_at,connected_account,connection_identity)
   VALUES(?,?,?,?,?,?,'ready',?,?,?,?) ON CONFLICT(line_account_id,friend_id,idempotency_key) DO NOTHING`)
   .bind(o.id,o.friend_id,o.line_account_id,v.setupIntent!,s.customer!,v.paymentMethod,o.request_key,now,o.connected_account,o.connection_identity));
 }
 if(o.kind==='refund')q.push(...prepareBookingStripeBinding(db,{tenantId:o.tenant_id,accountId:o.line_account_id,friendId:o.friend_id,
  connectAccount:o.connected_account,purpose:'payment_refund',targetId:o.id,objectId:v.id,objectKind:'refund',amount:o.amount,currency:'jpy',customerId:s.customer!,paymentIntentId:s.paymentIntent!}));
 if(o.kind==='refund'&&v.status==='succeeded'){
  if(s.targetType==='charge')q.push(db.prepare(`UPDATE booking_charges SET status='refunded',reason=?,actor_staff_id=?,version=version+1,updated_at=?
   WHERE id=? AND line_account_id=? AND status='succeeded' AND amount=? AND stripe_payment_intent_id=?`).bind(s.reason!,s.actorId,now,o.target_id,o.line_account_id,o.amount,s.paymentIntent!),checkChanges(db),
   db.prepare("INSERT INTO booking_cancellation_events(id,charge_id,actor_id,action,created_at) VALUES(?,?,?,'refund_stripe_test',?) ON CONFLICT(id) DO NOTHING").bind(o.id,o.target_id,s.actorId,now));
  else q.push(db.prepare(`INSERT INTO booking_payment_refunds(id,payment_id,line_account_id,idempotency_key,amount,requested_amount,reason,actor_id,actor_label,notify_line,notification_status,created_at,provider_refund_id,connected_account)
   SELECT ?,id,line_account_id,?,amount,amount,?,?,?,0,'not_requested',?,?,? FROM booking_payments
   WHERE id=? AND line_account_id=? AND status='paid' AND refunded_amount=0 AND amount=? AND currency='JPY' AND provider_payment_id=?`)
   .bind(o.id,o.request_key,s.reason!,s.actorId,s.actorLabel,now,v.id,o.connected_account,o.target_id,o.line_account_id,o.amount,s.paymentIntent!),checkChanges(db),
   db.prepare(`UPDATE booking_payments SET status='refunded',refunded_amount=amount,refunded_at=?,updated_at=?,confirmation_revision=confirmation_revision+1
    WHERE id=? AND line_account_id=? AND EXISTS(SELECT 1 FROM booking_payment_refunds WHERE id=?)`).bind(now,now,o.target_id,o.line_account_id,o.id),checkChanges(db));
 }
 return q;
}

async function restaurantResultStatements(db:D1Database,o:Operation,s:RequestSnapshot,v:ProviderResult):Promise<D1PreparedStatement[]>{
 const now=new Date().toISOString();
 const q=[scopeFence(db,o),db.prepare(`UPDATE booking_stripe_test_operations SET status=?,provider_object_id=?,provider_payment_id=COALESCE(?,provider_payment_id),checkout_url=?,updated_at=?
 WHERE id=? AND status NOT IN('succeeded','canceled')`).bind(v.status,v.id,v.paymentIntent,v.url,now,o.id),checkChanges(db)];
 const base={tenantId:o.tenant_id,accountId:o.line_account_id,friendId:o.friend_id,connectAccount:o.connected_account,targetId:o.id,amount:o.amount,currency:'jpy',customerId:s.customer!};
 if(o.kind==='checkout'){
  q.push(...prepareBookingStripeBinding(db,{...base,purpose:'restaurant_payment',objectId:v.id,objectKind:'checkout.session'}));
  if(v.status==='succeeded')q.push(...prepareBookingStripeBinding(db,{...base,purpose:'restaurant_payment',objectId:v.paymentIntent!,objectKind:'payment_intent'}));
 }else if(o.kind==='refund')q.push(...prepareBookingStripeBinding(db,{...base,purpose:'payment_refund',objectId:v.id,objectKind:'refund',paymentIntentId:s.paymentIntent!}));
 q.push(...await restaurantPaymentConsumer().result(db,o,s,v));
 return q;
}
