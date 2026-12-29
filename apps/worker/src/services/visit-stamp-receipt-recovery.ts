/** 単独の現行カードへの押印が台帳で完了している時だけ、失敗上限に達した出来事の印を回復する。
 * 複数カード・種類の引継・取消・名寄せを推測せず、確認できない出来事は残す。押印は実行しない。
 */
export async function recoverStampReceipts(db:D1Database,storeId?:string) {
 await db.prepare(`UPDATE rt_reservation_event_receipts SET status='succeeded',lease_until=NULL,result_ref=event_id
 WHERE (event_id,consumer_key) IN (
 SELECT e.id,'visit_stamp_queue' FROM rt_reservation_events e
 JOIN rt_reservation_event_receipts receipt ON receipt.event_id=e.id AND receipt.consumer_key='visit_stamp_queue'
 JOIN rt_reservations r ON r.id=e.reservation_id AND r.store_id=e.store_id AND r.customer_version=e.reservation_version
 JOIN rt_stores store ON store.id=r.store_id AND store.line_account_id=e.line_account_id
 JOIN friends friend ON friend.id=e.friend_id AND friend.line_account_id=e.line_account_id AND friend.line_platform_user_id=r.line_uid
 WHERE receipt.status='failed' AND receipt.attempt_count>=50
 AND (receipt.lease_until IS NULL OR julianday(receipt.lease_until)<=julianday('now'))
 AND (? IS NULL OR e.store_id=?) AND r.status IN('visited','seated')
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_visit_queue q WHERE q.kind='restaurant' AND q.visit_id=r.id)
 AND (SELECT COUNT(*) FROM visit_stamp_cards c JOIN visit_stamp_card_accounts ca ON ca.card_id=c.id WHERE ca.line_account_id=e.line_account_id AND c.is_current=1 AND c.active=1)=1
 AND EXISTS(
 SELECT 1 FROM visit_stamp_cards card
 JOIN visit_stamp_card_accounts ca ON ca.card_id=card.id AND ca.line_account_id=e.line_account_id
 CROSS JOIN visit_stamp_entries entry INDEXED BY visit_stamp_one_visit ON entry.card_id=card.id AND entry.friend_id=e.friend_id AND entry.visit_key='restaurant:'||r.id AND entry.kind='visit'
 JOIN visit_stamp_award_operations operation ON operation.source_entry_id=entry.id AND operation.status='completed'
 WHERE entry.visit_key='restaurant:'||r.id AND entry.kind='visit' AND entry.delta>0
 AND entry.friend_id=e.friend_id AND entry.line_account_id=e.line_account_id
 AND card.is_current=1 AND card.active=1 AND card.reward_rule='milestone'
 AND json_extract(card.settings_json,'$.completion')='repeat'
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_cards parent WHERE json_extract(parent.settings_json,'$.nextCardId')=COALESCE(card.series_id,card.id))
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries inverse WHERE inverse.original_id=entry.id)
 AND entry.delta=(SELECT SUM(a.delta) FROM visit_stamp_issue_allocations a WHERE a.operation_id=operation.id AND a.kind='award')
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations pending WHERE pending.program_id=operation.program_id AND pending.holder_key=operation.holder_key AND pending.status='pending')
 ) ORDER BY e.occurred_at,e.id LIMIT 100
 )`).bind(storeId??null,storeId??null).run();
}
