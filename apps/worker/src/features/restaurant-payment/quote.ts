import { GapError } from '../../services/gap-common.js';
import { paymentAmounts, paymentPolicy } from './policy.js';
export interface ReservationQuote {
 id:string;store_id:string;tenant_id:string;friend_id:string;line_uid:string;guest_count:number;starts_at:string;ends_at:string;table_id:string|null;
 course_id:string;status:string;hold_expires_at:string;confirmation_revision:number;price:number;course_name:string;course_revision:number;tax_mode:string;timezone:string;table_ids_json:string;
}
export async function quotePayment(db:D1Database,account:string,id:string){
 const r=await db.prepare(`SELECT r.*,(SELECT json_group_array(table_id) FROM (SELECT table_id FROM rt_reservation_table_links WHERE reservation_id=r.id ORDER BY table_id)) table_ids_json,a.tenant_id,f.id friend_id,m.price,m.name course_name,m.confirmation_revision course_revision,m.tax_mode,s.timezone
 FROM rt_reservations r JOIN rt_stores s ON s.id=r.store_id AND s.line_account_id=? AND s.status='active'
 JOIN line_accounts a ON a.id=s.line_account_id AND a.is_active=1 JOIN tenants t ON t.id=a.tenant_id AND t.status='active'
 JOIN friends f ON f.line_account_id=a.id AND f.line_user_id=r.line_uid
 JOIN rt_menu_items m ON m.id=r.course_id AND m.store_id=r.store_id AND m.kind='course' AND m.status='active'
 WHERE r.id=? AND r.customer_anonymized=0`).bind(account,id).first<ReservationQuote>();
 if(!r)throw new GapError('not_found',404);
 if(r.status!=='pending'||!r.hold_expires_at||Date.parse(r.hold_expires_at)<=Date.now())throw new GapError('reservation_hold_required',409);
 if(r.tax_mode!=='tax_included')throw new GapError('tax_inclusive_amount_confirmation_required',409);
 const configured=await db.prepare(`SELECT policy_json,version,course_id FROM restaurant_payment_policies WHERE store_id=? AND course_id IN('',?) ORDER BY (course_id<>'') DESC LIMIT 1`).bind(r.store_id,r.course_id).first<{policy_json:string;version:number;course_id:string}>();
 if(!configured)throw new GapError('payment_policy_required',409);
 const policy=paymentPolicy(JSON.parse(configured.policy_json)),amounts=paymentAmounts(policy,r.price*r.guest_count,r.starts_at,r.guest_count,r.timezone);
 return {r,policy,policyVersion:configured.version,policyCourse:configured.course_id,amounts};
}
