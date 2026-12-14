import { accountFeatureOffExclusionSql, activeTenantLineAccountSql } from '@line-crm/db';

/** 席の正本・本人・通知の記録を、回収の書き込み直前にも同じ条件で照合する。 */
export function acceptedStateSql(): string {
  return `WITH context AS (
  SELECT w.*, s.version AS slot_version, s.starts_at AS current_start,
    COALESCE(la.tenant_id, 'default') AS tenant_id,
    'event-waitlist:' || w.id AS booking_id,
    CASE WHEN w.event_snapshot_json IS NULL THEN s.starts_at
      WHEN json_valid(w.event_snapshot_json) THEN COALESCE(json_extract(w.event_snapshot_json, '$.slotStartsAt'), s.starts_at)
      ELSE NULL END AS snapshot_start,
    CASE WHEN s.event_id = w.event_id AND s.deleted_at IS NULL AND e.deleted_at IS NULL
      AND f.line_account_id = w.line_account_id
      AND ((e.target_type = 'single' AND e.line_account_id = w.line_account_id)
        OR (e.target_type = 'multi-account-dedup' AND EXISTS (SELECT 1 FROM json_each(e.account_ids) WHERE value = w.line_account_id)))
      THEN 1 ELSE 0 END AS valid_scope
  FROM event_waitlist w
  JOIN line_accounts la ON la.id = w.line_account_id
  LEFT JOIN event_slots s ON s.id = w.slot_id
  LEFT JOIN events e ON e.id = w.event_id
  LEFT JOIN friends f ON f.id = w.friend_id
  WHERE w.id = ? AND w.version = ? AND w.status = 'accepted' AND la.is_active = 1 AND la.archived_at IS NULL
    AND ${activeTenantLineAccountSql('w.line_account_id')}
    AND NOT ${accountFeatureOffExclusionSql('w.line_account_id', 'events')}
    AND NOT EXISTS (SELECT 1 FROM operation_control_sets c
      WHERE c.scope_key IN ('*', w.line_account_id)
        AND CASE WHEN json_valid(c.states_json) THEN
          CASE WHEN json_type(c.states_json) = 'null' THEN c.active_incident_id IS NOT NULL
            ELSE json_extract(c.states_json, '$.reminder_dispatch') = 'stopped' END
          ELSE c.active_incident_id IS NOT NULL END)
), assessed AS (
 SELECT context.*, CASE
  WHEN valid_scope = 0 OR (offer_token_hash IS NULL OR offer_token_hash = '') OR julianday(updated_at) IS NULL THEN 'invalid_context'
  WHEN EXISTS (SELECT 1 FROM event_bookings b WHERE b.id = booking_id) THEN
    CASE WHEN EXISTS (SELECT 1 FROM event_bookings b WHERE b.id = booking_id AND b.status = 'confirmed'
      AND b.line_account_id = context.line_account_id AND b.event_id = context.event_id
      AND b.slot_id = context.slot_id AND b.friend_id = context.friend_id AND b.identity_key IS context.identity_key
      AND b.party_size = context.party_size AND b.participation_mode = context.participation_mode
      AND b.answer_snapshot_json IS context.answer_snapshot_json AND b.event_version_id IS context.event_version_id
      AND b.event_snapshot_json IS context.event_snapshot_json)
      AND NOT EXISTS (SELECT 1 FROM event_bookings b WHERE b.id != booking_id
        AND b.event_id = context.event_id AND b.slot_id = context.slot_id
        AND (b.identity_key = context.identity_key OR b.friend_id = context.friend_id))
      THEN 'converted' ELSE 'booking_conflict' END
  WHEN EXISTS (SELECT 1 FROM event_bookings b WHERE b.event_id = context.event_id
    AND b.slot_id = context.slot_id AND (b.identity_key = context.identity_key OR b.friend_id = context.friend_id)) THEN 'booking_conflict'
  WHEN EXISTS (SELECT 1 FROM workflow_steps t WHERE t.subject_id IN (booking_id, 'event-waitlist-accept:' || booking_id))
    OR EXISTS (SELECT 1 FROM notification_instances n WHERE n.source_event_id IN (context.id, booking_id)
      AND n.source_event_type != 'event_waitlist_offer')
    OR EXISTS (SELECT 1 FROM event_booking_reminders r WHERE r.booking_id = context.booking_id)
    OR EXISTS (SELECT 1 FROM event_booking_entitlement_uses u WHERE u.event_booking_id_history = context.booking_id)
    OR EXISTS (SELECT 1 FROM friend_scores a WHERE a.source_event_id = context.booking_id)
    OR EXISTS (SELECT 1 FROM mileage_ledger m WHERE m.source_event_id = context.booking_id)
    THEN 'related_records'
  WHEN julianday(offer_expires_at) IS NULL OR julianday(snapshot_start) IS NULL OR julianday(current_start) IS NULL
    OR typeof(snapshot_start) != 'text'
    OR (event_snapshot_json IS NOT NULL AND NOT json_valid(event_snapshot_json)) THEN 'invalid_deadline'
  WHEN min(julianday(offer_expires_at), julianday(snapshot_start), julianday(current_start)) <= julianday(?) THEN 'expired'
  ELSE 'not_due' END AS decision
 FROM context
) SELECT id, version, slot_id, slot_version, tenant_id, line_account_id, decision FROM assessed`;
}

export interface AcceptedState {
  id: string;
  version: number;
  slot_id: string;
  slot_version: number;
  tenant_id: string;
  line_account_id: string;
  decision: 'converted' | 'expired' | 'booking_conflict' | 'related_records' | 'invalid_context' | 'invalid_deadline' | 'not_due';
}
