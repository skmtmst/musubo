import { Hono, type Context } from 'hono';
import { getFriendByLineUserIdForAccount } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { verifyCallerLineIdentity } from '../services/liff-auth.js';
import { redeemCoupon } from '../services/coupon-redemption.js';
import { countUsableCoupons, couponReceiptFor, getFriendCoupon, listFriendCoupons } from '../services/coupon-wallet.js';
import { stoppedLineAccountResponse } from './liff-definition.js';

/** お客さまのクーポン。LINEが確かめた本人の、その公式アカウントで受け取った分だけを扱う。 */
export const liffCouponRoutes = new Hono<Env>();
const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function caller(c: Context<Env>) {
  const identity = await verifyCallerLineIdentity(c.req.header('Authorization'), c.env);
  if (!identity) return { response: c.json({ success: false, error: 'Invalid ID token' }, 401) } as const;
  const stopped = await stoppedLineAccountResponse(c, identity.lineAccountId);
  if (stopped) return { response: stopped } as const;
  const friend = identity.lineAccountId ? await getFriendByLineUserIdForAccount(c.env.DB, identity.lineUserId, identity.lineAccountId) : null;
  if (!friend || friend.is_following !== 1 || !identity.lineAccountId) return { response: c.json({ success: false, error: 'Not found' }, 404) } as const;
  return { friend, accountId: identity.lineAccountId } as const;
}

liffCouponRoutes.get('/api/liff/coupons', async (c) => {
  const who = await caller(c);
  if ('response' in who) return who.response;
  return c.json({ success: true, data: await listFriendCoupons(c.env.DB, who.friend, who.accountId) });
});

// マイページの赤い丸。使えるクーポンの枚数だけを返す。
liffCouponRoutes.get('/api/liff/coupons/count', async (c) => {
  const who = await caller(c);
  if ('response' in who) return who.response;
  return c.json({ success: true, data: { usable: await countUsableCoupons(c.env.DB, who.friend, who.accountId) } });
});

liffCouponRoutes.get('/api/liff/coupons/:id', async (c) => {
  const who = await caller(c);
  if ('response' in who) return who.response;
  const id = c.req.param('id');
  const coupon = ID.test(id) ? await getFriendCoupon(c.env.DB, who.friend, who.accountId, id) : null;
  if (!coupon) return c.json({ success: false, error: 'このクーポンは使えません', code: 'COUPON_UNAVAILABLE' }, 404);
  return c.json({ success: true, data: coupon });
});

// 確認の窓のあとだけ呼ぶ。requestId で通信のやり直しも1回分にする。
liffCouponRoutes.post('/api/liff/coupons/:id/use', async (c) => {
  const who = await caller(c);
  if ('response' in who) return who.response;
  const id = c.req.param('id');
  const body = await c.req.json<{ requestId?: unknown }>().catch(() => ({} as { requestId?: unknown }));
  if (!ID.test(id) || typeof body.requestId !== 'string' || !ID.test(body.requestId)) {
    return c.json({ success: false, error: '操作の番号が正しくありません' }, 400);
  }
  const receipt = await couponReceiptFor(c.env.DB, who.accountId, who.friend.id, id);
  if (!receipt) return c.json({ success: false, error: 'このクーポンは使えません' }, 404);
  const now = new Date();
  const result = await redeemCoupon(c.env.DB, who.friend, who.accountId, id, `liff-coupon:${who.friend.id}:${body.requestId}`, now, undefined, {}, { couponReceiptId: receipt.id });
  if (!result.ok) return c.json({ success: false, error: result.message }, 409);
  const coupon = await getFriendCoupon(c.env.DB, who.friend, who.accountId, id, now);
  return c.json({ success: true, data: { message: result.message, replayed: result.replayed ?? false, usedAt: coupon?.lastUsedAt ?? null, coupon } });
});
