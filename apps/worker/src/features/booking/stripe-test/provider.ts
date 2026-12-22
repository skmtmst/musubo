import { GapError } from '../../../services/gap-common.js';
import { returnOrigin, stripeRequest, type StripeTestEnv } from './transport.js';
import type { Operation,ProviderResult,RequestSnapshot } from './types.js';
const id=(v:unknown,prefix:string)=>typeof v==='string'&&new RegExp('^'+prefix+'_[A-Za-z0-9_]+$').test(v)?v:null;
export function pathFor(o:Operation){return o.kind==='customer'?'/customers':o.kind==='setup'||o.kind==='checkout'?'/checkout/sessions':o.kind==='charge'?'/payment_intents':'/refunds';}
export function parameters(env:StripeTestEnv,o:Operation,s:RequestSnapshot){
 const p=new URLSearchParams({'metadata[operation_id]':o.id});
 if(o.kind==='customer')return p;
 if(o.kind==='refund'){p.set('payment_intent',s.paymentIntent!);p.set('amount',String(o.amount));return p;}
 p.set('customer',s.customer!);
 if(o.kind==='charge'){
  p.set('amount',String(o.amount));p.set('currency','jpy');p.set('payment_method',s.paymentMethod!);p.set('off_session','true');p.set('confirm','true');
 }else{
  p.set('mode',o.kind==='setup'?'setup':'payment');p.set('payment_method_types[0]','card');
  const base=(s.returnOrigin??returnOrigin(env))+'/booking/history';
  p.set('success_url',base+'?stripe_test=returned');p.set('cancel_url',base+'?stripe_test=canceled');
  p.set('expires_at',String(s.expiresAt!));
  if(o.kind==='setup')p.set('setup_intent_data[metadata][operation_id]',o.id);
  else{
   p.set('line_items[0][price_data][currency]','jpy');p.set('line_items[0][price_data][unit_amount]',String(o.amount));
   p.set('line_items[0][price_data][product_data][name]','予約の試験決済');p.set('line_items[0][quantity]','1');
   p.set('payment_intent_data[metadata][operation_id]',o.id);
  }
 }
 return p;
}
/** Validate ownership and amounts before reducing the provider object to an allowlist. */
export function verifyResult(o:Operation,s:RequestSnapshot,v:Record<string,unknown>):ProviderResult {
 const metadata=v.metadata as {operation_id?:unknown}|undefined;
 if(metadata?.operation_id!==o.id)throw new GapError('stripe_test_object_mismatch',409);
 const refund=o.kind==='refund',customer=o.kind==='customer',session=o.kind==='setup'||o.kind==='checkout';
 const oid=id(v.id,customer?'cus':refund?'re':session?'cs':'pi');
 if(!oid||(session&&!oid.startsWith('cs_test_'))||(refund&&v.livemode===true)||v.object!==(customer?'customer':refund?'refund':session?'checkout.session':'payment_intent')||(!refund&&v.livemode!==false))throw new GapError('stripe_test_object_mismatch',409);
 if(!customer&&!refund&&v.customer!==s.customer)throw new GapError('stripe_test_customer_mismatch',409);
 if(refund&&v.customer!==undefined&&v.customer!==null&&v.customer!==s.customer)throw new GapError('stripe_test_customer_mismatch',409);
 if(refund&&v.payment_intent!==s.paymentIntent)throw new GapError('stripe_test_payment_mismatch',409);
 if(o.kind==='charge'&&v.payment_method!==s.paymentMethod)throw new GapError('stripe_test_card_mismatch',409);
 if(o.kind==='charge'||refund||o.kind==='checkout'){
  if(v[session?'amount_total':'amount']!==o.amount||v.currency!=='jpy')throw new GapError('stripe_test_amount_mismatch',409);
 }
 let status='processing',url:string|null=null;
 if(customer)status='succeeded';
 else if(session){
  if(v.mode!==(o.kind==='setup'?'setup':'payment'))throw new GapError('stripe_test_mode_mismatch',409);
  if(v.status==='expired')status='expired';
  else if(o.kind==='checkout'&&v.status==='complete'&&v.payment_status==='paid'){
   if(!id(v.payment_intent,'pi'))throw new GapError('stripe_test_payment_missing',409);status='succeeded';
  }
  else if(v.status!=='open'&&v.status!=='complete')throw new GapError('stripe_test_status_mismatch',409);
  if(v.status==='open'){
   if(typeof v.url!=='string')throw new GapError('stripe_test_checkout_url_missing',409);
   const u=new URL(v.url);if(u.protocol!=='https:'||u.hostname!=='checkout.stripe.com'||u.username||u.password)throw new GapError('stripe_test_checkout_url_invalid',409);url=v.url;
  }
 }else{
  const allowed=refund?['succeeded','failed','canceled','pending','requires_action']:['succeeded','processing','requires_action','requires_payment_method','canceled'];
  if(typeof v.status!=='string'||!allowed.includes(v.status))throw new GapError('stripe_test_status_mismatch',409);
  status=v.status==='requires_payment_method'||v.status==='canceled'?'failed':v.status==='pending'?'processing':v.status;
  if(o.kind==='charge'&&status==='succeeded'&&v.amount_received!==o.amount)throw new GapError('stripe_test_unpaid',409);
 }
 return {id:oid,status,customer:customer?oid:refund?null:s.customer!,paymentMethod:o.kind==='charge'?s.paymentMethod!:null,
  paymentIntent:o.kind==='charge'?oid:o.kind==='checkout'?id(v.payment_intent,'pi'):refund?s.paymentIntent!:null,url,...(o.kind==='setup'&&id(v.setup_intent,'seti')?{setupIntent:id(v.setup_intent,'seti')!}:{})};
}
/** Unknown writes are recovered with reads only. An empty/eventually consistent list never authorizes a new POST. */
export async function retrieveProviderOperation(env:StripeTestEnv,o:Operation,s:RequestSnapshot):Promise<ProviderResult|null>{
 if(o.provider_object_id){
  const v=await stripeRequest(env,o.connected_account,'GET',pathFor(o)+'/'+o.provider_object_id,new URLSearchParams());
  const result=verifyResult(o,s,v);
  if(o.kind==='setup'&&result.setupIntent){
   const intent=await stripeRequest(env,o.connected_account,'GET','/setup_intents/'+result.setupIntent,new URLSearchParams());
   if(intent.livemode!==false||intent.object!=='setup_intent'||intent.id!==result.setupIntent||intent.customer!==s.customer
    ||(intent.metadata as {operation_id?:unknown})?.operation_id!==o.id)throw new GapError('stripe_test_setup_mismatch',409);
   if(intent.status==='succeeded'){
    const method=id(intent.payment_method,'pm');if(!method)throw new GapError('stripe_test_setup_card_missing',409);
    result.paymentMethod=method;result.status='succeeded';
   }else if(intent.status==='canceled')result.status='canceled';
   else if(intent.status==='requires_action')result.status='requires_action';
  }
  return result;
 }
 let path=pathFor(o),params:URLSearchParams;
 if(o.kind==='customer'){path='/customers/search';params=new URLSearchParams({query:`metadata['operation_id']:'${o.id}'`,limit:'100'});}
 else params=new URLSearchParams(o.kind==='refund'?{payment_intent:s.paymentIntent!,limit:'100'}:{customer:s.customer!,limit:'100'});
 if(o.kind!=='customer'){
  params.set('created[gte]',String(Math.floor(Date.parse(o.created_at)/1000)-300));
  params.set('created[lte]',String(Math.floor(Date.parse(o.created_at)/1000)+86_700));
 }
 const found:Record<string,unknown>[]=[],cursors=new Set<string>();
 for(let page=0;page<20;page++){
  const list=await stripeRequest(env,o.connected_account,'GET',path,params);
  if(!Array.isArray(list.data))throw new GapError('stripe_test_invalid_response',503);
  const items=list.data as Record<string,unknown>[];
  for(const item of items)if(item&&typeof item==='object'&&(item.metadata as {operation_id?:unknown})?.operation_id===o.id)found.push(item);
  if(found.length>1)return null;
  if(list.has_more!==true)return found.length===1?verifyResult(o,s,found[0]):null;
  const cursor=o.kind==='customer'?list.next_page:items.at(-1)?.id;
  if(typeof cursor!=='string'||!cursor||cursor.length>512||cursors.has(cursor))return null;
  cursors.add(cursor);params.set(o.kind==='customer'?'page':'starting_after',cursor);
 }
 // Exhausting a bounded read budget is still unknown, never permission for another write.
 return null;
}
