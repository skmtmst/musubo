import { retireUnsentRestaurantRefund } from './unsent-retirement.js';
import {getWorkflowStep,workflowJson} from '@line-crm/db';
import { restaurantPaymentConsumer } from './consumers.js';
import {GapError} from '../../../services/gap-common.js';
import {runBookingExternalStep,reconcileBookingExternalStep} from '../booking-external-step.js';
import {connectHash} from '../booking-stripe-connect.js';
import {adminFence,requireAdmin} from './admin.js';
import {operationScope,scopeFence} from './targets.js';
import {pathFor,retrieveProviderOperation,verifyResult} from './provider.js';
import {stripeRequest,type StripeTestEnv} from './transport.js';
import {operationRef,type Operation,type RequestSnapshot} from './types.js';
const hold=()=>new GapError('stripe_test_reconcile_required',409);
function canceledObject(o:Operation,s:RequestSnapshot,v:Record<string,unknown>,object:string,id:string){
 return v.id===id&&v.object===object&&v.livemode===false&&v.customer===s.customer
  &&(v.metadata as {operation_id?:unknown})?.operation_id===o.id
  &&(object==='setup_intent'||(v.amount===o.amount&&v.currency==='jpy'));
}
async function cancel(db:D1Database,env:StripeTestEnv,o:Operation,s:RequestSnapshot,actor:string,resource:string,id:string){
 const ref={...operationRef(o),stepKey:'retire'},session=resource==='checkout/sessions',action=session?'expire':'cancel';
 const identity={scope:{accountId:o.line_account_id,storeId:o.line_account_id,destination:'stripe-test',connectionId:o.connected_account+':'+o.connection_identity},
  operationId:o.id+':retire',idempotencyKey:'booking-test-retire:'+o.id,snapshotId:await connectHash(workflowJson({id,resource,customer:s.customer,amount:o.amount})),effect:'write' as const};
 const outcome=await runBookingExternalStep(db,{ref,identity,snapshot:{id,resource},
  policy:{category:'api',maxAttempts:1,timeoutMs:10_000,deadlineAt:Date.now()+86_400_000,wait:{kind:'fixed',delaysMs:[]}},
  authorize:async()=>{try{await operationScope(db,o);await requireAdmin(db,o.tenant_id,actor);return true;}catch{return false;}},
  execute:async signal=>{
   try{const v=await stripeRequest(env,o.connected_account,'POST','/'+resource+'/'+id+'/'+action,new URLSearchParams(),identity.idempotencyKey,signal);
    const closed=session?verifyResult(o,s,v).status==='expired':canceledObject(o,s,v,'payment_intent',id)&&v.status==='canceled';
    return closed?{kind:'success' as const,value:{id,status:session?'expired':'canceled'}}:{kind:'unknown' as const,reason:'invalid_response' as const};
   }catch{return {kind:'unknown' as const,reason:'invalid_response' as const};}
  },statements:state=>state.phase==='started'?[scopeFence(db,o),adminFence(db,o.tenant_id,actor),
   db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM booking_stripe_test_operations WHERE id=? AND active_slot=1 AND status IN('failed','canceled')) THEN 'true' ELSE 'stripe_test_retire_conflict' END)").bind(o.id)]:[]});
 if(outcome.kind!=='success'&&outcome.kind!=='succeeded')throw hold();
}
async function terminalProof(db:D1Database,env:StripeTestEnv,o:Operation,s:RequestSnapshot,actor:string){
 if(!o.provider_object_id)throw hold();
 if(o.kind==='charge'){
  const v=await stripeRequest(env,o.connected_account,'GET',pathFor(o)+'/'+o.provider_object_id,new URLSearchParams());
  if(!canceledObject(o,s,v,'payment_intent',o.provider_object_id))throw hold();
  if(v.status==='requires_payment_method')await cancel(db,env,o,s,actor,'payment_intents',o.provider_object_id);
  else if(v.status!=='canceled')throw hold();
 }else if(o.kind==='setup'){
  const v=await stripeRequest(env,o.connected_account,'GET',pathFor(o)+'/'+o.provider_object_id,new URLSearchParams());
  const result=verifyResult(o,s,v);
  if(result.status!=='expired'){
   if(v.status!=='open')throw hold();
   await cancel(db,env,o,s,actor,'checkout/sessions',o.provider_object_id);
  }
 }else{
  const result=await retrieveProviderOperation(env,o,s);
  if(!result||(o.kind==='checkout'?result.status!=='expired':!['failed','canceled'].includes(result.status)))throw hold();
 }
 const ref={...operationRef(o),stepKey:'retire'},checkpoint=await getWorkflowStep(db,ref);
 if(checkpoint?.status==='unknown')await reconcileBookingExternalStep(db,ref,async()=>({verified:true as const,value:{id:o.provider_object_id,status:o.kind==='setup'?'expired':'canceled'}}),()=>[scopeFence(db,o),adminFence(db,o.tenant_id,actor)]);
}
/** A new monetary key is allowed only after a read proves the old provider object cannot collect money. */
export async function retireOperation(db:D1Database,env:StripeTestEnv,o:Operation,input:Record<string,unknown>,actor:string):Promise<number|undefined>{
 await operationScope(db,o);await requireAdmin(db,o.tenant_id,actor);
 const s=JSON.parse(o.request_json) as RequestSnapshot,charge=o.kind==='charge';
 if(o.kind==='refund'&&s.targetType==='restaurant_payment'&&o.status==='pending'){await retireUnsentRestaurantRefund(db,o,s,input,actor);return undefined;}
 if(!['failed','expired','canceled'].includes(o.status)||o.active_slot!==1)throw hold();
 if(o.kind!=='setup'&&s.targetType!=='restaurant_payment'){
  const row=await db.prepare(charge?'SELECT version revision FROM booking_charges WHERE id=? AND line_account_id=?':'SELECT confirmation_revision revision FROM booking_payments WHERE id=? AND line_account_id=?')
   .bind(o.target_id,o.line_account_id).first<{revision:number}>();
  if(o.kind==='refund'){
   const table=s.targetType==='charge'?'booking_charges':'booking_payments',column=s.targetType==='charge'?'version':'confirmation_revision';
   const parent=await db.prepare(`SELECT ${column} revision FROM ${table} WHERE id=? AND line_account_id=?`).bind(o.target_id,o.line_account_id).first<{revision:number}>();
   if(!parent||parent.revision!==input.expectedVersion)throw new GapError('stale_confirmation',409);
  }else if(!row||row.revision!==input.expectedVersion)throw new GapError('stale_confirmation',409);
 }
 await terminalProof(db,env,o,s,actor);
 const q=[scopeFence(db,o),adminFence(db,o.tenant_id,actor),db.prepare(`SELECT json(CASE WHEN EXISTS(
  SELECT 1 FROM booking_stripe_test_operations WHERE id=? AND active_slot=1 AND status IN('failed','expired','canceled')) THEN 'true' ELSE 'stripe_test_retire_conflict' END)`).bind(o.id)];
 if(s.targetType==='restaurant_payment')q.push(...restaurantPaymentConsumer().retire(db,o,s,input,actor));
 else if(charge){
  if(!Number.isSafeInteger(s.chargeTotal))throw hold();
  q.push(db.prepare(`UPDATE booking_charges SET status='pending',amount=?,stripe_payment_intent_id=NULL,source_operation_id=NULL,idempotency_key=NULL,version=version+1
   WHERE id=? AND line_account_id=? AND source_operation_id=? AND status='failed' AND version=? AND amount=?`)
   .bind(s.chargeTotal!,o.target_id,o.line_account_id,o.id,input.expectedVersion,o.amount),db.prepare("SELECT json(CASE WHEN changes()=1 THEN 'true' ELSE 'stripe_test_retire_parent_conflict' END)"));
 }else if(o.kind==='checkout')q.push(db.prepare(`UPDATE booking_payments SET status='unpaid',provider='stripe',provider_payment_id=NULL,confirmation_revision=confirmation_revision+1
  WHERE id=? AND line_account_id=? AND status IN('unpaid','pending','expired') AND confirmation_revision=? AND amount=? AND refunded_amount=0
  AND (hold_until IS NULL OR julianday(hold_until)>julianday('now'))
  AND EXISTS(SELECT 1 FROM bookings b WHERE b.id=booking_payments.booking_id AND b.line_account_id=booking_payments.line_account_id AND b.friend_id=? AND b.status IN('requested','confirmed'))`)
  .bind(o.target_id,o.line_account_id,input.expectedVersion,o.amount,o.friend_id),db.prepare("SELECT json(CASE WHEN changes()=1 THEN 'true' ELSE 'stripe_test_retire_parent_conflict' END)"));
 q.push(db.prepare("UPDATE booking_stripe_test_operations SET active_slot=0,retired_at=? WHERE id=? AND active_slot=1").bind(new Date().toISOString(),o.id));
 try{await db.batch(q);}catch{throw hold();}
 return charge||o.kind==='checkout'?Number(input.expectedVersion)+1:undefined;
}
