/** 新しく指定する送信・予約の参照先を、実行時と同じ店の範囲で確かめる。 */
export async function scenarioDeliveryActionIssue(
  db: D1Database, accountId: string | null, type: string, params: Record<string, unknown>,
): Promise<string | null> {
  for (const key of ['templateId', 'reminderId', 'eventId', 'slotId']) {
    if (params[key] != null && typeof params[key] !== 'string') return '動作の対象を選び直してください';
  }
  if (type === 'send_template' || (type === 'send_message' && params.templateId !== undefined)) {
    if (!params.templateId) return null;
    const template = await db.prepare(`SELECT id FROM templates WHERE id = ? AND (? IS NULL OR line_account_id = ?) AND line_account_id IS NOT NULL
      AND deleted_at IS NULL AND message_bubbles_json IS NULL AND question_json IS NULL
      AND published_version > 0`).bind(params.templateId, accountId, accountId).first();
    return template ? null : '公開済みの1通のメッセージテンプレートを選び直してください';
  }
  if (type === 'reminder' || type === 'start_reminder' || type === 'stop_reminder') {
    if (!params.reminderId) return null;
    const stop = type === 'stop_reminder' || params.op === 'stop' || params.op === 'cancel';
    const reminder = await db.prepare(`SELECT id FROM reminders WHERE id = ? AND (? IS NULL OR line_account_id = ?) AND line_account_id IS NOT NULL
      AND deleted_at IS NULL${stop ? '' : " AND lifecycle_status = 'published'"}`).bind(params.reminderId, accountId, accountId).first();
    return reminder ? null : stop ? '解除するリマインダを選び直してください' : '公開済みのリマインダを選び直してください';
  }
  if (type === 'event_booking') {
    if (!params.eventId) return null;
    const cancel = params.op === 'cancel';
    const event = await db.prepare(`SELECT id FROM events WHERE id = ? AND deleted_at IS NULL
      AND (? IS NULL OR (target_type = 'single' AND (? IS NULL OR line_account_id = ?) AND line_account_id IS NOT NULL) OR
        (target_type = 'multi-account-dedup' AND EXISTS (SELECT 1 FROM json_each(account_ids) WHERE value = ?)))
      ${cancel ? '' : "AND is_published = 1 AND lifecycle_status = 'published'"}`).bind(params.eventId, accountId, accountId, accountId, accountId).first();
    if (!event) return '予約に使えるイベントを選び直してください';
    if (params.slotId != null && !await db.prepare('SELECT id FROM event_slots WHERE id = ? AND event_id = ? AND deleted_at IS NULL')
      .bind(params.slotId, params.eventId).first()) return 'イベントの回を選び直してください';
  }
  return null;
}
