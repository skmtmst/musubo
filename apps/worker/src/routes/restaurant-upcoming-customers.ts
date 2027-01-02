import { hasStaffAccess } from '@line-crm/shared';
import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { inputError } from '../lib/input-errors.js';
import { listIntegerInRange } from '../lib/list-paging.js';
import { tzDateStr } from '../services/availability.js';
import { dbFor } from '../services/db-router.js';
import { restaurantAttendanceWarning } from '../services/restaurant-attendance-warning.js';
import { restaurantCivilTime } from '../services/restaurant-booking.js';
import { attachReservationFriendAllergies, reservationAllergyProjection } from '../services/restaurant-reservation-allergies.js';
import { UPCOMING_PERIOD_DAYS, readStoreFriends, readUpcomingPeople, readVisitCounts, type UpcomingPeriod } from '../services/restaurant-upcoming-customers.js';
import { sanitizeRestaurantReservationRow, shouldRestrictRestaurantReservationPii } from './restaurant-privacy.js';
import { authenticatedTenantId, hasOrganizationSelector, organizationFor, requiredAccount, storeBelongsTo } from './restaurant-test-definition.js';

/** これからの予約があるお客さまの一覧。1人に1行で、予約は近い順にすべて返す。 */
export async function listUpcomingRestaurantCustomers(c: Context<Env>): Promise<Response> {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c);
  if (!organization) return c.json({ success: false, error: '組織が見つかりません' }, 404);
  const storeId = c.req.query('storeId') || '';
  if (!storeId || !await storeBelongsTo(c, organization.id, storeId)) return inputError(c, { success: false, error: '店舗を確認してください' }, 400, ['storeId']);
  const period = c.req.query('period') || 'all';
  if (!Object.hasOwn(UPCOMING_PERIOD_DAYS, period)) return inputError(c, { success: false, error: '期間の指定が正しくありません' }, 400, ['period']);
  const search = c.req.query('q')?.trim() ?? '';
  if (search.length > 100) return inputError(c, { success: false, error: '検索文字は100文字以内で指定してください' }, 400, ['q']);
  const limit = listIntegerInRange(c.req.query('limit'), 20, 1, 50);
  const offset = listIntegerInRange(c.req.query('offset'), 0, 0, 5000);
  if (limit === null || offset === null) return inputError(c, { success: false, error: '件数の指定が正しくありません' }, 400, [limit === null ? 'limit' : 'offset']);

  const db = dbFor(c.env, storeId);
  const store = await db.prepare('SELECT name, timezone FROM rt_stores WHERE id = ?').bind(storeId).first<{ name: string; timezone: string }>();
  if (!store) return c.json({ success: false, error: '店舗が見つかりません' }, 404);
  const now = new Date();
  const today = tzDateStr(store.timezone, now);
  const page = await readUpcomingPeople(db, {
    storeId, search, limit, offset,
    // 電話番号が伏せ字の人には、番号からの逆引きもさせない。
    searchPhone: !shouldRestrictRestaurantReservationPii(c),
    from: restaurantCivilTime(today, 0, store.timezone),
    to: restaurantCivilTime(today, UPCOMING_PERIOD_DAYS[period as UpcomingPeriod] * 1440, store.timezone),
  });
  const canOpenFriend = hasStaffAccess(c.get('staff'), '/friends', true);
  const [details, visits, friends] = await Promise.all([
    db.prepare(`SELECT r.*, (SELECT marked_at FROM rt_seat_visit_marks WHERE reservation_id=r.id AND kind='visited' AND undone_at IS NULL ORDER BY marked_at DESC LIMIT 1) AS arrived_at,
        (SELECT json_group_array(table_id) FROM rt_reservation_table_links WHERE reservation_id=r.id) AS table_ids_json,
        t.label AS table_label, m.name AS course_name, m.allergens_json AS course_allergens_json
      FROM rt_reservations r LEFT JOIN rt_tables t ON t.id = r.table_id LEFT JOIN rt_menu_items m ON m.id = r.course_id
      WHERE r.store_id = ? AND r.id IN (SELECT value FROM json_each(?))`)
      .bind(storeId, JSON.stringify(page.people.flatMap(person => person.reservationIds))).all<Record<string, unknown>>(),
    readVisitCounts(db, storeId, page.people),
    canOpenFriend ? readStoreFriends(db, storeId, [...new Set(page.people.map(person => person.lineUid).filter(Boolean))]) : new Map<string, { id: string; pictureUrl: string | null }>(),
  ]);
  const rows = await attachReservationFriendAllergies(db, organization.tenant_id ?? authenticatedTenantId(c), details.results);
  const byId = new Map(rows.map(row => [String(row.id), {
    ...sanitizeRestaurantReservationRow(c, { ...row, ...reservationAllergyProjection(row), store_name: store.name }),
    attendanceWarning: restaurantAttendanceWarning({ ...row, store_timezone: store.timezone }, now),
  }]));
  c.header('Cache-Control', 'private, no-store');
  return c.json({ success: true, data: {
    items: page.people.map(person => ({
      key: person.key,
      visitCount: visits.get(person.key) ?? null,
      friend: friends.get(person.lineUid) ?? null,
      reservations: person.reservationIds.flatMap(id => byId.get(id) ?? []),
    })),
    total: page.total, reservationTotal: page.reservationTotal, truncated: page.truncated, limit, offset,
  } });
}
