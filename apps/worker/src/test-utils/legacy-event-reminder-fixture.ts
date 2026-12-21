import type Database from 'better-sqlite3';

export function seedLiffCancelTarget(raw: Database.Database) {
  raw.exec(`
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, liff_id, is_active)
    VALUES ('account-9','channel-9','9店','token9','secret9','L9',1);
    INSERT INTO friends (id, line_user_id, display_name, line_account_id, is_following)
    VALUES ('friend-9','U9','本人','account-9',1);
    INSERT INTO events (id, line_account_id, name, target_type, cancel_deadline_hours_before)
    VALUES ('ev-9','account-9','体験会','single',24);
    INSERT INTO event_slots (id, event_id, starts_at, ends_at)
    VALUES ('slot-9','ev-9','2099-06-01T10:00:00.000Z','2099-06-01T12:00:00.000Z');
    INSERT INTO event_bookings
      (id, line_account_id, event_id, slot_id, friend_id, status, requested_at)
    VALUES ('eb-l1','account-9','ev-9','slot-9','friend-9','requested','2026-09-01T00:00:00.000Z');
    INSERT INTO reminders
      (id, name, line_account_id, is_active, trigger_type, delivery_mode, lifecycle_status)
    VALUES ('rule-event-9','rule','account-9',1,'event','countdown','published');
    INSERT INTO reminder_steps
      (id, reminder_id, offset_minutes, message_type, message_content)
    VALUES ('step-rule-event-9','rule-event-9',-60,'text','お待ちしています');
    INSERT INTO friend_reminders (id, friend_id, reminder_id, target_date, status, source_kind, source_id, source_event_id, created_at, updated_at) VALUES ('FR-l1','friend-9','rule-event-9','2099-06-01T10:00:00.000Z','active','event','eb-l1','eb-l1','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
    INSERT INTO event_booking_reminders
      (id, booking_id, kind, scheduled_at, status, retry_count)
    VALUES ('LEG-l1','eb-l1','day_before','2099-05-31T10:00:00.000Z','pending',0);
  `);
}

export function fixtureConfirmationNotified(raw: Database.Database) {
  // 確定通知が済んだ予約を用意する。リマインダの回収は実物で動かす。
  raw.exec(`UPDATE event_booking_transition_runs SET steps_json=json_set(steps_json,'$.notification','planned')
    WHERE booking_id='eb-l1' AND action='confirmed';`);
}

export function confirmLegacyEventReminder(raw: Database.Database) {
  // 承認で確定した予約の世代に対して通知予定を作る。
  raw.exec(`UPDATE event_bookings SET status='confirmed' WHERE id='eb-l1';
    UPDATE event_booking_reminders SET booking_version=(SELECT lock_version FROM event_bookings WHERE id='eb-l1')
      WHERE id='LEG-l1' AND status='pending';`);
  fixtureConfirmationNotified(raw);
}
