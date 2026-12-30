import { liveCustomerCondition } from '@line-crm/db/src/deleted-customer.js';
import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { gapBody,gapKey,gapWrite,GapError } from '../services/gap-common.js';
import { dbFor } from '../services/db-router.js';
import { organizationFor,storeBelongsTo } from './restaurant-test-definition.js';
import { requireStoreDeviceOperatorIfDevice } from '../services/store-device-operator.js';
import { operateStorePass } from '../features/booking/store-pass-operations/index.js';
async function scope(c:Context<Env>,store:unknown,friend:unknown){
 if(typeof store!=='string'||!store||typeof friend!=='string'||!friend||friend.length>128)throw new GapError('invalid_input');
 const org=await organizationFor(c);
 if(!org||(org.scopedStoreId&&org.scopedStoreId!==store)||!await storeBelongsTo(c,org.id,store))throw new GapError('forbidden',403);
 const db=dbFor(c.env,store);
 const row=await db.prepare(`SELECT s.line_account_id FROM rt_stores s JOIN friends f ON f.line_account_id=s.line_account_id WHERE s.id=? AND s.organization_id=? AND f.id=? AND ${liveCustomerCondition('f')}`).bind(store,org.id,friend).first<{line_account_id:string}>();
 if(!row)throw new GapError('not_found',404);
 c.header('Cache-Control','private, no-store');
 return {db,account:row.line_account_id,store,friend};
}
async function list(c:Context<Env>){
 const s=await scope(c,c.req.query('storeId'),c.req.query('friendId'));
 const rows=await s.db.prepare(`SELECT id,name,remaining,valid_from,expires_at,status,billing_status,version FROM booking_entitlements WHERE line_account_id=? AND issuing_store_id=? AND friend_id=? ORDER BY expires_at,id`).bind(s.account,s.store,s.friend).all<Record<string,unknown>>();
 const operations=await s.db.prepare(`SELECT o.id,o.entitlement_id,o.created_at,o.operator_staff_id,o.remaining_before,o.remaining_after FROM booking_store_pass_operations o WHERE o.line_account_id=? AND o.store_id=? AND o.friend_id=? AND o.action='consume' AND NOT EXISTS(SELECT 1 FROM booking_store_pass_operations reverse WHERE reverse.original_id=o.id) ORDER BY o.created_at,o.id`).bind(s.account,s.store,s.friend).all<Record<string,unknown>>();
 const now=Date.now();
 return c.json({success:true,data:rows.results.map(e=>({...e,uses:operations.results.filter(o=>o.entitlement_id===e.id),unusableReason:e.status!=='active'?'revoked':e.billing_status!=='ok'?'billing_stopped':now<Date.parse(String(e.valid_from))?'not_started':now>=Date.parse(String(e.expires_at))?'expired':Number(e.remaining)<=0?'used_up':null}))});
}
async function use(c:Context<Env>){
 gapWrite(c);const b=await gapBody(c),s=await scope(c,b.storeId,b.friendId),key=gapKey(c);
 const check=await requireStoreDeviceOperatorIfDevice(c,s.store);if(!check.ok)return check.response;
 const entitlement=c.req.param('id');if(!entitlement)throw new GapError('invalid_input');const original=c.req.param('operationId')??null;
 const result=await operateStorePass(s.db,{...s,entitlement,actor:c.get('staff').id,operator:check.operator?.id??c.get('staff').id,key,original});
 return c.json({success:true,data:result});
}

async function respond(c:Context<Env>,handler:(c:Context<Env>)=>Promise<Response>){
 try{return await handler(c);}catch(error){if(error instanceof GapError)return c.json({success:false,error:error.code},error.status);throw error;}
}
export const listStorePasses=(c:Context<Env>)=>respond(c,list);
export const useStorePass=(c:Context<Env>)=>respond(c,use);
