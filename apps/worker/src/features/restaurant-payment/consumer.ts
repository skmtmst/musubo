import { restaurantPaymentFeatureFence } from './access.js';
import { GapError } from '../../services/gap-common.js';
import { registerRestaurantPaymentConsumer, operationScope, type StripeTestConsumer, type Operation, type RequestSnapshot, type ProviderResult } from '../booking/stripe-test/index.js';
import { readPayment, assertChanged,staffFence } from './storage.js';
import { paymentResultStatements } from './settlement.js';
const consumer:StripeTestConsumer={
 authorizeStatements(db,o,s){return [restaurantPaymentFeatureFence(db,o.line_account_id),staffFence(db,o.line_account_id,s.actorId),db.prepare(`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM restaurant_reservation_payments p JOIN rt_stores t ON t.id=p.store_id AND t.line_account_id=p.line_account_id AND t.status='active' LEFT JOIN rt_reservations r ON r.id=p.reservation_id JOIN friends f ON f.id=p.friend_id AND f.line_account_id=p.line_account_id WHERE p.id=? AND p.line_account_id=? AND p.friend_id=? AND p.connected_account=? AND p.connection_identity=? AND p.customer_redacted_at IS NULL AND r.customer_anonymized=0 AND f.line_user_id=r.line_uid) THEN 'true' ELSE 'restaurant_payment_forbidden' END)`).bind(o.target_id,o.line_account_id,o.friend_id,o.connected_account,o.connection_identity)];},
 async authorize(db,o,s){try{await db.batch(consumer.authorizeStatements(db,o,s));return true;}catch{return false;}},
 async load(db,account,kind,id,input){
  const p=await readPayment(db,account,id);
  if(!Number.isSafeInteger(input.expectedVersion)||p.version!==input.expectedVersion)throw new GapError('stale_confirmation',409);
  if(kind==='checkout'){
   if(p.status!=='unpaid'||Date.parse(p.hold_until)<=Date.now()||input.policyAccepted!==true)throw new GapError('checkout_not_available',409);
   return {friend:p.friend_id,amount:p.deposit_amount,economicKey:'restaurant-checkout:'+p.id,snapshot:{policySnapshot:p.policy_snapshot_json}};
  }
  if(kind!=='refund'||p.status!=='refund_required'||p.refunded_amount!==0||!p.payment_intent_id)throw new GapError('full_refund_not_available',409);
  const origin=await db.prepare(`SELECT * FROM booking_stripe_test_operations WHERE line_account_id=? AND kind='checkout' AND target_id=? AND status='succeeded' AND provider_payment_id=? AND amount=?`).bind(account,id,p.payment_intent_id,p.deposit_amount).first<Operation>();
  if(!origin||origin.friend_id!==p.friend_id||origin.connected_account!==p.connected_account||origin.connection_identity!==p.connection_identity)throw new GapError('verified_stripe_payment_required',409);
  await operationScope(db,origin);
  return {friend:p.friend_id,amount:p.deposit_amount,economicKey:'restaurant-refund:'+origin.id,snapshot:{paymentIntent:p.payment_intent_id,customer:(JSON.parse(origin.request_json) as RequestSnapshot).customer}};
 },
 start(db,o,s){
  if(o.kind==='checkout')return [...consumer.authorizeStatements(db,o,s),db.prepare(`UPDATE restaurant_reservation_payments SET status='pending',version=version+1,updated_at=?
   WHERE id=? AND line_account_id=? AND status='unpaid' AND version=? AND deposit_amount=? AND connected_account=? AND connection_identity=?
   AND julianday(hold_until)>julianday('now') AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=reservation_id AND r.status='pending' AND r.confirmation_revision=reservation_revision AND julianday(r.hold_expires_at)>julianday('now'))`)
   .bind(new Date().toISOString(),o.target_id,o.line_account_id,s.expectedVersion,o.amount,o.connected_account,o.connection_identity),assertChanged(db)];
  return [...consumer.authorizeStatements(db,o,s),db.prepare(`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM restaurant_reservation_payments WHERE id=? AND line_account_id=? AND status='refund_required' AND version=? AND refunded_amount=0 AND payment_intent_id=? AND deposit_amount=? AND connected_account=? AND connection_identity=?) THEN 'true' ELSE 'restaurant_refund_conflict' END)`)
   .bind(o.target_id,o.line_account_id,s.expectedVersion,s.paymentIntent!,o.amount,o.connected_account,o.connection_identity)];
 },
 retire(db,o,_s,input,actorId){
  if(o.kind!=='refund')throw new GapError('new_reservation_required',409);
  return [restaurantPaymentFeatureFence(db,o.line_account_id),staffFence(db,o.line_account_id,actorId),db.prepare(`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM restaurant_reservation_payments WHERE id=? AND line_account_id=? AND version=? AND status='refund_required' AND refunded_amount=0 AND deposit_amount=?) THEN 'true' ELSE 'restaurant_refund_conflict' END)`).bind(o.target_id,o.line_account_id,input.expectedVersion,o.amount)];
 },
 result:paymentResultStatements,
};
registerRestaurantPaymentConsumer(consumer);
export { consumer as restaurantPaymentConsumer };
