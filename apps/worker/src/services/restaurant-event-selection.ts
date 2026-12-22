/** Only fresh, provably empty consumers may bypass workflow. Existing runs always replay. */
export function unusedRestaurantEventReceipts(db:D1Database,storeId:string) {
  return db.prepare(`UPDATE rt_reservation_event_receipts SET status='succeeded',lease_until=NULL,result_ref=event_id
    WHERE status='pending' AND attempt_count=0 AND lease_owner IS NULL AND event_id IN (
      SELECT e.id FROM rt_reservation_events e WHERE e.store_id=?
      AND NOT EXISTS(SELECT 1 FROM workflow_steps w WHERE w.scope_id=e.store_id
        AND w.process_kind='restaurant_event' AND w.subject_id=e.id||':'||rt_reservation_event_receipts.consumer_key)
      AND CASE rt_reservation_event_receipts.consumer_key
        WHEN 'event_bus' THEN e.line_account_id IS NULL OR e.friend_id IS NULL
        WHEN 'mileage' THEN e.line_account_id IS NULL OR e.friend_id IS NULL
        WHEN 'followup' THEN
          NOT EXISTS(SELECT 1 FROM scenario_source_jobs j WHERE j.source_kind='restaurant_reservation'
            AND j.source_id=e.reservation_id AND j.status IN ('pending','running','failed'))
          AND (e.line_account_id IS NULL OR e.friend_id IS NULL OR NOT EXISTS(
            SELECT 1 FROM rt_store_followup_templates t WHERE t.store_id=e.store_id AND t.sending_status='active'))
        WHEN 'followup_targets' THEN
          NOT EXISTS(SELECT 1 FROM friend_reminders f WHERE f.source_kind='restaurant_reservation' AND f.source_id=e.reservation_id)
          AND (e.reservation_id IS NULL OR e.event_type NOT LIKE 'restaurant.reservation.%'
            OR e.line_account_id IS NULL OR e.friend_id IS NULL OR NOT EXISTS(
              SELECT 1 FROM rt_store_followup_targets t WHERE t.store_id=e.store_id AND t.engine='reminder'
                AND t.enabled=1 AND t.sending_status='active'))
        WHEN 'visit_stamp_queue' THEN NOT EXISTS(
          SELECT 1 FROM visit_stamp_visit_queue q WHERE q.kind='restaurant' AND q.visit_id=e.reservation_id)
        ELSE 0 END
    )`).bind(storeId);
}
