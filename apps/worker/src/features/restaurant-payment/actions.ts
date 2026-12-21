import { workflowJson } from '@line-crm/db';
import { GapError } from '../../services/gap-common.js';
import { requireStripeTest, requireAccountAdmin, runOperation, operationDto } from '../booking/stripe-test/index.js';
import type { Env } from '../../worker-env.js';
import { cancellationQuote } from '../booking/booking-cancellation.js';
import { quotePayment } from './quote.js';
import { paymentPolicy } from './policy.js';
import { readPayment,paymentDto,staffFence,assertChanged, type Payment } from './storage.js';
import './consumer.js';
type Actor={id:string;name:string};
export function requireRestaurantPaymentTest(env:Partial<Env['Bindings']>){
 requireStripeTest(env);if(env.RESTAURANT_TEST_ENABLED!=='true')throw new GapError('restaurant_payment_test_not_enabled',503);
}
export async function beginPayment(db:D1Database,env:Env['Bindings'],account:string,reservation:string,key:string,input:Record<string,unknown>,actor:Actor){
 requireRestaurantPaymentTest(env);await requireAccountAdmin(db,account,actor.id);
 if(input.policyAccepted!==true||!Number.isSafeInteger(input.expectedVersion)||Object.keys(input).some(k=>!['expectedVersion','policyAccepted'].includes(k)))throw new GapError('payment_confirmation_required');
 const request=workflowJson({input,actorId:actor.id});
 let p=await db.prepare('SELECT * FROM restaurant_reservation_payments WHERE line_account_id=? AND reservation_id_history=?').bind(account,reservation).first<Payment>();
 let created=false;
 if(!p){
  const q=await quotePayment(db,account,reservation),r=q.r;
  if(r.confirmation_revision!==input.expectedVersion)throw new GapError('stale_confirmation',409);
  const conn=await db.prepare(`SELECT provider_account_id,connected_at FROM booking_payment_connections WHERE line_account_id=? AND provider='stripe' AND test_mode=1 AND disconnected_at IS NULL`).bind(account).first<{provider_account_id:string;connected_at:string}>();
  if(!conn)throw new GapError('payment_not_connected',409);
  const now=new Date().toISOString(),id=crypto.randomUUID();
  const inserted=await db.batch([staffFence(db,account,actor.id),db.prepare(`INSERT INTO restaurant_reservation_payments(id,line_account_id,tenant_id,store_id,reservation_id,reservation_id_history,friend_id,connected_account,connection_identity,amount_total,deposit_amount,balance_due,policy_snapshot_json,course_snapshot_json,reservation_snapshot_json,policy_version,reservation_revision,hold_until,request_key,request_json,created_at,updated_at)
   SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM rt_reservations r JOIN rt_stores s ON s.id=r.store_id AND s.line_account_id=? JOIN rt_menu_items m ON m.id=r.course_id AND m.store_id=r.store_id
   WHERE r.id=? AND r.status='pending' AND r.confirmation_revision=? AND r.customer_anonymized=0 AND r.line_uid=? AND r.guest_count=? AND r.starts_at=? AND r.ends_at=? AND r.table_id IS ? AND r.course_id=? AND julianday(r.hold_expires_at)>julianday('now') AND m.confirmation_revision=? AND m.price=? AND m.tax_mode='tax_included'
   AND EXISTS(SELECT 1 FROM restaurant_payment_policies WHERE store_id=s.id AND course_id=? AND version=? AND policy_json=?) AND (SELECT json_group_array(table_id) FROM (SELECT table_id FROM rt_reservation_table_links WHERE reservation_id=r.id ORDER BY table_id))=?) ON CONFLICT DO NOTHING`)
   .bind(id,account,r.tenant_id,r.store_id,r.id,r.id,r.friend_id,conn.provider_account_id,conn.connected_at,q.amounts.amountTotal,q.amounts.depositAmount,q.amounts.balanceDue,workflowJson(q.policy),workflowJson({id:r.course_id,name:r.course_name,unitPrice:r.price,quantity:r.guest_count,version:r.course_revision}),workflowJson({tableId:r.table_id,tableIds:JSON.parse(r.table_ids_json),startsAt:r.starts_at,endsAt:r.ends_at,guestCount:r.guest_count}),q.policyVersion,r.confirmation_revision,r.hold_expires_at,key,request,now,now,
    account,r.id,r.confirmation_revision,r.line_uid,r.guest_count,r.starts_at,r.ends_at,r.table_id,r.course_id,r.course_revision,r.price,q.policyCourse,q.policyVersion,workflowJson(q.policy),r.table_ids_json)]);
  created=inserted[1].meta.changes===1;
  p=await db.prepare('SELECT * FROM restaurant_reservation_payments WHERE id=? OR (line_account_id=? AND reservation_id_history=?)').bind(id,account,reservation).first<Payment>();
 }
 if(!p||p.request_key!==key||p.request_json!==request)throw new GapError('payment_idempotency_conflict',409);
 const op=await runOperation(db,env,account,'checkout',p.id,'restaurant-checkout:'+p.id,{targetType:'restaurant_payment',expectedVersion:1,policyAccepted:true},actor);
 return {created,payment:paymentDto(await readPayment(db,account,p.id)),operation:operationDto(op)};
}
export async function cancelPayment(db:D1Database,account:string,id:string,key:string,input:Record<string,unknown>,actor:Actor){
 await requireAccountAdmin(db,account,actor.id);const p=await readPayment(db,account,id),request=workflowJson({input,actorId:actor.id});
 const prior=await db.prepare('SELECT cancel_request_key k,cancel_request_json j FROM restaurant_reservation_payments WHERE id=?').bind(id).first<{k:string|null;j:string|null}>();
 if(prior?.k===key){if(prior.j!==request)throw new GapError('payment_idempotency_conflict',409);return paymentDto(p);}
 if(!['customer','store','no_show'].includes(String(input.kind))||!Number.isSafeInteger(input.expectedVersion)||Object.keys(input).some(k=>!['kind','expectedVersion'].includes(k)))throw new GapError('invalid_body');
 if(p.status!=='paid'||p.onsite_paid!==0)throw new GapError('payment_cancellation_not_available',409);
 const snap=JSON.parse(p.reservation_snapshot_json) as {startsAt:string};
 if(input.kind==='no_show'&&Date.parse(snap.startsAt)>Date.now())throw new GapError('no_show_not_yet',409);
 const policy=paymentPolicy(JSON.parse(p.policy_snapshot_json));
 const refundable=input.kind==='store'||input.kind==='customer'&&cancellationQuote(policy.cancellation,snap.startsAt,p.amount_total).feeNow===0;
 await db.batch([staffFence(db,account,actor.id),db.prepare(`UPDATE restaurant_reservation_payments SET status=?,cancel_kind=?,cancel_request_key=?,cancel_request_json=?,version=version+1,updated_at=?
  WHERE id=? AND line_account_id=? AND status='paid' AND onsite_paid=0 AND version=? AND cancel_request_key IS NULL`)
  .bind(refundable?'refund_required':'retained',input.kind,key,request,new Date().toISOString(),id,account,input.expectedVersion),assertChanged(db),
  db.prepare(`UPDATE rt_reservations SET status=?,hold_expires_at=NULL,confirmation_revision=confirmation_revision+1,customer_version=customer_version+1,updated_at=? WHERE id=? AND store_id=? AND status IN('confirmed','pending')`)
   .bind(input.kind==='no_show'?'no_show':'cancelled',new Date().toISOString(),p.reservation_id,p.store_id),assertChanged(db)]);
 return paymentDto(await readPayment(db,account,id));
}
export async function refundPayment(db:D1Database,env:Env['Bindings'],account:string,id:string,key:string,input:Record<string,unknown>,actor:Actor){
 requireRestaurantPaymentTest(env);
 if(input.confirmed!==true||input.confirmedIrreversible!==true||typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>500||Object.keys(input).some(k=>!['confirmed','confirmedIrreversible','reason','expectedVersion'].includes(k)))throw new GapError('refund_confirmation_required');
 const op=await runOperation(db,env,account,'refund',id,key,{...input,targetType:'restaurant_payment'},actor);
 return {payment:paymentDto(await readPayment(db,account,id)),operation:operationDto(op)};
}
export async function recordOnsitePayment(db:D1Database,account:string,id:string,key:string,input:Record<string,unknown>,actor:Actor){
 await requireAccountAdmin(db,account,actor.id);const p=await readPayment(db,account,id),request=workflowJson({input,actorId:actor.id});
 const prior=await db.prepare('SELECT onsite_request_key k,onsite_request_json j FROM restaurant_reservation_payments WHERE id=?').bind(id).first<{k:string|null;j:string|null}>();
 if(prior?.k===key){if(prior.j!==request)throw new GapError('payment_idempotency_conflict',409);return paymentDto(p);}
 if(!Number.isSafeInteger(input.expectedVersion)||Object.keys(input).some(k=>k!=='expectedVersion'))throw new GapError('invalid_body');
 await db.batch([staffFence(db,account,actor.id),db.prepare(`UPDATE restaurant_reservation_payments SET onsite_paid=balance_due,onsite_request_key=?,onsite_request_json=?,version=version+1,updated_at=?
 WHERE id=? AND line_account_id=? AND status='paid' AND onsite_paid=0 AND version=? AND onsite_request_key IS NULL AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=reservation_id AND r.status IN('seated','visited'))`)
 .bind(key,request,new Date().toISOString(),id,account,input.expectedVersion),assertChanged(db)]);
 return paymentDto(await readPayment(db,account,id));
}
