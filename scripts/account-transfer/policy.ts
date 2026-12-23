/**
 * アカウント1つ分のデータを別の環境へ移すときの、表と列の扱い。
 * どの扱いにも当たらない表に中身があれば、道具は止まる（黙って落とさない）。
 */

/** 移さない表。環境ごとに作り直されるもの、送信・実行の待ち行列、ログインや合言葉、請求、集計の途中結果。 */
export const EXCLUDED: ReadonlyArray<readonly [reason: string, pattern: RegExp]> = [
  ['マイグレーションの控え', /^_|^migration_\d+_|^d1_|^sqlite_|^rt_media_(tenant_migration_map|unattributed)/],
  ['請求と契約', /^musubo_|^stripe_|^booking_stripe_|^restaurant_reservation_pay|^booking_(payment|monthly)_|^billing_|^banner_usage_ledger$|^registration_applications$/],
  ['ログイン・合言葉・権限の確認', /^admin_|^auth_|^login_|^staff_(passkey|line_link|permission)|^(meet|google_sheets|rt_google|instagram|google_calendar)_oauth|_tokens?$|^mcp_|_test_tokens$|^security_|^impersonation_sessions$|^pii_reveal_logs$|^staff_presence$|^operator_push_/],
  ['送信・実行の待ち行列', /_outbox$|_queue$|_jobs$|_job$|_leases$|_locks$|_claims$|_receipts$|_attempts$|^workflow_steps$|^scheduled_chat_sends$|^outbound_send_requests$|_deliveries$|_dispatches$|^line_webhook_events$|^rt_held_reservation_emails$|^notification_interactions$/],
  ['一回ごとの実行の記録', /_runs$|_run_|^operation_|^ops_|^platform_|_state$|_checks$|_op_keys$|_operations$|^booking_batch_assertions$|^photo_safety_rechecks$|^friend_bulk_|^recipe_clone_|_job_items$|^field_migration_items$|^operator_notification_occurrences$/],
  ['運営と開発の記録', /^ai_loop_|^codex_|^update_history$|^manual_link|^support_email_|^affiliate|^audit_events$|^postal_|^error_messages$/],
  ['外部連携の接続（本番でつなぎ直す）', /^rt_delivery_uber_|^ec_connectors$|^ad_platforms$|^google_calendar_connections$|^calendar_bookings$|^google_sheets_|^account_email_|^incoming_webhooks?|^outgoing_webhook|^integration_/],
  ['統括の共通の設定（本番のものを使う）', /^hq_|^tenant|^mileage_programs$|^nen_(campaign|birthday|knowledge|tag)|^photo_reward_policies$|^tag_groups$|^scoring_rules$|^message_templates$|^ec_notification_settings$|^entry_route_genres$|^account_migrations$|^account_handover|^uid_migration/],
];

/** 上の型に名前は当たるが、お客さまの持ち物なので移す表。 */
const INCLUDED = new Set(['coupon_receipts', 'entry_route_coupon_receipts', 'mileage_event_queue']);

/** 環境や統括で共有し、行を増やさず、移し先にある行を使う表。 */
export const SHARED_PARENTS = new Set(['tenants', 'staff_members', 'platform_admins', 'admin_users', 'operators']);

/** 外部キーが付いていない参照。列の名前から、持ち主の「表.列」の候補を決める。 */
export const SOFT_REFERENCES: Readonly<Record<string, readonly string[]>> = {
  friend_id: ['friends.id'], store_id: ['rt_stores.id'], form_id: ['forms.id'], order_id: ['rt_delivery_orders.id'],
  conversion_point_id: ['conversion_points.id'], auto_reply_id: ['auto_replies.id'], evaluation_id: ['auto_reply_evaluations.id'],
  inbound_email_id: ['rt_inbound_emails.id'], conversation_id: ['friends.id', 'chats.id'],
  scope_id: ['line_accounts.id', 'rt_stores.id'],
};

/** 別の環境では読めない値（環境ごとの鍵で暗号化、または平文の鍵）。空にして、本番で登録し直す。 */
export const SECRET_COLUMN = /(_encrypted|_enc|_ciphertext)$|^(code_ciphertext|channel_access_token|channel_secret|login_channel_secret|access_token|refresh_token|api_key|secret)$/;

/** 空にすると中身を失う暗号化の値。1件でもあれば、別の手当てが要るので止まる。 */
export const IRREPLACEABLE_SECRETS = new Set([
  'booking_customers.phone_encrypted', 'booking_customers.email_encrypted', 'mileage_reward_codes.code_ciphertext',
]);

/** 取り込むときに固定する値。取り込んだ直後に受信・送信・同期が動かないようにする。 */
export const FORCED_VALUES: Readonly<Record<string, Readonly<Record<string, string | bigint | null>>>> = {
  line_accounts: { is_active: 0n, is_default: 0n, inactive_reason: 'manual', inactive_reason_detail: null },
  rt_google_connections: { status: 'expired' },
  rt_inbound_emails: { r2_key: '' },
};

/**
 * 取り込んだ後に、古い予約や途中の送信が動き出さないように止める状態。
 * 件数は報告に出す。続けたいものは、本番で選び直して予約し直す。
 */
export const STOPPED_STATES: Readonly<Record<string, { column: string; from: readonly string[]; to: string }>> = {
  broadcasts: { column: 'status', from: ['scheduled', 'sending'], to: 'draft' },
  broadcast_execution_contexts: { column: 'state', from: ['scheduled'], to: 'draft' },
  friend_scenarios: { column: 'status', from: ['active', 'delivering'], to: 'paused' },
  friend_reminders: { column: 'status', from: ['active'], to: 'cancelled' },
  booking_reminders: { column: 'status', from: ['pending'], to: 'cancelled' },
  event_booking_reminders: { column: 'status', from: ['pending'], to: 'cancelled' },
  meet_consultation_reminders: { column: 'status', from: ['pending'], to: 'cancelled' },
  booking_entitlement_notices: { column: 'status', from: ['scheduled'], to: 'skipped_disabled' },
  member_rank_notices: { column: 'status', from: ['scheduled'], to: 'cancelled' },
  rich_menu_schedules: { column: 'status', from: ['scheduled', 'publishing', 'restoring'], to: 'cancelled' },
  rt_google_posts: { column: 'status', from: ['scheduled'], to: 'draft' },
  rt_gbp_posts: { column: 'status', from: ['scheduled'], to: 'draft' },
  rt_intake_addresses: { column: 'status', from: ['active'], to: 'revoked' },
  rt_seat_waitlist: { column: 'status', from: ['invited'], to: 'cancelled' },
  booking_waitlist: { column: 'status', from: ['invited'], to: 'cancelled' },
  event_waitlist: { column: 'status', from: ['offered'], to: 'cancelled' },
  ec_auto_line_live_intents: { column: 'state', from: ['scheduled', 'sending'], to: 'unknown' },
  instagram_outbound_messages: { column: 'status', from: ['pending'], to: 'unknown' },
  notifications: { column: 'status', from: ['pending'], to: 'failed' },
  notification_instances: { column: 'status', from: ['pending'], to: 'excluded' },
  mileage_adjustment_notifications: { column: 'status', from: ['pending'], to: 'failed' },
  mileage_event_queue: { column: 'status', from: ['pending', 'processing', 'failed'], to: 'processed' },
  entry_route_coupon_receipts: { column: 'status', from: ['pending'], to: 'unknown' },
  webinar_followups: { column: 'status', from: ['pending'], to: 'failed' },
  webinar_journey_followups: { column: 'status', from: ['pending'], to: 'skipped' },
  webinar_action_executions: { column: 'status', from: ['queued', 'claimed', 'retry_wait'], to: 'cancelled' },
  nen_columns: { column: 'delivery_status', from: ['scheduled', 'queued'], to: 'draft' },
};

export function exclusionReason(table: string): string | null {
  if (INCLUDED.has(table)) return null;
  return EXCLUDED.find(([, pattern]) => pattern.test(table))?.[0] ?? null;
}
