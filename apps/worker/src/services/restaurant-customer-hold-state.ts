import type { RestaurantCustomerBooking } from '@line-crm/shared';
import { customerBooking, type CustomerReservationRow } from './restaurant-customer-booking.js';
import { liveHoldSql } from './restaurant-seat-capacity.js';

/** 仮押さえ（pending）の holdState を決める SQL の式。空きの数えと同じ式（liveHoldSql）を同じ時刻で使う。 */
const holdStateSql = `CASE WHEN status='pending' THEN CASE WHEN ${liveHoldSql()} THEN 'held' ELSE 'expired' END END`;

/**
 * 本人のその店の予約を1件だけ読む（holdState も同じ問い合わせで決める）。
 * 他人の予約・別の店の予約・無い ID は、どれも空（有る・無いを区別させない）。
 */
export async function customerBookingById(db: D1Database, storeId: string, uid: string, id: string): Promise<RestaurantCustomerBooking[]> {
  const row = await db
    .prepare(
      `SELECT *, (SELECT seat_type FROM rt_tables t WHERE t.id=rt_reservations.table_id AND t.store_id=rt_reservations.store_id) AS seat_type, (SELECT name FROM rt_menu_items m WHERE m.id=rt_reservations.course_id AND m.store_id=rt_reservations.store_id) AS course_name, ${holdStateSql} AS hold_state FROM rt_reservations WHERE id=? AND store_id=? AND line_uid=?`,
    )
    .bind(id, storeId, uid)
    .first<CustomerReservationRow & { hold_state: HoldState | null }>();
  return row ? withHoldState([customerBooking(row)], new Map(row.hold_state ? [[row.id, row.hold_state]] : [])) : [];
}

/**
 * 一覧の仮押さえ（pending）に holdState を足す。仮押さえが無ければ読まない。
 * 予約を読んだ後に読む（その間に確定した行は pending でなくなり、ここに出ない＝holdState を付けない）。
 */
export async function withListHoldStates(db: D1Database, storeId: string, uid: string, rows: RestaurantCustomerBooking[]): Promise<RestaurantCustomerBooking[]> {
  if (!rows.some((row) => row.status === 'pending')) return rows;
  const { results } = await db
    .prepare(`SELECT id, ${holdStateSql} AS hold_state FROM rt_reservations WHERE store_id=? AND line_uid=? AND status='pending'`)
    .bind(storeId, uid)
    .all<{ id: string; hold_state: HoldState }>();
  return withHoldState(rows, new Map(results.map((row) => [row.id, row.hold_state])));
}

type HoldState = 'held' | 'expired';

/** pending の行にだけ holdState を足す（status・holdExpiresAt はそのまま）。 */
function withHoldState(rows: RestaurantCustomerBooking[], states: Map<string, HoldState>): RestaurantCustomerBooking[] {
  return rows.map((row) => {
    const holdState = row.status === 'pending' ? states.get(row.id) : undefined;
    return holdState ? { ...row, holdState } : row;
  });
}
