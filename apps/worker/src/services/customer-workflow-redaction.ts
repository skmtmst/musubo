import type { FriendIdentityColumn } from '@line-crm/db';

/** 個人情報を残さない送信取消の印。期限は、結果不明でも本文を残し続けないための上限。 */
export const CUSTOMER_WORKFLOW_WAIT_MS = 7 * 24 * 60 * 60 * 1000;

// 外部決済の照合に要る固定形式の識別子・金額だけを残し、顧客IDや本文は残さない。
const stripeInput = `CASE WHEN json_valid(input_json) THEN input_json ELSE '{}' END`;
// 統括の削除条件が Stripe の工程を特定できるよう、店舗・統括IDは残す。
export const redactedWorkflowInput = `CASE WHEN process_kind='booking_stripe_object' THEN json_object('redacted',json('true'),
    'accountId',json_extract(${stripeInput},'$.accountId'),'tenantId',json_extract(${stripeInput},'$.tenantId'))
  WHEN process_kind='booking_stripe_webhook' THEN json_object('redacted',json('true'),
    'retentionAccountId',json_extract(${stripeInput},'$.retentionAccountId'),'retentionTenantId',json_extract(${stripeInput},'$.retentionTenantId'))
  ELSE '{"redacted":true}' END`;
const stripeObjectId = `json_extract(${stripeInput},'$.event.object.id')`;
const safeStripeId = `CASE WHEN length(${stripeObjectId}) BETWEEN 3 AND 255
  AND ${stripeObjectId} NOT GLOB '*[^A-Za-z0-9_]*' AND (${stripeObjectId} GLOB 'in_*' OR ${stripeObjectId} GLOB 'pi_*'
    OR ${stripeObjectId} GLOB 're_*' OR ${stripeObjectId} GLOB 'cs_*' OR ${stripeObjectId} GLOB 'seti_*') THEN ${stripeObjectId} ELSE NULL END`;
const stripeNumber = (path:string) => `CASE WHEN json_type(${stripeInput},'${path}')='integer' AND json_extract(${stripeInput},'${path}')>=0 THEN json_extract(${stripeInput},'${path}') ELSE NULL END`;
export const stripeAccountingPatch = `CASE WHEN process_kind='booking_stripe_webhook' THEN json_object('accounting',json_object(
  'eventType',CASE WHEN length(json_extract(${stripeInput},'$.event.type'))<=120 AND json_extract(${stripeInput},'$.event.type') NOT GLOB '*[^a-z_.]*' THEN json_extract(${stripeInput},'$.event.type') ELSE NULL END,
  'objectId',${safeStripeId},'objectKind',CASE WHEN json_extract(${stripeInput},'$.event.object.kind') IN ('invoice','setup_intent','checkout.session','payment_intent','refund') THEN json_extract(${stripeInput},'$.event.object.kind') ELSE NULL END,
  'amount',${stripeNumber('$.event.object.amount')},'amountPaid',${stripeNumber('$.event.object.amountPaid')},
  'amountReceived',${stripeNumber('$.event.object.amountReceived')},'currency',CASE WHEN json_extract(${stripeInput},'$.event.object.currency') GLOB '[a-z][a-z][a-z]' THEN json_extract(${stripeInput},'$.event.object.currency') ELSE NULL END,
  'created',${stripeNumber('$.event.created')})) ELSE '{}' END`;

/**
 * 友だち ID とアカウントを確実に結べる工程だけを選ぶ。名前や電話番号は照合しない。
 * ?1: friend ID, ?2: LINE user ID, ?3: account ID
 */
export const customerWorkflowCondition = (column: FriendIdentityColumn) => `EXISTS (
  SELECT 1 FROM friends owner WHERE owner.id=?1 AND owner.line_account_id=?3
    AND owner.${column} IS ?2 AND ?3 IS NOT NULL
) AND (
  (workflow_steps.scope_id='friend:' || ?1 AND workflow_steps.process_kind='form_destinations')
  OR (workflow_steps.scope_id LIKE 'stripe-test:%' AND (
    (workflow_steps.process_kind='booking_stripe_object'
      AND json_extract(CASE WHEN json_valid(workflow_steps.input_json) THEN workflow_steps.input_json ELSE '{}' END,'$.friendId')=?1
      AND json_extract(CASE WHEN json_valid(workflow_steps.input_json) THEN workflow_steps.input_json ELSE '{}' END,'$.accountId')=?3)
    OR (workflow_steps.process_kind='booking_stripe_webhook'
      AND json_extract(CASE WHEN json_valid(workflow_steps.input_json) THEN workflow_steps.input_json ELSE '{}' END,'$.retentionAccountId')=?3
      AND EXISTS (SELECT 1 FROM workflow_steps binding WHERE binding.scope_id=workflow_steps.scope_id
        AND binding.process_kind='booking_stripe_object' AND binding.step_key='binding'
        AND binding.subject_id=json_extract(CASE WHEN json_valid(workflow_steps.input_json) THEN workflow_steps.input_json ELSE '{}' END,'$.event.object.id')
        AND json_extract(CASE WHEN json_valid(binding.input_json) THEN binding.input_json ELSE '{}' END,'$.friendId')=?1
        AND json_extract(CASE WHEN json_valid(binding.input_json) THEN binding.input_json ELSE '{}' END,'$.accountId')=?3))
  ))
  OR (workflow_steps.scope_id='line:' || ?3 AND (
    EXISTS (SELECT 1 FROM workflow_steps root
      WHERE root.scope_id=workflow_steps.scope_id AND root.process_kind=workflow_steps.process_kind
        AND root.subject_id=workflow_steps.subject_id AND root.step_key='__run'
        AND root.process_kind IN ('question_answer','tracked_click')
        AND json_extract(CASE WHEN json_valid(root.input_json) THEN root.input_json ELSE '{}' END,'$.friendId')=?1)
    OR (workflow_steps.process_kind='booking_stripe_test' AND workflow_steps.subject_id IN (SELECT o.id FROM booking_stripe_test_operations o JOIN restaurant_reservation_payments p ON p.id=o.target_id AND p.line_account_id=o.line_account_id WHERE p.line_account_id=?3 AND p.friend_id=?1))
    OR (workflow_steps.process_kind='research_tap'
      AND json_extract(CASE WHEN json_valid(workflow_steps.subject_id) THEN workflow_steps.subject_id ELSE '[]' END,'$[2]')=?1)
    OR (workflow_steps.process_kind='meet_callback' AND workflow_steps.subject_id IN (
      SELECT json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.meet_hearing.session_id')
      FROM friends WHERE id=?1 AND line_account_id=?3))
    OR (workflow_steps.process_kind IN ('booking_calendar_create','booking_calendar_delete','booking_payment_start')
      AND workflow_steps.subject_id IN (SELECT id FROM bookings WHERE friend_id=?1 AND line_account_id=?3))
    OR (workflow_steps.process_kind='booking_late_payment' AND workflow_steps.subject_id IN (
      SELECT p.id FROM booking_payments p JOIN bookings b ON b.id=p.booking_id
      WHERE b.friend_id=?1 AND b.line_account_id=?3 AND p.line_account_id=?3))
    OR (workflow_steps.process_kind='booking_notification' AND workflow_steps.subject_id IN (
      SELECT r.id FROM booking_operation_runs r JOIN bookings b ON b.id=r.booking_id
      WHERE b.friend_id=?1 AND b.line_account_id=?3 AND r.line_account_id=?3))
    OR (workflow_steps.process_kind='booking_reminder' AND workflow_steps.subject_id IN (
      SELECT r.id FROM booking_reminders r JOIN bookings b ON b.id=r.booking_id WHERE b.friend_id=?1 AND b.line_account_id=?3))
    OR (workflow_steps.process_kind='event_reminder' AND workflow_steps.subject_id IN (
      SELECT r.id FROM event_booking_reminders r JOIN event_bookings b ON b.id=r.booking_id WHERE b.friend_id=?1 AND b.line_account_id=?3))
    OR (workflow_steps.process_kind='webinar_followup' AND (workflow_steps.subject_id IN (SELECT id FROM webinar_followups WHERE friend_id=?1)
      OR workflow_steps.subject_id IN (SELECT id FROM webinar_journey_followups WHERE friend_id=?1)))
    OR (?2 IS NOT NULL AND ?2<>'' AND workflow_steps.process_kind='booking_line_delivery'
      AND json_extract(CASE WHEN json_valid(workflow_steps.input_json) THEN workflow_steps.input_json ELSE '{}' END,'$.snapshot.to')=?2)
    -- 複数宛先の親は残し、本人宛ての子工程は独立して止める。
    OR (?2 IS NOT NULL AND ?2<>'' AND workflow_steps.process_kind='line_event'
      AND json_extract(CASE WHEN json_valid(workflow_steps.input_json) THEN workflow_steps.input_json ELSE '{}' END,'$.to')=?2)
    OR (?2 IS NOT NULL AND ?2<>'' AND workflow_steps.process_kind='line_event'
      AND EXISTS (SELECT 1 FROM workflow_steps child WHERE child.scope_id=workflow_steps.scope_id
        AND child.process_kind=workflow_steps.process_kind AND child.subject_id=workflow_steps.subject_id
        AND json_extract(CASE WHEN json_valid(child.input_json) THEN child.input_json ELSE '{}' END,'$.to')=?2)
      AND NOT EXISTS (SELECT 1 FROM workflow_steps other WHERE other.scope_id=workflow_steps.scope_id
        AND other.process_kind=workflow_steps.process_kind AND other.subject_id=workflow_steps.subject_id
        AND json_extract(CASE WHEN json_valid(other.input_json) THEN other.input_json ELSE '{}' END,'$.to') IS NOT NULL
        AND json_extract(CASE WHEN json_valid(other.input_json) THEN other.input_json ELSE '{}' END,'$.to')<>?2))
  ))
)`;

/** 完了を確認できたものは消し、結果不明は受付から7日を上限に待つ。 */
export async function redactCustomerWorkflows(db:D1Database, now = Date.now()):Promise<number> {
  // 本人の受付時点を基準に消す。他人や同店の別工程の待機は期限を延ばさない。
  await db.prepare(`UPDATE operation_audit SET detail_json=CASE WHEN action='deleted' THEN json_remove(detail_json,'$.recipientDigest','$.recipientDigests','$.workflowPendingIds','$.token','$.leaseUntil')
      ELSE json_remove(detail_json,'$.recipientDigest','$.recipientDigests','$.workflowPendingIds') END
    WHERE target_kind='customer_deletion' AND id LIKE 'customer-delete:friend_data:%'
      AND json_valid(detail_json) AND (json_extract(detail_json,'$.recipientDigest') IS NOT NULL OR json_type(detail_json,'$.workflowPendingIds') IS NOT NULL)
      AND (COALESCE(json_extract(detail_json,'$.acceptedAt'),CAST(strftime('%s',created_at) AS INTEGER)*1000)<=?
        OR (action='deleted' AND json_type(detail_json,'$.workflowPendingIds')='array'
          AND NOT EXISTS(SELECT 1 FROM workflow_steps w WHERE w.rowid IN
            (SELECT value FROM json_each(operation_audit.detail_json,'$.workflowPendingIds')) AND w.status IN ('running','unknown'))))`)
    .bind(now-CUSTOMER_WORKFLOW_WAIT_MS).run();
  const result = await db.prepare(`UPDATE workflow_steps SET status='canceled', lease_owner=NULL, lease_expires_at=NULL,
      next_attempt_at=NULL, error_code=CASE WHEN status IN ('running','unknown') THEN 'customer_deleted_unknown' ELSE 'customer_deleted' END,
      input_json=${redactedWorkflowInput}, result_json=json_patch(json_object('redacted',json('true'),'previousStatus',status,
        'requestId',CASE WHEN json_valid(result_json) THEN CASE WHEN json_type(result_json,'$.requestId')='text'
          AND length(json_extract(result_json,'$.requestId')) BETWEEN 1 AND 128
          AND json_extract(result_json,'$.requestId') NOT GLOB '*[^A-Za-z0-9_-]*'
          THEN json_extract(result_json,'$.requestId') ELSE NULL END ELSE NULL END),${stripeAccountingPatch}), updated_at=?
    WHERE rowid IN (SELECT rowid FROM workflow_steps WHERE customer_redaction_requested_at IS NOT NULL
      AND COALESCE(error_code,'') NOT IN ('customer_deleted','customer_deleted_unknown')
      AND (status NOT IN ('running','unknown') OR customer_redaction_requested_at<=?) ORDER BY customer_redaction_requested_at)`)
    .bind(now,now-CUSTOMER_WORKFLOW_WAIT_MS).run();
  return result.meta.changes;
}
