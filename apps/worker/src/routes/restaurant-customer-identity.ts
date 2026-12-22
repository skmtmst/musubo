import { timingSpan } from '../lib/server-timing.js';
import { liffBookingJson } from './liff-booking-response.js';
import { resetLineIdTokenCacheForTest, verifyLineIdToken } from '../services/line-id-token-verify.js';
import { type Context } from 'hono';
import type { Env } from '../worker-env.js';
import { activeTenantLineAccountSql } from '@line-crm/db';
import { dbFor } from '../services/db-router.js';
import { isAccountFeatureEnabled } from '@line-crm/db';

/** テスト用：覚えた本人確認を消す。 */
export const resetVerifiedTokensForTest = resetLineIdTokenCacheForTest;

export async function identity(
  c: Context<Env>,
): Promise<{ accountId: string; uid: string; friendId: string; friendName: string } | Response> {
  const liffId = c.req.query('liffId'),
    auth = c.req.header('Authorization');
  if (!liffId || !auth?.startsWith('Bearer ') || !auth.slice(7).trim())
    return liffBookingJson(c, { success: false, error: 'unauthorized' }, 401);
  const a = await dbFor(c.env)
    .prepare(
      `SELECT la.id,la.login_channel_id FROM line_accounts la WHERE la.liff_id=? AND la.is_active=1 AND la.archived_at IS NULL AND ${activeTenantLineAccountSql('la.id')}`,
    )
    .bind(liffId)
    .first<{ id: string; login_channel_id: string | null }>();
  if (!a?.login_channel_id)
    return liffBookingJson(c, { success: false, error: 'not_found' }, 404);
  if (!(await isAccountFeatureEnabled(c.env.DB, a.id, 'restaurant_test')))
    return liffBookingJson(c, { success: false, error: 'not_found' }, 404);
  const verified: { sub?: string; aud?: string; exp?: number } = await timingSpan(c,'line_id_token',()=>verifyLineIdToken(auth.slice(7), a.login_channel_id!, { timeoutMs: 15000 })) ?? {};
  if (
    !verified.sub ||
    verified.aud !== a.login_channel_id ||
    !verified.exp ||
    verified.exp <= Date.now() / 1000
  )
    return liffBookingJson(c, { success: false, error: 'unauthorized' }, 401);
  const friend = await timingSpan(c,'friend_db',()=>dbFor(c.env)
    .prepare(
      'SELECT id,display_name,is_following FROM friends WHERE line_platform_user_id=? AND line_account_id=?',
    )
    .bind(verified.sub, a.id)
    .first<{ id: string; display_name: string; is_following: number }>());
  if (!friend || !friend.is_following)
    return liffBookingJson(c, { success: false, error: 'cannot_book' }, 403);
  return {
    accountId: a.id,
    uid: verified.sub,
    friendId: friend.id,
    friendName: friend.display_name || 'LINEのお客さま',
  };
}
