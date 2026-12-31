import { STORE_CAPACITY_GUARD_EXCLUDE_SQL } from '../../features/booking/booking-store-capacity/index.js';
import { BOOKING_RESOURCE_CAPACITY_GUARD_EXCLUDE_SQL, bookingResourceGuardExcludeBindings } from '../../features/booking/booking-resource-capacity/index.js';
import { getStoreCapacitySnapshot } from '../../services/availability.js';

/**
 * 済み・無断の印を取り消して確定へ戻す時の、空きの条件。UPDATE の WHERE に足す。
 * 同じ担当の別メニュー・キャンセル待ちの仮押さえ、同時に受けられる数、店の定員、備品を見る。
 * 終わった時間の予約は、もう場所を使わないので見ない（まちがえた印を後から直せるように）。
 */
export async function reopenSlotGuard(
  db: D1Database, accountId: string,
  booking: { id: string; staff_id: string; menu_id: string; starts_at: string; block_ends_at: string },
): Promise<{ sql: string; bindings: unknown[] }> {
  if (Date.parse(booking.block_ends_at) <= Date.now()) return { sql: '', bindings: [] };
  const { windows } = await getStoreCapacitySnapshot(db, accountId, new Date(booking.starts_at), new Date(booking.block_ends_at));
  const slot = [accountId, booking.id, booking.staff_id, booking.block_ends_at, booking.starts_at, booking.menu_id];
  const overlap = 'line_account_id = ? AND id != ? AND staff_id = ? AND julianday(starts_at) < julianday(?) AND julianday(block_ends_at) > julianday(?)';
  return {
    sql: `AND NOT EXISTS (SELECT 1 FROM booking_slot_allocations WHERE ${overlap} AND (menu_id != ? OR waitlist_id IS NOT NULL))
      AND (SELECT COUNT(*) FROM booking_slot_allocations WHERE ${overlap} AND menu_id = ?) < COALESCE((SELECT concurrent_capacity FROM menus WHERE id = ?), 1)
      ${STORE_CAPACITY_GUARD_EXCLUDE_SQL}
      ${BOOKING_RESOURCE_CAPACITY_GUARD_EXCLUDE_SQL}`,
    bindings: [...slot, ...slot, booking.menu_id, JSON.stringify(windows), accountId, booking.id, accountId, booking.id,
      ...bookingResourceGuardExcludeBindings({ menuId: booking.menu_id, lineAccountId: accountId, excludeBookingId: booking.id, startsAt: booking.starts_at, blockEndsAt: booking.block_ends_at })],
  };
}
