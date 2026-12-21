import { restaurantEffectivelyEnabledForAccount } from '../services/tenant-features.js';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { gapAccount,gapWrite,gapBody,gapKey,gapVersion,GapError } from '../services/gap-common.js';
import { beginPayment,cancelPayment,refundPayment,recordOnsitePayment,requireRestaurantPaymentTest } from '../features/restaurant-payment/actions.js';
import { paymentPolicy } from '../features/restaurant-payment/policy.js';
import { quotePayment } from '../features/restaurant-payment/quote.js';
import { readPayment,paymentDto,staffFence,assertChanged } from '../features/restaurant-payment/storage.js';
import { requireAccountAdmin,readOperation,retrieveOperation,operationDto } from '../features/booking/stripe-test/index.js';
import { yenPercent } from '@line-crm/shared';
import { workflowJson } from '@line-crm/db';
export const restaurantPayments=new Hono<Env>();
const base='/api/restaurant-test/payments';
restaurantPayments.onError((e,c)=>c.json({success:false,error:e instanceof GapError?e.code:'restaurant_payment_conflict'},e instanceof GapError?e.status:409));
restaurantPayments.use(base+'/*',async(c,next)=>{requireRestaurantPaymentTest(c.env);if(!await restaurantEffectivelyEnabledForAccount(c,await gapAccount(c)))throw new GapError('not_found',404);if(c.req.method!=='GET'){gapWrite(c,{admin:true});if(!['owner','admin'].includes(c.get('staff').role))throw new GapError('forbidden',403);}await next();});
restaurantPayments.put(base+'/stores/:storeId/policy',async c=>{
 const account=await gapAccount(c),actor=c.get('staff');await requireAccountAdmin(c.env.DB,account,actor.id);const b=await gapBody(c),version=gapVersion(b.expectedVersion),p=paymentPolicy(b.policy);
 if(Object.keys(b).some(k=>!['expectedVersion','policy','courseId'].includes(k))||b.courseId!==undefined&&typeof b.courseId!=='string')throw new GapError('invalid_body');
 const store=c.req.param('storeId')!,course=String(b.courseId??'');
 const priceSql="SELECT json_group_array(json_object('id',id,'price',price,'revision',confirmation_revision)) FROM (SELECT id,price,confirmation_revision FROM rt_menu_items WHERE store_id=? AND kind='course' AND status='active' AND (?='' OR id=?) ORDER BY id)";
 const prices=await c.env.DB.prepare(`SELECT (${priceSql}) snapshot`).bind(store,course,course).first<{snapshot:string}>();
 const priceFence=c.env.DB.prepare(`SELECT json(CASE WHEN (${priceSql}) IS ? THEN 'true' ELSE 'restaurant_price_changed' END)`).bind(store,course,course,prices?.snapshot??null);
 if(!await c.env.DB.prepare(`SELECT 1 FROM rt_stores WHERE id=? AND line_account_id=? AND status='active'`).bind(store,account).first())throw new GapError('not_found',404);
 if(course&&!await c.env.DB.prepare("SELECT 1 FROM rt_menu_items WHERE id=? AND store_id=? AND kind='course'").bind(course,store).first())throw new GapError('not_found',404);
 if(p.kind==='amount'){
  const rows=await c.env.DB.prepare("SELECT price FROM rt_menu_items WHERE store_id=? AND kind='course' AND status='active' AND (?='' OR id=?)").bind(store,course,course).all<{price:number}>();
  if(!rows.results.length)throw new GapError('course_price_required',409);
  for(const row of rows.results){const total=row.price*(p.conditions.minPeople??1),deposit=Math.min(total,p.value);
   if(deposit<50||p.cancellation.tiers.some(t=>t.percent>0&&yenPercent(total,t.percent)<deposit)||yenPercent(total,p.cancellation.noShowPercent)<deposit)throw new GapError('partial_refund_not_approved',409);}
 }
 await c.env.DB.batch([staffFence(c.env.DB,account,actor.id),priceFence,c.env.DB.prepare(`INSERT INTO restaurant_payment_policies(store_id,course_id,policy_json,version,updated_by,updated_at)
 SELECT ?,?,?,1,?,? WHERE ?=0 OR EXISTS(SELECT 1 FROM restaurant_payment_policies WHERE store_id=? AND course_id=? AND version=?) ON CONFLICT(store_id,course_id) DO UPDATE SET policy_json=excluded.policy_json,version=restaurant_payment_policies.version+1,updated_by=excluded.updated_by,updated_at=excluded.updated_at WHERE restaurant_payment_policies.version=?`)
 .bind(store,course,workflowJson(p),actor.id,new Date().toISOString(),version,store,course,version,version),assertChanged(c.env.DB)]);
 return c.json({success:true,data:{version:version+1,policy:p,testMode:true}});
});
restaurantPayments.get(base+'/reservations/:id/quote',async c=>{const account=await gapAccount(c);const saved=await c.env.DB.prepare('SELECT id FROM restaurant_reservation_payments WHERE line_account_id=? AND reservation_id_history=?').bind(account,c.req.param('id')!).first<{id:string}>();if(saved)return c.json({success:true,data:paymentDto(await readPayment(c.env.DB,account,saved.id))});const q=await quotePayment(c.env.DB,account,c.req.param('id')!);return c.json({success:true,data:{...q.amounts,version:q.r.confirmation_revision,policyVersion:q.policyVersion}});});
restaurantPayments.post(base+'/reservations/:id/checkout',async c=>{const data=await beginPayment(c.env.DB,c.env,await gapAccount(c),c.req.param('id')!,gapKey(c),await gapBody(c),c.get('staff'));return c.json({success:true,data},data.created?201:200);});
restaurantPayments.get(base+'/:id',async c=>c.json({success:true,data:paymentDto(await readPayment(c.env.DB,await gapAccount(c),c.req.param('id')!))}));
restaurantPayments.post(base+'/:id/cancel',async c=>c.json({success:true,data:await cancelPayment(c.env.DB,await gapAccount(c),c.req.param('id')!,gapKey(c),await gapBody(c),c.get('staff'))}));
restaurantPayments.post(base+'/:id/refund',async c=>c.json({success:true,data:await refundPayment(c.env.DB,c.env,await gapAccount(c),c.req.param('id')!,gapKey(c),await gapBody(c),c.get('staff'))}));
restaurantPayments.post(base+'/:id/onsite',async c=>c.json({success:true,data:await recordOnsitePayment(c.env.DB,await gapAccount(c),c.req.param('id')!,gapKey(c),await gapBody(c),c.get('staff'))}));

restaurantPayments.post(base+'/:id/reconcile',async c=>{
 const account=await gapAccount(c),b=await gapBody(c);await requireAccountAdmin(c.env.DB,account,c.get('staff').id);
 if(typeof b.operationId!=='string'||Object.keys(b).some(k=>k!=='operationId'))throw new GapError('invalid_body');
 const op=await readOperation(c.env.DB,account,b.operationId);
 if(op.target_id!==c.req.param('id')!||JSON.parse(op.request_json).targetType!=='restaurant_payment')throw new GapError('not_found',404);
 const result=await retrieveOperation(c.env.DB,c.env,account,op.id);
 return c.json({success:true,data:{payment:paymentDto(await readPayment(c.env.DB,account,op.target_id)),operation:operationDto(result)}});
});
