/** 予約通知の既存の種類。新しい送信タイミングはここでは作らない。 */
export const BOOKING_NOTICE_KINDS = ['requested', 'approved', 'rejected', 'expired', 'changed', 'day_before', 'hours_before', 'waitlist_invite', 'cancelled_by_admin'] as const;
export type BookingNoticeKind = typeof BOOKING_NOTICE_KINDS[number];
export const BOOKING_NOTICE_LABELS: Record<BookingNoticeKind, string> = {
  requested: '予約の受付', approved: '予約の確定', rejected: '予約をお受けできないとき',
  expired: '予約の受付期限切れ', changed: '予約の変更', day_before: '前日のお知らせ',
  cancelled_by_admin: 'イベント予約の取り消し',
  hours_before: '直前のお知らせ', waitlist_invite: 'キャンセル待ちの空き案内',
};
export type BookingNoticeTemplates = Partial<Record<BookingNoticeKind, string>>;
export interface BookingNoticeSettings {
  usesApprovedRestaurantFollowup?: boolean;
  defaultPreviews?: Partial<Record<BookingNoticeKind, string>>;
  version: number;
  templates: BookingNoticeTemplates;
  unavailable: BookingNoticeKind[];
  names: Partial<Record<BookingNoticeKind, string>>;
}

/** 本文の差し込みメニューに出す、予約通知だけの値。 */
export const BOOKING_NOTICE_VARIABLES = [
  { key: 'reservation_datetime', label: '予約の日時' },
  { key: 'course_name', label: 'メニュー（コース）' },
  { key: 'staff_name', label: '担当者' },
  { key: 'guest_count', label: '人数' },
  { key: 'store_name', label: '店名' },
  { key: 'reservation_url', label: '予約の確認・変更URL' },
] as const;
