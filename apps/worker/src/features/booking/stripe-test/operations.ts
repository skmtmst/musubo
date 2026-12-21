import { workflowJson } from '@line-crm/db';
import { GapError } from '../../../services/gap-common.js';
import { connectHash } from '../booking-stripe-connect.js';
import { runBookingExternalStep, reconcileBookingExternalStep } from '../booking-external-step.js';
import { returnOrigin, requireStripeTest, stripeRequest, type StripeTestEnv } from './transport.js';
import { loadTarget, operationScope, scope, readOperation } from './targets.js';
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
  authorize:async()=>{try{requireStripeTest(env);await operationScope(db,o);return Boolean(await db.prepare("SELECT 1 FROM staff_members WHERE id=? AND is_active=1 AND role IN('owner','admin') AND access_level='full'").bind(snapshot.actorId).first());}catch{return false;}},
  execute:async(signal,snapshot,identity)=>{
   try {const v=await stripeRequest(env,o.connected_account,'POST',pathFor(o),parameters(env,o,snapshot),identity.idempotencyKey,signal);
    return {kind:'success' as const,value:verifyResult(o,snapshot,v)};
   }catch{return {kind:'unknown' as const,reason:'invalid_response' as const};}
  },
  statements:(state,value)=>state.phase==='started'?startStatements(db,o,s):state.phase==='succeeded'&&value?resultStatements(db,o,s,value):[],
 });
 if(outcome.kind==='unknown')await db.prepare("UPDATE booking_stripe_test_operations SET status='unknown',updated_at=? WHERE id=? AND status IN('pending','processing')").bind(new Date().toISOString(),o.id).run();
 if(['conflict','storage_error','stopped'].includes(outcome.kind))throw new GapError('stripe_test_operation_held',409);
 await (await import('./webhooks.js')).drainStripeTestReceipts(db);
 return readOperation(db,o.line_account_id,o.id);
}
async function save(db:D1Database,account:string,kind:Kind,id:string,key:string,input:Record<string,unknown>,s:RequestSnapshot,friend:string,amount:number,economic:string){
 const c=await scope(db,account,friend),now=new Date().toISOString(),op=crypto.randomUUID();
 await db.prepare(`INSERT INTO booking_stripe_test_operations(id,line_account_id,tenant_id,friend_id,connected_account,connection_identity,kind,target_id,economic_key,request_key,request_json,amount,created_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).bind(op,account,c.tenant_id,friend,c.provider_account_id,c.connected_at,kind,id,economic,key,workflowJson({...s,request:input}),amount,now,now).run();
 const row=await db.prepare('SELECT * FROM booking_stripe_test_operations WHERE line_account_id=? AND kind=? AND target_id=?').bind(account,kind,id).first<Operation>();
 if(!row||row.request_key!==key||row.request_json!==workflowJson({...s,request:input}))throw new GapError('stripe_test_idempotency_conflict',409);
 return row;
}
export async function runOperation(db:D1Database,env:StripeTestEnv,account:string,kind:Exclude<Kind,'customer'>,id:string,key:string,input:Record<string,unknown>,actor:{id:string;name:string}){
 requireStripeTest(env);
 const old=await db.prepare('SELECT * FROM booking_stripe_test_operations WHERE line_account_id=? AND kind=? AND target_id=?').bind(account,kind,id).first<Operation>();
 if(old){
  await operationScope(db,old);
  const saved=JSON.parse(old.request_json) as RequestSnapshot & {request:Record<string,unknown>};
  if(old.request_key!==key||workflowJson(saved.request)!==workflowJson(input)||saved.actorId!==actor.id)throw new GapError('stripe_test_idempotency_conflict',409);
  return perform(db,env,old,saved);
 }
 const target=await loadTarget(db,account,kind,id,input),c=await scope(db,account,target.friend);
 const s:RequestSnapshot={...input,...target.snapshot,actorId:actor.id,actorLabel:actor.name,targetType:kind==='setup'?'booking':kind==='charge'||input.targetType==='charge'?'charge':'payment'};
 if(kind==='checkout'||kind==='setup'){s.returnOrigin=returnOrigin(env);s.expiresAt=Math.floor(Date.now()/1000)+3600;}
 if(kind!=='refund'){
  const card=await db.prepare(`SELECT stripe_customer_id,stripe_payment_method_id FROM booking_payment_methods WHERE line_account_id=? AND friend_id=? AND status='ready' AND test_mode=1 AND connected_account=? ORDER BY created_at DESC,id DESC LIMIT 1`)
   .bind(account,target.friend,c.provider_account_id).first<{stripe_customer_id:string;stripe_payment_method_id:string}>();
  if(kind==='charge'&&!card)throw new GapError('verified_card_required',409);
  if(card){s.customer=card.stripe_customer_id;s.paymentMethod=card.stripe_payment_method_id;}
  else{
   const customer=await db.prepare("SELECT * FROM booking_stripe_test_operations WHERE line_account_id=? AND kind='customer' AND target_id=?")
    .bind(account,target.friend).first<Operation>()??await save(db,account,'customer',target.friend,'customer:'+target.friend,{},
    {actorId:actor.id,actorLabel:actor.name,targetType:'customer'},target.friend,0,'customer:'+target.friend);
   const result=await perform(db,env,customer,JSON.parse(customer.request_json));
   if(result.status!=='succeeded'||!result.provider_object_id)throw new GapError('stripe_test_customer_pending',409);
   s.customer=result.provider_object_id;
  }
 }
 const o=await save(db,account,kind,id,key,input,s,target.friend,target.amount,target.economicKey);
 return perform(db,env,o,s);
}
export async function retrieveOperation(db:D1Database,env:StripeTestEnv,account:string,id:string){
 requireStripeTest(env);const o=await readOperation(db,account,id),s=JSON.parse(o.request_json) as RequestSnapshot;
 if(['succeeded','expired','canceled'].includes(o.status)||(o.status==='failed'&&o.kind!=='charge'))return o;
 const verify=async()=>{
  try{await operationScope(db,o);const value=await retrieveProviderOperation(env,o,s);return value?{verified:true as const,value}:{verified:false as const};}
  catch{return {verified:false as const};}
 };
 if(o.status==='unknown')await reconcileBookingExternalStep<RequestSnapshot,ProviderResult>(db,operationRef(o),verify,value=>resultStatements(db,o,s,value));
 else{const evidence=await verify();if(evidence.verified)await db.batch(resultStatements(db,o,s,evidence.value));}
 return readOperation(db,account,id);
}
