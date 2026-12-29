/**
 * 保存した期限を尊重し、未保存の申込だけ現在の設定時間を使う。
 * 開始が読めない枠は時間の期限だけで判定する（min は片方が NULL だと全体が NULL になる）。
 */
export function eventApprovalDeadlineSql(alias = 'event_bookings'): string {
  return `min(COALESCE(julianday(${alias}.approval_expires_at),
    julianday(${alias}.requested_at, '+' || COALESCE(
      (SELECT e.approval_deadline_hours FROM events e WHERE e.id=${alias}.event_id),24) || ' hours')),
    COALESCE(julianday((SELECT s.starts_at FROM event_slots s WHERE s.id=${alias}.slot_id)), julianday('9999-12-31')))`;
}
