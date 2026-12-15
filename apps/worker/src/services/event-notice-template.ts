import { logger } from '@line-crm/shared/server';
import { type BookingNoticeKind } from '@line-crm/shared';
import type { Message } from '@line-crm/line-sdk';
import { bookingNoticeMessages, bookingNoticeHistoryUrl } from '../features/booking/booking-notice-template/index.js';
import type { EventNotificationKind, EventNotificationContext } from './event-notification-types.js';
import type { EventNotificationSubject } from './event-notification-subject.js';

const EVENT_NOTICE_KINDS: Partial<Record<EventNotificationKind, BookingNoticeKind>> = {
  cancelled_by_admin: 'cancelled_by_admin',
  received_pending: 'requested', received_confirmed: 'approved', confirmed: 'approved', rejected: 'rejected',
  schedule_changed: 'changed', reminder_day_before: 'day_before', reminder_hours_before: 'hours_before', waitlist_offer: 'waitlist_invite',
};
export async function eventNoticeMessages(db: D1Database, input: {
  accountId: string; to: string; kind: EventNotificationKind; ctx: EventNotificationContext;
  bookingId?: string; subject?: EventNotificationSubject; fallback: Message[]; now?: Date;
}): Promise<Message[]> {
  const kind = EVENT_NOTICE_KINDS[input.kind];
  if (!kind) return input.fallback;
  try {
  const account = await db.prepare('SELECT liff_id FROM line_accounts WHERE id=?').bind(input.accountId).first<{ liff_id: string | null }>();
  const bookingId = input.subject?.bookingId ?? input.bookingId;
  const booking = bookingId ? await db.prepare('SELECT party_size FROM event_bookings WHERE id=? AND line_account_id=?')
    .bind(bookingId, input.accountId).first<{ party_size: number }>() : null;
  return await bookingNoticeMessages(db, { reservationFeature:'events',accountId: input.accountId, to: input.to, kind, now: input.now,
    values: { reservation_datetime: input.ctx.startsAtJst, course_name: input.ctx.eventName, menu_name: input.ctx.eventName,
      guest_count: input.ctx.partySize !== undefined ? String(input.ctx.partySize) : booking ? String(booking.party_size) : '', reservation_url: input.ctx.offerUrl ?? bookingNoticeHistoryUrl(account?.liff_id, true) },
    fallback: input.fallback });
  } catch { logger.warn('event_notice_template_context_fallback'); return input.fallback; }
}
