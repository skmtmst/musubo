/*
 * 席のキャンセル待ち（`GET /api/restaurant-test/seat-waitlist?storeId=&status=`）の見本。口と同じ形で、店と状態で絞って返す。
 * 撮る日の今日の夜に待っています2人・知らせた1人、昼に予約になった・期限切れ、取り消し済み1人（一覧には出ない）。保存はしない。
 */
import { storeAt } from './qa-clock.mjs'

const row = (id, startsAt, guestCount, name, status, extra = {}) => ({
  id, store_id: 'store-sby', starts_at: startsAt, ends_at: null, guest_count: guestCount, customer_name: name, customer_phone: null, line_uid: null,
  status, hold_minutes: 30, table_id: null, table_label: null, invited_at: null, hold_expires_at: null, notified_at: null, confirmation_revision: 1, ...extra,
})

export const RESTAURANT_SEAT_WAITLIST = [
  row('wait-1', storeAt(19, 0), 2, '見本 41', 'waiting', { customer_phone: '090-0000-3101', line_uid: 'U-wait-1', created_at: storeAt(10, 5) }),
  row('wait-2', storeAt(19, 30), 4, '見本 42', 'invited', { ends_at: storeAt(21, 30), line_uid: 'U-wait-2', table_id: 'tbl-3', table_label: '窓側4人卓', invited_at: storeAt(13, 40), hold_expires_at: storeAt(14, 10), notified_at: storeAt(13, 40), confirmation_revision: 3, created_at: storeAt(10, 20) }),
  row('wait-3', storeAt(20, 0), 2, '見本 43', 'waiting', { customer_phone: '080-0000-3103', created_at: storeAt(11, 0) }),
  row('wait-4', storeAt(12, 0), 3, '見本 44', 'converted', { ends_at: storeAt(14, 0), customer_phone: '090-0000-3104', table_id: 'tbl-4', table_label: '4人卓', invited_at: storeAt(10, 30), hold_expires_at: storeAt(11, 0), notified_at: storeAt(10, 30), confirmation_revision: 4, created_at: storeAt(9, 0) }),
  row('wait-5', storeAt(13, 0), 2, '見本 45', 'finished', { line_uid: 'U-wait-5', confirmation_revision: 2, created_at: storeAt(9, 10) }),
  row('wait-6', storeAt(20, 30), 2, '見本 46', 'cancelled', { line_uid: 'U-wait-6', confirmation_revision: 2, created_at: storeAt(9, 30) }),
]

/** 読み口に当たれば応答、当たらなければ null。 */
export function seatWaitlistRead(method, pathname, query) {
  if (method !== 'GET' || pathname !== '/api/restaurant-test/seat-waitlist') return null
  const storeId = query.get('storeId') || ''
  const status = query.get('status')
  return { success: true, data: { waitlist: RESTAURANT_SEAT_WAITLIST.filter((entry) => entry.store_id === storeId && (!status || entry.status === status)) } }
}
