import { applyBookingStripeReceipt, type BookingStripeEvent } from '../booking-stripe-webhooks/index.js';
import { resultStatements } from './effects.js';
import { readOperation } from './targets.js';
import type { Operation, ProviderResult, RequestSnapshot } from './types.js';
import { GapError } from '../../../services/gap-common.js';
function eventResult(o:Operation,s:RequestSnapshot,e:BookingStripeEvent):ProviderResult{
 const v=e.object;
 const result:ProviderResult={id:o.provider_object_id!,status:'processing',customer:s.customer!,paymentMethod:null,paymentIntent:o.provider_payment_id,url:null};
 if(o.kind==='charge'){
  if(v.kind!=='payment_intent'||v.id!==o.provider_object_id)throw new GapError('stripe_test_event_mismatch',409);
  if(e.type==='payment_intent.succeeded'&&v.status==='succeeded'&&v.amountReceived===o.amount){
   if(v.paymentMethod!==s.paymentMethod)throw new GapError('stripe_test_event_card_mismatch',409);
   result.status='succeeded';result.paymentIntent=v.id;
  }else if(e.type==='payment_intent.payment_failed')result.status='failed';
  else if(e.type==='payment_intent.canceled')result.status='canceled';
 }else if(o.kind==='checkout'){
  if(v.kind!=='checkout.session'||v.id!==o.provider_object_id)throw new GapError('stripe_test_event_mismatch',409);
  if(e.type==='checkout.session.expired')result.status='expired';
  if(e.type==='checkout.session.completed'&&v.status==='complete'&&v.paymentStatus==='paid'&&v.paymentIntent){result.status='succeeded';result.paymentIntent=v.paymentIntent;}
 }else if(o.kind==='setup'){
  if(v.kind==='checkout.session'){
   if(v.id!==o.provider_object_id)throw new GapError('stripe_test_event_mismatch',409);
   if(e.type==='checkout.session.expired')result.status='expired';
   if(v.setupIntent)result.setupIntent=v.setupIntent;
  }else{
   result.setupIntent=v.id;
   if(e.type==='setup_intent.succeeded'&&v.status==='succeeded'&&v.paymentMethod){result.status='succeeded';result.paymentMethod=v.paymentMethod;}
   if(e.type==='setup_intent.canceled')result.status='canceled';
   if(e.type==='setup_intent.setup_failed')result.status='failed';
  }
 }else if(o.kind==='refund'){
  if(v.kind!=='refund'||v.id!==o.provider_object_id||v.paymentIntent!==s.paymentIntent)throw new GapError('stripe_test_event_mismatch',409);
  if(!['succeeded','failed','canceled','pending','requires_action'].includes(v.status??''))throw new GapError('stripe_test_event_status_mismatch',409);
  result.status=v.status==='pending'?'processing':v.status!;result.paymentIntent=s.paymentIntent!;
 }else throw new GapError('stripe_test_event_mismatch',409);
 return result;
}
/** Only the C4-owned binding is consumed here; monthly/pass consumers keep their own callbacks. */
export async function applyStripeTestEvent(db:D1Database,event:BookingStripeEvent){
 const found=await db.prepare(`SELECT o.id,o.line_account_id FROM booking_stripe_test_operations o JOIN workflow_steps w
  ON w.scope_id=? AND w.process_kind='booking_stripe_object' AND w.subject_id=? AND w.step_key='binding'
  AND json_extract(w.input_json,'$.targetId')=o.id`).bind('stripe-test:'+event.account,event.object.id).first<{id:string;line_account_id:string}>();
 if(!found)return 'pending';
 return applyBookingStripeReceipt(db,event.account,event.id,async({binding,event:e})=>{
  const o=await readOperation(db,found.line_account_id,found.id),s=JSON.parse(o.request_json) as RequestSnapshot;
  if(binding.targetId!==o.id||binding.accountId!==o.line_account_id||binding.friendId!==o.friend_id||binding.tenantId!==o.tenant_id)throw new GapError('stripe_test_event_scope_mismatch',409);
  if(o.active_slot===0)return [];
  if(s.targetType==='restaurant_payment'&&o.kind==='checkout'&&e.object.kind==='payment_intent')return [];
  if(['succeeded','canceled'].includes(o.status)||(o.status==='expired'&&s.targetType!=='restaurant_payment')||(o.status==='failed'&&!(o.kind==='charge'&&e.type==='payment_intent.succeeded')))return [];
  return resultStatements(db,o,s,eventResult(o,s,e));
 });
}
/** Recover early receipts after the saved object binding appears. Only DB work, bounded per invocation. */
export async function drainStripeTestReceipts(db:D1Database){
 const rows=await db.prepare(`SELECT r.input_json FROM workflow_steps r JOIN workflow_steps b
 ON b.scope_id=r.scope_id AND b.process_kind='booking_stripe_object' AND b.step_key='binding'
 AND b.subject_id=json_extract(r.input_json,'$.event.object.id')
 JOIN booking_stripe_test_operations o ON o.id=json_extract(b.input_json,'$.targetId')
 JOIN booking_payment_connections live ON live.line_account_id=o.line_account_id AND live.disconnected_at IS NULL AND live.test_mode=1 AND live.provider_account_id=o.connected_account AND live.connected_at=o.connection_identity
 WHERE r.process_kind='booking_stripe_webhook' AND r.step_key='apply' AND r.status='pending'
 AND r.customer_redaction_requested_at IS NULL AND r.error_code IS NULL ORDER BY r.created_at LIMIT 100`).all<{input_json:string}>();
 for(const row of rows.results)await applyStripeTestEvent(db,(JSON.parse(row.input_json) as {event:BookingStripeEvent}).event);
}

/** Refund objects have no livemode in the pinned API. Signature + test envelope + saved parent PaymentIntent binding are all required. */
export function connectTestRefundEnvelope(value:unknown):boolean{
 const e=value as {livemode?:unknown;type?:unknown;data?:{object?:{object?:unknown;livemode?:unknown}}}|null;
 return e?.livemode===false&&typeof e.type==='string'&&['refund.created','refund.updated','refund.failed'].includes(e.type)
  &&e.data?.object?.object==='refund'&&(e.data.object.livemode===undefined||e.data.object.livemode===false);
}
