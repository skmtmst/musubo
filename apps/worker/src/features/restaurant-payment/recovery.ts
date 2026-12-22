import type { Env } from '../../worker-env.js';
import { runOperation } from '../booking/stripe-test/index.js';
import { requireRestaurantPaymentTest } from './actions.js';
import { expireRestaurantHolds } from '../../services/restaurant-booking.js';
/** The original authorized operator is fenced again by C4. No system privilege or new key on unknown writes. */
export async function recoverRestaurantPayments(db:D1Database,env:Env['Bindings']){
 requireRestaurantPaymentTest(env);
 const stores=await db.prepare(`SELECT DISTINCT store_id FROM restaurant_reservation_payments WHERE status IN('unpaid','pending') AND julianday(hold_until)<=julianday('now') LIMIT 50`).all<{store_id:string}>();
 for(const store of stores.results)await expireRestaurantHolds(db,new Date().toISOString(),store.store_id);
 const rows=await db.prepare(`SELECT p.id,p.line_account_id,p.version,p.cancel_kind,o.request_json FROM restaurant_reservation_payments p
 JOIN booking_stripe_test_operations o ON o.target_id=p.id AND o.line_account_id=p.line_account_id AND o.kind='checkout' AND o.status='succeeded'
 WHERE p.status='refund_required' AND p.cancel_kind IN('seat_unavailable','hold_expired','customer','store') AND p.customer_redacted_at IS NULL ORDER BY p.updated_at,p.id LIMIT 50`).all<{id:string;line_account_id:string;version:number;cancel_kind:string;request_json:string}>();
 const results=[];
 for(const row of rows.results){
  const source=JSON.parse(row.request_json) as {actorId:string;actorLabel:string};
  try{
   const o=await runOperation(db,env,row.line_account_id,'refund',row.id,'restaurant-auto-refund:'+row.id,{targetType:'restaurant_payment',expectedVersion:row.version,reason:row.cancel_kind==='store'?'店の都合による取消のため予約金を全額返金':row.cancel_kind==='customer'?'期限内の取消のため予約金を全額返金':'席を確保できなかったため予約金を全額返金',confirmed:true,confirmedIrreversible:true},{id:source.actorId,name:source.actorLabel});
   results.push({id:row.id,status:o.status});
  }catch{results.push({id:row.id,status:'held'});}
 }
 return results;
}
