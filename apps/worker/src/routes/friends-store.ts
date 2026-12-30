import { liveCustomerCondition } from '@line-crm/db/src/deleted-customer.js';
import type { Context } from 'hono';
import { sqlIdSet } from '@line-crm/db/id-queries';
import { fail } from '../lib/fail.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import type { Env } from '../worker-env.js';

/** Resolve only the visible store; never load or serialize the friend profile. */
export async function getFriendStore(c: Context<Env, '/api/friends/:id/store'>) {
  const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
  const visible = sqlIdSet(scope.allowedAccountIds);
  const store = await c.env.DB.prepare(`
    SELECT a.id AS lineAccountId, COALESCE(NULLIF(a.line_display_name, ''), a.name) AS displayName
    FROM friends f JOIN line_accounts a ON a.id = f.line_account_id
    WHERE f.id = ? AND ${liveCustomerCondition('f')} AND a.archived_at IS NULL AND a.id IN (${visible.sql})
  `).bind(c.req.param('id'), ...visible.binds).first<{ lineAccountId: string; displayName: string }>();
  if (!store) return fail(c, 404, 'FRIEND_NOT_FOUND');
  c.header('Cache-Control', 'no-store');
  return c.json({ success: true, data: { lineAccountId: store.lineAccountId, displayName: store.displayName } });
}
