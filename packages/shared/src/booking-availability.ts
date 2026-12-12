/** 日全体に予約できる枠が無い理由。省略は旧応答との互換用。 */
export type BookingDayUnavailableReason =
  | 'full'
  | 'past_cutoff'
  | 'booking_window'
  | 'regular_closed'
  | 'exception_closed'
  | 'unavailable';
