import type { Operation,RequestSnapshot,ProviderResult } from '../booking/stripe-test/index.js';
import { assertChanged } from './storage.js';
import { waitlistLineCapacityAvailable } from '../../services/restaurant-inventory-schedule.js';
import { restaurantSeatCapacity } from '../../services/restaurant-seat-capacity.js';
import { readPayment } from './storage.js';
export async function paymentResultStatements(db:D1Database,o:Operation,s:RequestSnapshot,v:ProviderResult):Promise<D1PreparedStatement[]>{
 const now=new Date().toISOString();
 if(o.kind==='refund'){
  if(v.status!=='succeeded')return [];
  return [db.prepare(`UPDATE restaurant_reservation_payments SET refunded_amount=deposit_amount,status='refunded',provider_refund_id=?,version=version+1,updated_at=?
   WHERE id=? AND line_account_id=? AND status='refund_required' AND refunded_amount=0 AND payment_intent_id=? AND deposit_amount=? AND connected_account=? AND connection_identity=?`)
   .bind(v.id,now,o.target_id,o.line_account_id,s.paymentIntent!,o.amount,o.connected_account,o.connection_identity),assertChanged(db)];
 }
 const p=await readPayment(db,o.line_account_id,o.target_id);
 const q=[db.prepare(`UPDATE restaurant_reservation_payments SET checkout_id=?,updated_at=? WHERE id=? AND line_account_id=? AND deposit_amount=?`).bind(v.id,now,o.target_id,o.line_account_id,o.amount),assertChanged(db)];
 if(v.status==='expired'){
  q.push(db.prepare(`UPDATE restaurant_reservation_payments SET status='expired',cancel_kind='hold_expired',version=version+1 WHERE id=? AND status='pending'`).bind(o.target_id),
   db.prepare(`UPDATE rt_reservations SET status='cancelled',confirmation_revision=confirmation_revision+1,customer_version=customer_version+1,updated_at=? WHERE id=(SELECT reservation_id FROM restaurant_reservation_payments WHERE id=? AND status='expired') AND status='pending'`).bind(now,o.target_id));
 }
 if(v.status!=='succeeded')return q;
 const snap=JSON.parse(p.reservation_snapshot_json) as {tableId:string|null;startsAt:string;endsAt:string;guestCount:number};
 const capacity=await restaurantSeatCapacity(db,p.store_id,snap.startsAt,snap.endsAt,p.reservation_id??'');
 const assigned=capacity.select({...snap});
 const lineAvailable=await waitlistLineCapacityAvailable(db,p.store_id,snap,capacity.state);
 q.push(capacity.guard);
 q.push(db.prepare(`UPDATE restaurant_reservation_payments SET status='paid',payment_intent_id=?,version=version+1,updated_at=? WHERE id=? AND status IN('pending','expired','cancelled') AND refunded_amount=0 AND payment_intent_id IS NULL`).bind(v.paymentIntent!,now,o.target_id),assertChanged(db));
 q.push(db.prepare(`UPDATE rt_reservations AS r SET status='confirmed',hold_expires_at=NULL,confirmation_revision=confirmation_revision+1,customer_version=customer_version+1,updated_at=?
 WHERE r.id=(SELECT reservation_id FROM restaurant_reservation_payments WHERE id=?) AND r.customer_anonymized=0 AND r.departed_at IS NULL
 AND (r.status='pending' OR (r.status='cancelled' AND EXISTS(SELECT 1 FROM restaurant_reservation_payments p WHERE p.id=? AND p.cancel_kind='hold_expired')))
 AND julianday(r.starts_at)>julianday('now') AND r.table_id IS json_extract((SELECT reservation_snapshot_json FROM restaurant_reservation_payments WHERE id=?),'$.tableId')

 AND r.starts_at=? AND r.ends_at=? AND r.guest_count=? AND r.course_id=json_extract((SELECT course_snapshot_json FROM restaurant_reservation_payments WHERE id=?),'$.id')
 AND EXISTS(SELECT 1 FROM friends f WHERE f.id=? AND f.line_account_id=? AND f.line_user_id=r.line_uid)
 AND EXISTS(SELECT 1 FROM rt_stores t WHERE t.id=r.store_id AND t.status='active' AND t.line_account_id=?)
 AND (SELECT json_group_array(table_id) FROM (SELECT table_id FROM rt_reservation_table_links WHERE reservation_id=r.id ORDER BY table_id))=json_extract((SELECT reservation_snapshot_json FROM restaurant_reservation_payments WHERE id=?),'$.tableIds')
 AND ?=1`).bind(now,o.target_id,o.target_id,o.target_id,snap.startsAt,snap.endsAt,snap.guestCount,p.id,p.friend_id,p.line_account_id,p.line_account_id,p.id,Number(!!assigned&&lineAvailable)));
 q.push(db.prepare(`UPDATE restaurant_reservation_payments SET status='refund_required',cancel_kind='seat_unavailable',version=version+1 WHERE id=? AND NOT EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=reservation_id AND r.status='confirmed')`).bind(o.target_id));
 q.push(db.prepare(`UPDATE rt_reservations SET status='cancelled',hold_expires_at=NULL,confirmation_revision=confirmation_revision+1,customer_version=customer_version+1,updated_at=?
 WHERE id=(SELECT reservation_id FROM restaurant_reservation_payments WHERE id=? AND status='refund_required' AND cancel_kind='seat_unavailable') AND status='pending'`).bind(now,o.target_id));
 return q;
}
