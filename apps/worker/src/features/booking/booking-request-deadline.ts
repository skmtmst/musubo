/**
 * 申込24時間と開始時刻の早い方。境界の瞬間から承認不可にする。
 * 支払い済みは自動で失効しないため、店が承認できるよう期限を持たせない。
 */
export function bookingRequestDeadlineSql(alias = 'bookings'): string {
  return `(CASE WHEN EXISTS (SELECT 1 FROM booking_payments paid WHERE paid.booking_id = ${alias}.id
      AND paid.line_account_id = ${alias}.line_account_id AND paid.status = 'paid')
    THEN julianday('9999-12-31')
    ELSE min(julianday(${alias}.requested_at, '+24 hours'), julianday(${alias}.starts_at)) END)`;
}
