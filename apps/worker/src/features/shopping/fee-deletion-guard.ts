/** 注文は本人の記録と一緒に消える。店への利用料の請求が終わるまで残す。請求を続ける期限の7日を過ぎた物では止めない。 */
export const SHOPPING_FEE_PENDING_SQL = `SELECT 1 FROM shopping_events e
  JOIN shopping_orders o ON o.connection_id=e.connection_id AND o.order_id=e.order_id
  JOIN shopping_customers u ON u.ref=o.customer_ref
  WHERE u.friend_id=? AND e.kind='fee' AND e.status='queued' AND julianday(e.created_at)>julianday('now','-7 days')`;
