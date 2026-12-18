import { liffBookingJson } from './liff-booking-response.js';
import { tracedFetch as fetch } from '@line-crm/shared/server';
import { type Context } from 'hono';
import type { Env } from '../worker-env.js';
import { activeTenantLineAccountSql } from '@line-crm/db';
import { dbFor } from '../services/db-router.js';
import { isAccountFeatureEnabled } from '@line-crm/db';

/**
 * 予約画面は1回の操作で空きを何日分も読むので、そのたびに LINE へ本人確認を問い合わせると遅い。
 * 確かめ済みの ID トークンは、有効期限までこの Worker の中だけで覚えておく（トークンそのものは持たず、ハッシュで引く）。
 * 期限の確認と、友だちかどうかの確認は毎回する。
 */
const VERIFIED_TOKEN_LIMIT = 500;
const VERIFIED_TOKEN_MAX_SECONDS = 10 * 60;
const verifiedTokens = new Map<string, { sub: string; aud: string; exp: number }>();

async function verifiedTokenKey(token: string, channelId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${channelId}\n${token}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function rememberVerifiedToken(key: string, value: { sub: string; aud: string; exp: number }): void {
  if (verifiedTokens.size >= VERIFIED_TOKEN_LIMIT) {
    const oldest = verifiedTokens.keys().next().value;
    if (oldest !== undefined) verifiedTokens.delete(oldest);
  }
  verifiedTokens.set(key, { ...value, exp: Math.min(value.exp, Math.floor(Date.now() / 1000) + VERIFIED_TOKEN_MAX_SECONDS) });
}

/** テスト用：覚えた本人確認を消す。 */
export function resetVerifiedTokensForTest(): void {
  verifiedTokens.clear();
}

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
  let verified: { sub?: string; aud?: string; exp?: number };
  const token = auth.slice(7);
  const cacheKey = await verifiedTokenKey(token, a.login_channel_id);
  const cached = verifiedTokens.get(cacheKey);
  if (cached && cached.exp > Date.now() / 1000) {
    verified = cached;
  } else {
    try {
      const r = await fetch('https://api.line.me/oauth2/v2.1/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          id_token: token,
          client_id: a.login_channel_id,
        }),
        signal: AbortSignal.timeout(15000),
        // workerdはerrorを受け付けない。転送は追わず、下のr.okで拒否する。
        redirect: 'manual',
      });
      if (!r.ok) return liffBookingJson(c, { success: false, error: 'unauthorized' }, 401);
      verified = await r.json();
    } catch {
      return liffBookingJson(c, { success: false, error: 'unauthorized' }, 401);
    }
    if (verified.sub && verified.aud === a.login_channel_id && verified.exp && verified.exp > Date.now() / 1000)
      rememberVerifiedToken(cacheKey, { sub: verified.sub, aud: verified.aud, exp: verified.exp });
  }
  if (
    !verified.sub ||
    verified.aud !== a.login_channel_id ||
    !verified.exp ||
    verified.exp <= Date.now() / 1000
  )
    return liffBookingJson(c, { success: false, error: 'unauthorized' }, 401);
  const friend = await dbFor(c.env)
    .prepare(
      'SELECT id,display_name,is_following FROM friends WHERE line_platform_user_id=? AND line_account_id=?',
    )
    .bind(verified.sub, a.id)
    .first<{ id: string; display_name: string; is_following: number }>();
  if (!friend || !friend.is_following)
    return liffBookingJson(c, { success: false, error: 'cannot_book' }, 403);
  return {
    accountId: a.id,
    uid: verified.sub,
    friendId: friend.id,
    friendName: friend.display_name || 'LINEのお客さま',
  };
}
