import type { AccountStyle } from '@line-crm/shared';

export type EventNotificationKind =
  | 'received_pending'
  | 'received_confirmed'
  | 'confirmed'
  | 'rejected'
  | 'cancelled_by_admin'
  | 'waitlist_offer'
  | 'reminder_day_before'
  | 'reminder_hours_before'
  | 'schedule_changed';

export interface EventNotificationContext {
  style?:AccountStyle;
  /** INSERT前の受付通知も、申込時に検査した人数を使う。 */
  partySize?: number;
  eventName: string;
  startsAtJst: string;
  venueName?: string | null;
  venueUrl?: string | null;
  hoursBefore?: number;
  /** 変更のお知らせ (schedule_changed) の新旧の要点。人の言葉で1行。 */
  changeSummary?: string | null;
  // 確定系 (received_confirmed / confirmed) の末尾に追記。空 / null は何もしない。
  confirmationExtra?: string | null;
  // リマインド系 (reminder_day_before / reminder_hours_before) の末尾に追記。
  reminderExtra?: string | null;
  /** キャンセル待ちの期限付き座席保留。URLが無い場合も期限は必ず案内する。 */
  offerExpiresAtJst?: string | null;
  offerUrl?: string | null;
}
