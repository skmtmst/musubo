import { GapError } from '../../../services/gap-common.js';
import { accountAdminFence } from './admin.js';
import { restaurantPaymentConsumer } from './consumers.js';
import { scopeFence } from './targets.js';
import type {Operation,RequestSnapshot} from './types.js';
/** 未送信の証拠を同じ取引で検査し、古い実行器のCASも取り消す。unknownは絶対に解放しない。 */
export async function retireUnsentRestaurantRefund(db:D1Database,o:Operation,s:RequestSnapshot,input:Record<string,unknown>,actor:string){
 const safe=`NOT EXISTS(SELECT 1 FROM workflow_steps WHERE scope_id=? AND process_kind='booking_stripe_test' AND subject_id=? AND step_key='execute'
 AND (attempt_count<>0 OR first_attempt_at IS NOT NULL OR status NOT IN('pending','exhausted','canceled'))) `;
 try{await db.batch([
  scopeFence(db,o),accountAdminFence(db,o.line_account_id,actor),...restaurantPaymentConsumer().retire(db,o,s,input,actor),
  db.prepare(`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM booking_stripe_test_operations WHERE id=? AND kind='refund' AND active_slot=1 AND status='pending' AND provider_object_id IS NULL AND provider_payment_id IS NULL) AND ${safe} THEN 'true' ELSE 'stripe_test_unsent_conflict' END)`).bind(o.id,'line:'+o.line_account_id,o.id),
  db.prepare(`UPDATE workflow_steps SET status='canceled',error_code='unstarted_operation_replaced' WHERE scope_id=? AND process_kind='booking_stripe_test' AND subject_id=? AND step_key='execute' AND attempt_count=0 AND first_attempt_at IS NULL`).bind('line:'+o.line_account_id,o.id),
  db.prepare("UPDATE booking_stripe_test_operations SET status='canceled',active_slot=0,retired_at=? WHERE id=? AND status='pending' AND active_slot=1").bind(new Date().toISOString(),o.id),
 ]);}catch{throw new GapError('stripe_test_reconcile_required',409);}
}
