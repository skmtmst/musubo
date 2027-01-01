/*
 * 店舗用の端末で回数券を使う画面の見本。
 * `GET /api/restaurant-test/reservations/checkout-customers`（今日のお客さま・名前か電話の下4桁で探す）と
 * `GET /api/restaurant-test/reservations/customer-passes`（選んだお客さまの回数券）を、口と同じ形で返す。保存はしない。
 */
import { storeAt } from './qa-clock.mjs'

const CUSTOMERS = [
  { friendId: 'friend-pass-1', displayName: '見本 51', customerName: '見本 51', maskedPhone: '090-****-3151', reservationId: 'res-pass-1', tableLabel: '窓側4人卓', startsAt: storeAt(12, 0), status: 'visited' },
  { friendId: 'friend-pass-2', displayName: '見本 52', customerName: null, maskedPhone: null, reservationId: 'res-pass-2', tableLabel: null, startsAt: storeAt(18, 30), status: 'confirmed' },
]
const shift = (days) => storeAt(0, 0, days)
const pass = (id, name, remaining, unusableReason, expires, uses = []) => ({
  id, name, remaining, valid_from: shift(-30), expires_at: shift(expires), status: 'active', billing_status: 'active', version: 1, unusableReason, uses,
})
const PASSES = {
  'friend-pass-1': [
    pass('pass-1', '見本 ランチ 5回券', 3, null, 150, [
      { id: 'pass-op-1', entitlement_id: 'pass-1', created_at: storeAt(11, 40), operator_staff_id: 'staff-1', remaining_before: 4, remaining_after: 3 },
    ]),
    pass('pass-2', '見本 ディナー 3回券', 0, 'used_up', 60),
  ],
  'friend-pass-2': [],
}

/** 読み口に当たれば応答、当たらなければ null。 */
export function storeDevicePassesRead(method, pathname, query) {
  if (method !== 'GET') return null
  if (pathname === '/api/restaurant-test/reservations/checkout-customers') {
    const q = (query.get('q') || '').trim()
    return { success: true, data: CUSTOMERS.filter((row) => !q || row.displayName === q || row.maskedPhone?.endsWith(q)) }
  }
  if (pathname === '/api/restaurant-test/reservations/customer-passes') return { success: true, data: PASSES[query.get('friendId') || ''] ?? [] }
  return null
}
