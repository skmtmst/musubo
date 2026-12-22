import { restaurantPaymentConsumer } from './consumers.js';
import {retireOperation} from './retirement.js';
import {requireAdmin,requireAccountAdmin,accountAdminFence} from './admin.js';
import { getWorkflowStep, workflowJson } from '@line-crm/db';
import { GapError } from '../../../services/gap-common.js';
import { connectHash } from '../booking-stripe-connect.js';
import { runBookingExternalStep, reconcileBookingExternalStep } from '../booking-external-step.js';
import { returnOrigin, requireStripeTest, stripeRequest, type StripeTestEnv } from './transport.js';
import { loadTarget, operationScope, scope, readOperation, scopeFence } from './targets.js';
import { parameters, pathFor, retrieveProviderOperation, verifyResult } from './provider.js';
import { resultStatements, startStatements } from './effects.js';
import { operationRef, type Kind, type Operation, type ProviderResult, type RequestSnapshot } from './types.js';
export { readOperation } from './targets.js';
async function perform(db:D1Database,env:StripeTestEnv,o:Operation,s:RequestSnapshot){
 requireStripeTest(env);await operationScope(db,o);
 const {request:_,...snapshot}=s as RequestSnapshot & {request?:unknown};
 const digest=await connectHash(workflowJson({kind:o.kind,target:o.target_id,amount:o.amount,currency:o.currency,snapshot}));
 const outcome=await runBookingExternalStep(db,{
  ref:operationRef(o),identity:{scope:{accountId:o.line_account_id,storeId:o.line_account_id,destination:'stripe-test',connectionId:o.connected_account+':'+o.connection_identity},
   operationId:o.id,idempotencyKey:'booking-test:'+o.id,snapshotId:digest,effect:'write'},
  snapshot,policy:{category:'api',maxAttempts:1,timeoutMs:10_000,deadlineAt:Date.parse(o.created_at)+86_400_000,wait:{kind:'fixed',delaysMs:[]}},
  authorize:async()=>{try{requireStripeTest(env);await operationScope(db,o);await requireAdmin(db,o.tenant_id,snapshot.actorId);return snapshot.targetType!=='restaurant_payment'||await restaurantPaymentConsumer().authorize(db,o,snapshot);}catch{return false;}},
  execute:async(signal,snapshot,identity)=>{
   try {const v=await stripeRequest(env,o.connected_account,'POST',pathFor(o),parameters(env,o,snapshot),identity.idempotencyKey,signal);
    return {kind:'success' as const,value:verifyResult(o,snapshot,v)};
   }catch{return {kind:'unknown' as const,reason:'invalid_response' as const};}
  },
  statements:(state,value)=>state.phase==='started'?startStatements(db,o,s):state.phase==='succeeded'&&value?resultStatements(db,o,s,value):[],
 });
 if(outcome.kind==='unknown'||(outcome.kind==='storage_error'&&outcome.state.attempts>0))await db.prepare("UPDATE booking_stripe_test_operations SET status='unknown',updated_at=? WHERE id=? AND status IN('pending','processing')").bind(new Date().toISOString(),o.id).run();
 if(outcome.kind==='conflict'){const checkpoint=await getWorkflowStep(db,operationRef(o));if(checkpoint&&['unknown','succeeded'].includes(checkpoint.status))return readOperation(db,o.line_account_id,o.id);}
 if(['conflict','storage_error','stopped'].includes(outcome.kind))throw new GapError('stripe_test_operation_held',409);
 await (await import('./webhooks.js')).drainStripeTestReceipts(db);
 return readOperation(db,o.line_account_id,o.id);
}
async function save(db:D1Database,account:string,kind:Kind,id:string,key:string,input:Record<string,unknown>,s:RequestSnapshot,friend:string,amount:number,economic:string){
 const c=await scope(db,account,friend),now=new Date().toISOString(),op=crypto.randomUUID();
 const candidate={id:op,line_account_id:account,tenant_id:c.tenant_id,friend_id:friend,connected_account:c.provider_account_id,connection_identity:c.connected_at,kind,target_id:id,amount} as Operation;
 if(s.targetType==='restaurant_payment'&&!await restaurantPaymentConsumer().authorize(db,candidate,s))throw new GapError('stripe_test_admin_required',403);
 try{await db.batch([accountAdminFence(db,account,s.actorId),...(s.targetType==='restaurant_payment'?restaurantPaymentConsumer().authorizeStatements(db,candidate,s):[]),db.prepare(`INSERT INTO booking_stripe_test_operations(id,line_account_id,tenant_id,friend_id,connected_account,connection_identity,kind,target_id,economic_key,request_key,request_json,amount,created_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).bind(op,account,c.tenant_id,friend,c.provider_account_id,c.connected_at,kind,id,economic,key,workflowJson({...s,request:input}),amount,now,now)]);}catch(error){if(String(error).includes('malformed JSON'))throw new GapError('stripe_test_operation_held',409);throw error;}
 const row=await db.prepare('SELECT * FROM booking_stripe_test_operations WHERE line_account_id=? AND kind=? AND target_id=? AND active_slot=1').bind(account,kind,id).first<Operation>();
 const saved=row?JSON.parse(row.request_json) as RequestSnapshot & {request:Record<string,unknown>}:null;
 if(!row||row.request_key!==key||workflowJson(saved?.request)!==workflowJson(input)||saved?.actorId!==s.actorId
  ||row.amount!==amount||row.friend_id!==friend||row.tenant_id!==c.tenant_id||row.connected_account!==c.provider_account_id||row.connection_identity!==c.connected_at)throw new GapError('stripe_test_idempotency_conflict',409);
 return row;
}
export async function runOperation(db:D1Database,env:StripeTestEnv,account:string,kind:Exclude<Kind,'customer'>,id:string,key:string,input:Record<string,unknown>,actor:{id:string;name:string}){
 requireStripeTest(env);await requireAccountAdmin(db,account,actor.id);
 const prior=await db.prepare('SELECT * FROM booking_stripe_test_operations WHERE line_account_id=? AND kind=? AND request_key=?').bind(account,kind,key).first<Operation>();
 if(prior){
  const saved=JSON.parse(prior.request_json) as RequestSnapshot & {request:Record<string,unknown>};
  if((kind==='setup'?saved.bookingId!==id:prior.target_id!==id)||workflowJson(saved.request)!==workflowJson(input)||saved.actorId!==actor.id)throw new GapError('stripe_test_idempotency_conflict',409);
  await operationScope(db,prior);return perform(db,env,prior,saved);
 }
 let targetId=id;
 if(kind==='setup'){
  const initial=await loadTarget(db,account,kind,id,input),connection=await scope(db,account,initial.friend);
  targetId=await connectHash(workflowJson({booking:id,account,connect:connection.provider_account_id,identity:connection.connected_at}));
 }
 const active=await db.prepare('SELECT * FROM booking_stripe_test_operations WHERE line_account_id=? AND kind=? AND target_id=? AND active_slot=1').bind(account,kind,targetId).first<Operation>();
 if(active?.request_key===key){
  const saved=JSON.parse(active.request_json) as RequestSnapshot & {request:Record<string,unknown>};
  if(workflowJson(saved.request)!==workflowJson(input)||saved.actorId!==actor.id)throw new GapError('stripe_test_idempotency_conflict',409);
  await operationScope(db,active);return perform(db,env,active,saved);
 }
 const replacementVersion=active?await retireOperation(db,env,active,input,actor.id):undefined;
 const effective=replacementVersion===undefined?input:{...input,expectedVersion:replacementVersion};
 const target=await loadTarget(db,account,kind,id,effective),c=await scope(db,account,target.friend);
 const s:RequestSnapshot={...effective,...target.snapshot,actorId:actor.id,actorLabel:actor.name,targetType:input.targetType==='restaurant_payment'?'restaurant_payment':kind==='setup'?'booking':kind==='charge'||input.targetType==='charge'?'charge':'payment'};
 if(kind==='checkout'||kind==='setup'){s.returnOrigin=returnOrigin(env);s.expiresAt=Math.floor(Date.now()/1000)+3600;}
 if(kind!=='refund'){
  const card=await db.prepare(`SELECT stripe_customer_id,stripe_payment_method_id FROM booking_payment_methods WHERE line_account_id=? AND friend_id=? AND status='ready' AND test_mode=1 AND connected_account=? AND connection_identity=? ORDER BY created_at DESC,id DESC LIMIT 1`)
   .bind(account,target.friend,c.provider_account_id,c.connected_at).first<{stripe_customer_id:string;stripe_payment_method_id:string}>();
  if(kind==='charge'&&!card)throw new GapError('verified_card_required',409);
  if(card){s.customer=card.stripe_customer_id;s.paymentMethod=card.stripe_payment_method_id;}
  else{
   const customerTarget=await connectHash(workflowJson({friend:target.friend,account,connect:c.provider_account_id,identity:c.connected_at}));
   const customerKey='!internal:customer:'+customerTarget;
   const customer=await db.prepare("SELECT * FROM booking_stripe_test_operations WHERE line_account_id=? AND kind='customer' AND target_id=?")
    .bind(account,customerTarget).first<Operation>()??await save(db,account,'customer',customerTarget,customerKey,{},
    {actorId:actor.id,actorLabel:actor.name,targetType:'customer'},target.friend,0,customerKey);
   const result=await perform(db,env,customer,JSON.parse(customer.request_json));
   if(result.status!=='succeeded'||!result.provider_object_id)throw new GapError('stripe_test_customer_pending',409);
   s.customer=result.provider_object_id;
  }
 }
 const o=await save(db,account,kind,targetId,key,input,s,target.friend,target.amount,kind==='setup'?'setup:'+targetId:target.economicKey);
 return perform(db,env,o,JSON.parse(o.request_json));
}
export async function retrieveOperation(db:D1Database,env:StripeTestEnv,account:string,id:string){
 requireStripeTest(env);const o=await readOperation(db,account,id),s=JSON.parse(o.request_json) as RequestSnapshot;
 const checkpoint=await getWorkflowStep(db,operationRef(o));
 const unsettled=checkpoint?.status==='unknown';
 if(!unsettled&&(['succeeded','expired','canceled'].includes(o.status)||(o.status==='failed'&&o.kind!=='charge')))return o;
 const verify=async()=>{
  try{await operationScope(db,o);const value=await retrieveProviderOperation(env,o,s);return value?{verified:true as const,value}:{verified:false as const};}
  catch{return {verified:false as const};}
 };
 if(unsettled)await reconcileBookingExternalStep<RequestSnapshot,ProviderResult>(db,operationRef(o),verify,value=>o.status===value.status&&o.provider_object_id===value.id?[scopeFence(db,o)]:resultStatements(db,o,s,value));
 else if(checkpoint?.status==='succeeded'){const evidence=await verify();if(evidence.verified)await db.batch(await resultStatements(db,o,s,evidence.value));}
 return readOperation(db,account,id);
}
