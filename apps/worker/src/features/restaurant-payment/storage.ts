import { GapError } from '../../services/gap-common.js';
export interface Payment {
 id:string;line_account_id:string;tenant_id:string;store_id:string;reservation_id:string|null;reservation_id_history:string;friend_id:string;
 connected_account:string;connection_identity:string;amount_total:number;deposit_amount:number;balance_due:number;refunded_amount:number;onsite_paid:number;
 policy_snapshot_json:string;course_snapshot_json:string;reservation_snapshot_json:string;policy_version:number;reservation_revision:number;hold_until:string;
 status:string;cancel_kind:string|null;checkout_id:string|null;payment_intent_id:string|null;version:number;request_key:string;request_json:string;customer_redacted_at:string|null;
}
export async function readPayment(db:D1Database,account:string,id:string):Promise<Payment>{
 const row=await db.prepare(`SELECT p.* FROM restaurant_reservation_payments p JOIN rt_stores s ON s.id=p.store_id AND s.line_account_id=p.line_account_id
 JOIN line_accounts a ON a.id=p.line_account_id AND a.tenant_id=p.tenant_id AND a.is_active=1
 JOIN tenants t ON t.id=a.tenant_id AND t.status='active'
 WHERE p.id=? AND p.line_account_id=? AND p.customer_redacted_at IS NULL`).bind(id,account).first<Payment>();
 if(!row)throw new GapError('not_found',404);return row;
}
export const assertChanged=(db:D1Database)=>db.prepare("SELECT json(CASE WHEN changes()=1 THEN 'true' ELSE 'restaurant_payment_conflict' END)");
export const staffFence=(db:D1Database,account:string,actor:string)=>db.prepare(`SELECT json(CASE WHEN EXISTS(
 SELECT 1 FROM staff_members m JOIN line_accounts a ON a.tenant_id=m.tenant_id JOIN tenants t ON t.id=a.tenant_id
 WHERE a.id=? AND a.is_active=1 AND t.status='active' AND m.id=? AND m.is_active=1 AND m.role IN('owner','admin') AND m.access_level='full' AND (m.account_scope='all' OR EXISTS(SELECT 1 FROM staff_account_scopes x WHERE x.staff_id=m.id AND x.line_account_id=a.id))) THEN 'true' ELSE 'restaurant_payment_forbidden' END)`).bind(account,actor);
export function paymentDto(p:Payment){return {id:p.id,reservationId:p.reservation_id_history,storeId:p.store_id,status:p.status,version:p.version,
 amountTotal:p.amount_total,depositAmount:p.deposit_amount,balanceDue:p.balance_due,refundedAmount:p.refunded_amount,onsitePaid:p.onsite_paid,
 currency:'JPY',holdUntil:p.hold_until,cancelKind:p.cancel_kind,testMode:true,simulation:false,notification:{dryRun:true,sent:false}};}
