/** 未完了の入金・返金と未消化の予約は、照合や返金が終わるまで本人との接続を残す。 */
export const restaurantPaymentDeletionBlocked=`SELECT 1 FROM restaurant_reservation_payments p LEFT JOIN rt_reservations r ON r.id=p.reservation_id
 WHERE p.line_account_id IS ? AND p.friend_id=? AND p.customer_redacted_at IS NULL AND (
 (p.status NOT IN('refunded','retained','expired','cancelled') AND NOT(COALESCE(p.status='paid' AND p.onsite_paid=p.balance_due AND (r.status='visited' OR r.departed_at IS NOT NULL),0)))
 OR EXISTS(SELECT 1 FROM booking_stripe_test_operations o WHERE o.target_id=p.id AND o.line_account_id=p.line_account_id AND o.status IN('pending','processing','unknown','requires_action')))`;
export const restaurantPaymentDeletionFence=(db:D1Database,account:string|null,friend:string)=>db.prepare(`SELECT json(CASE WHEN EXISTS(${restaurantPaymentDeletionBlocked}) THEN 'restaurant_payment_deletion_pending' ELSE 'true' END)`).bind(account,friend);
/** 会計の識別子・金額・状態は保持し、本人参照と自由記述を不可逆に匿名化する。 */
export function restaurantPaymentRedactionStatements(db:D1Database,account:string|null,friend:string):D1PreparedStatement[]{
 const payments='SELECT id FROM restaurant_reservation_payments WHERE line_account_id IS ? AND friend_id=? AND customer_redacted_at IS NULL';
 return [restaurantPaymentDeletionFence(db,account,friend),
  db.prepare(`UPDATE booking_stripe_test_operations SET friend_id='deleted:'||id,request_json='{"redacted":true}' WHERE target_id IN (${payments}) AND line_account_id IS ? AND friend_id=?`).bind(account,friend,account,friend),
  db.prepare(`UPDATE restaurant_reservation_payments SET customer_redacted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),friend_id='deleted:'||id,
   policy_snapshot_json='{"redacted":true}',course_snapshot_json='{"redacted":true}',reservation_snapshot_json='{"redacted":true}',request_json='{"redacted":true}',request_key='deleted:'||id,
   cancel_request_json=CASE WHEN cancel_request_json IS NULL THEN NULL ELSE '{"redacted":true}' END,onsite_request_json=CASE WHEN onsite_request_json IS NULL THEN NULL ELSE '{"redacted":true}' END,
   cancel_request_key=CASE WHEN cancel_request_key IS NULL THEN NULL ELSE 'deleted:'||id END,onsite_request_key=CASE WHEN onsite_request_key IS NULL THEN NULL ELSE 'deleted:'||id END,
   version=version+1 WHERE id IN (${payments})`).bind(account,friend),
 ];
}
