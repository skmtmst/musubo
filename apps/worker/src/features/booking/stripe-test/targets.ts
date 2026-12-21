import {requirePaymentAmount} from './amounts.js';
import { restaurantPaymentConsumer } from './consumers.js';
import { GapError } from '../../../services/gap-common.js';
import type { Kind,Operation,RequestSnapshot } from './types.js';
export async function scope(db:D1Database,account:string,friend:string){
 const row=await db.prepare(`SELECT a.tenant_id,c.provider_account_id,c.connected_at FROM line_accounts a
 JOIN tenants t ON t.id=a.tenant_id AND t.status='active'
 JOIN friends f ON f.line_account_id=a.id AND f.id=?
 JOIN booking_payment_connections c ON c.line_account_id=a.id AND c.provider='stripe' AND c.test_mode=1 AND c.disconnected_at IS NULL
 WHERE a.id=? AND a.is_active=1`).bind(friend,account).first<{tenant_id:string;provider_account_id:string;connected_at:string}>();
 if(!row||!/^acct_[A-Za-z0-9]+$/.test(row.provider_account_id))throw new GapError('stripe_test_scope_unavailable',409);
 return row;
}
export async function operationScope(db:D1Database,o:Operation){
 const s=await scope(db,o.line_account_id,o.friend_id);
 if(s.tenant_id!==o.tenant_id||s.provider_account_id!==o.connected_account||s.connected_at!==o.connection_identity)throw new GapError('stripe_test_connection_changed',409);
}
export interface Target {friend:string;amount:number;economicKey:string;snapshot:Partial<RequestSnapshot>;}
export async function loadTarget(db:D1Database,account:string,kind:Kind,id:string,input:Record<string,unknown>):Promise<Target>{
 if(input.targetType==='restaurant_payment')return restaurantPaymentConsumer().load(db,account,kind,id,input);
 if(kind==='setup'){
  if(input.policyAccepted!==true)throw new GapError('policy_acceptance_required');
  const b=await db.prepare(`SELECT friend_id,policy_snapshot_json FROM bookings WHERE id=? AND line_account_id=?`).bind(id,account).first<{friend_id:string;policy_snapshot_json:string|null}>();
  if(!b?.friend_id||!b.policy_snapshot_json)throw new GapError('booking_policy_required',409);
  return {friend:b.friend_id,amount:0,economicKey:'setup:'+id,snapshot:{bookingId:id,policySnapshot:b.policy_snapshot_json}};
 }
 const isCharge=kind==='charge'||input.targetType==='charge';
 const row=await db.prepare(isCharge?`SELECT c.*,b.friend_id,b.status booking_status FROM booking_charges c JOIN bookings b ON b.id=c.booking_id AND b.line_account_id=c.line_account_id WHERE c.id=? AND c.line_account_id=?`:
  `SELECT p.*,b.friend_id,b.status booking_status FROM booking_payments p JOIN bookings b ON b.id=p.booking_id AND b.line_account_id=p.line_account_id WHERE p.id=? AND p.line_account_id=? AND p.customer_redacted_at IS NULL`)
  .bind(id,account).first<{id:string;friend_id:string;booking_id:string;status:string;booking_status:string;amount:number;currency?:string;version?:number;confirmation_revision?:number;policy_snapshot_json?:string;provider?:string;provider_payment_id?:string;stripe_payment_intent_id?:string;refunded_amount?:number}>();
 if(!row)throw new GapError('not_found',404);
 if(!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion!==(row.version??row.confirmation_revision))throw new GapError('stale_confirmation',409);
 requirePaymentAmount(row.amount);
 if(!isCharge&&row.currency!=='JPY')throw new GapError('stripe_test_invalid_amount',409);
 if(kind==='refund'){
  if(row.status!==(isCharge?'succeeded':'paid')||(!isCharge&&row.refunded_amount!==0))throw new GapError('full_refund_not_available',409);
  const origin=await db.prepare(`SELECT * FROM booking_stripe_test_operations WHERE line_account_id=? AND target_id=? AND kind=? AND status='succeeded'`).bind(account,id,isCharge?'charge':'checkout').first<Operation>();
  if(!origin?.provider_payment_id||origin.amount!==row.amount||origin.provider_payment_id!==(isCharge?row.stripe_payment_intent_id:row.provider_payment_id))throw new GapError('verified_stripe_payment_required',409);
  await operationScope(db,origin);
  if(origin.friend_id!==row.friend_id)throw new GapError('stripe_test_customer_changed',409);
  return {friend:row.friend_id,amount:row.amount,economicKey:'refund:'+origin.id,snapshot:{customer:(JSON.parse(origin.request_json) as RequestSnapshot).customer,paymentIntent:origin.provider_payment_id,paymentId:isCharge?undefined:id,bookingId:row.booking_id}};
 }
 if(kind==='charge'){
  if(row.status!=='pending'||!['cancelled','no_show'].includes(row.booking_status))throw new GapError('charge_not_available',409);
  const paid=await db.prepare(`SELECT COALESCE(SUM(amount-refunded_amount),0) amount FROM booking_payments WHERE booking_id=? AND line_account_id=? AND status='paid'`).bind(row.booking_id,account).first<{amount:number}>();
  const uncertain=await db.prepare(`SELECT 1 FROM booking_payments WHERE booking_id=? AND line_account_id=? AND status='pending'`).bind(row.booking_id,account).first();
  const remaining=row.amount-(paid?.amount??0);
  if(uncertain||remaining<=0||!Number.isSafeInteger(remaining))throw new GapError('charge_balance_unavailable',409);
  requirePaymentAmount(remaining);
  return {friend:row.friend_id,amount:remaining,economicKey:'charge:'+row.booking_id,snapshot:{bookingId:row.booking_id,policySnapshot:row.policy_snapshot_json,paidTotal:paid?.amount??0,chargeTotal:row.amount}};
 }
 if(row.provider!=='stripe'||!['unpaid','pending'].includes(row.status)||!['requested','confirmed'].includes(row.booking_status))throw new GapError('checkout_not_available',409);
 return {friend:row.friend_id,amount:row.amount,economicKey:'checkout:'+row.booking_id,snapshot:{paymentId:id,bookingId:row.booking_id}};
}
export function scopeFence(db:D1Database,o:Operation){return db.prepare(`SELECT json(CASE WHEN EXISTS(
 SELECT 1 FROM line_accounts a JOIN tenants t ON t.id=a.tenant_id JOIN friends f ON f.line_account_id=a.id
 JOIN booking_payment_connections c ON c.line_account_id=a.id
 WHERE a.id=? AND a.tenant_id=? AND a.is_active=1 AND t.status='active' AND f.id=?
 AND c.provider='stripe' AND c.test_mode=1 AND c.disconnected_at IS NULL AND c.provider_account_id=? AND c.connected_at=?)
 THEN 'true' ELSE 'stripe_test_scope_changed' END)`).bind(o.line_account_id,o.tenant_id,o.friend_id,o.connected_account,o.connection_identity);}

export async function readOperation(db:D1Database,account:string,id:string){
 const o=await db.prepare('SELECT * FROM booking_stripe_test_operations WHERE id=? AND line_account_id=?').bind(id,account).first<Operation>();
 if(!o)throw new GapError('not_found',404);await operationScope(db,o);return o;
}
