import { Hono, type MiddlewareHandler } from 'hono';
import { getBroadcastMessageAsset, jstNow, type BroadcastMessageAsset } from '@line-crm/db';
import { sqlIdSet } from '@line-crm/db/id-queries';
import { couponDate } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { requireRole } from '../middleware/role-guard.js';
import { canAccessAllLineAccounts } from '../services/account-access.js';

/** クーポンの数・使用の履歴・取り消し・公開の停止。作る・直す・公開は素材のAPIのまま。 */
export const couponRoutes = new Hono<Env>();
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const requireCoupon: MiddlewareHandler<Env, string, object> = async (c, next) => {
  const asset = await getBroadcastMessageAsset(c.env.DB, c.req.param('id') ?? '');
  if (!asset || asset.kind !== 'coupon' || !await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [asset.line_account_id])) {
    return c.json({ success: false, error: 'Not found' }, 404);
  }
  c.set('coupon' as never, asset as never);
  await next();
};
const couponOf = (c: { get(key: never): unknown }) => c.get('coupon' as never) as BroadcastMessageAsset;

// 一覧の「配った数」「使われた数」。見えるクーポンの分だけ返す。
couponRoutes.get('/api/coupons/stats', async (c) => {
  const ids = [...new Set((c.req.query('ids') ?? '').split(',').filter(id => ID.test(id)))].slice(0, 100);
  const data: Record<string, { receivedCount: number | null; usedCount: number; stoppedAt: string | null }> = {};
  const visible: string[] = [];
  for (const id of ids) {
    const asset = await getBroadcastMessageAsset(c.env.DB, id);
    if (asset && asset.kind === 'coupon' && await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [asset.line_account_id])) {
      visible.push(id);
      data[id] = { receivedCount: 0, usedCount: 0, stoppedAt: asset.coupon_stopped_at };
    }
  }
  if (visible.length) {
    const set = sqlIdSet(visible);
    const received = await c.env.DB.prepare(`SELECT asset_id, COUNT(*) AS n FROM coupon_receipts WHERE asset_id IN (${set.sql}) GROUP BY asset_id`).bind(...set.binds).all<{ asset_id: string; n: number }>();
    const used = await c.env.DB.prepare(`SELECT asset_id, COUNT(*) AS n FROM coupon_redemptions WHERE asset_id IN (${set.sql}) AND revoked_at IS NULL GROUP BY asset_id`).bind(...set.binds).all<{ asset_id: string; n: number }>();
    for (const row of received.results) data[row.asset_id].receivedCount = Number(row.n);
    for (const row of used.results) data[row.asset_id].usedCount = Number(row.n);
    // 記録を始める前に配った分は数えられない。0 と見せない。
    for (const id of visible) if (data[id].receivedCount === 0 && data[id].usedCount > 0) data[id].receivedCount = null;
  }
  return c.json({ success: true, data });
});

couponRoutes.get('/api/coupons/:id/redemptions', requireCoupon, async (c) => {
  const asset = couponOf(c);
  const offset = Math.max(0, Number.parseInt(c.req.query('offset') ?? '0', 10) || 0);
  const rows = await c.env.DB.prepare(`SELECT u.id, u.friend_id, u.used_at, u.revoked_at, f.display_name, f.picture_url
      FROM coupon_redemptions u LEFT JOIN friends f ON f.id = u.friend_id
      WHERE u.asset_id = ? AND u.line_account_id IS ? ORDER BY u.used_at DESC, u.id DESC LIMIT 21 OFFSET ?`)
    .bind(asset.id, asset.line_account_id, offset).all<{ id: string; friend_id: string; used_at: string; revoked_at: string | null; display_name: string | null; picture_url: string | null }>();
  const items = rows.results.slice(0, 20).map(row => ({
    id: row.id, friendId: row.friend_id, friendName: row.display_name ?? '', pictureUrl: row.picture_url ?? null,
    usedAt: row.used_at, revokedAt: row.revoked_at,
  }));
  return c.json({ success: true, data: { items, nextOffset: rows.results.length > 20 ? offset + 20 : null } });
});

// 記録は消さず、回数を数えるときだけ除く。使ったときに付けたタグ・スコアは戻さない。
couponRoutes.post('/api/coupons/:id/redemptions/:redemptionId/revoke', requireRole('owner', 'admin'), requireCoupon, async (c) => {
  const asset = couponOf(c);
  const redemptionId = c.req.param('redemptionId');
  const row = await c.env.DB.prepare('SELECT id, revoked_at, payload_snapshot FROM coupon_redemptions WHERE id = ? AND asset_id = ? AND line_account_id IS ?')
    .bind(redemptionId, asset.id, asset.line_account_id).first<{ id: string; revoked_at: string | null; payload_snapshot: string }>();
  if (!row) return c.json({ success: false, error: 'Not found' }, 404);
  if (!row.revoked_at) {
    await c.env.DB.prepare('UPDATE coupon_redemptions SET revoked_at = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL')
      .bind(jstNow(), c.get('staff').id, row.id).run();
  }
  let expired = false;
  try { expired = Date.now() >= couponDate(String((JSON.parse(row.payload_snapshot) as { endsAt?: unknown }).endsAt ?? '')); } catch { expired = false; }
  return c.json({ success: true, data: { id: row.id, expired } });
});

// 止めている間は新しく配れない。受け取り済みの人は期限まで使える。
couponRoutes.post('/api/coupons/:id/stop', requireRole('owner', 'admin'), requireCoupon, async (c) => {
  const asset = couponOf(c);
  if (asset.published_version < 1) return c.json({ success: false, error: '公開していないクーポンは止められません' }, 409);
  await c.env.DB.prepare('UPDATE broadcast_message_assets SET coupon_stopped_at = COALESCE(coupon_stopped_at, ?) WHERE id = ?').bind(jstNow(), asset.id).run();
  return c.json({ success: true, data: { stoppedAt: (await getBroadcastMessageAsset(c.env.DB, asset.id))?.coupon_stopped_at ?? null } });
});
couponRoutes.post('/api/coupons/:id/resume', requireRole('owner', 'admin'), requireCoupon, async (c) => {
  const asset = couponOf(c);
  await c.env.DB.prepare('UPDATE broadcast_message_assets SET coupon_stopped_at = NULL WHERE id = ?').bind(asset.id).run();
  return c.json({ success: true, data: { stoppedAt: null } });
});
