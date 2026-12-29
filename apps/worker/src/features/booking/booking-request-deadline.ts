/** 申込24時間と開始時刻の早い方。境界の瞬間から承認不可にする。 */
export function bookingRequestDeadlineSql(alias = 'bookings'): string {
  return `min(julianday(${alias}.requested_at, '+24 hours'), julianday(${alias}.starts_at))`;
}
