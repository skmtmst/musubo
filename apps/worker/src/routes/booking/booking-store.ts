import type { Context } from 'hono';
import { sqlIdSet } from '@line-crm/db/id-queries';
import { fail } from '../../lib/fail.js';
import { getVisibleLineAccountScope } from '../../services/account-access.js';
import type { Env } from '../../worker-env.js';

/** 閲覧可能な所属店の ID と表示名だけを返し、予約や顧客の中身は読まない・返さない。 */
export async function getBookingStore(c: Context<Env, '/api/booking/admin/bookings/:id/store'>) {
  const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
  const visible = sqlIdSet(scope.allowedAccountIds);
  const store = await c.env.DB.prepare(`
    SELECT a.id AS lineAccountId, COALESCE(NULLIF(a.line_display_name, ''), a.name) AS displayName
    FROM bookings b JOIN line_accounts a ON a.id = b.line_account_id
    WHERE b.id = ? AND a.archived_at IS NULL AND a.id IN (${visible.sql})
  `).bind(c.req.param('id'), ...visible.binds).first<{ lineAccountId: string; displayName: string }>();
  if (!store) return fail(c, 404, 'BOOKING_NOT_FOUND');
  c.header('Cache-Control', 'no-store');
  return c.json({ success: true, data: { lineAccountId: store.lineAccountId, displayName: store.displayName } });
}
