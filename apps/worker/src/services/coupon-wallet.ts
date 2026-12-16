import { getBroadcastMessageAsset, toJstString, type Friend } from '@line-crm/db';
import { couponDate, couponPayloadError, couponPresentation, type CustomerCoupon, type CustomerCouponState } from '@line-crm/shared';

/** お客さまが受け取ったクーポン1枚。中身は受け取った時点の写し。 */
export interface CouponReceipt {
  id: string;
  line_account_id: string;
  asset_id: string;
  friend_id: string;
  source: string;
  asset_name: string;
  payload_snapshot: string;
  received_at: string;
}

export type CouponWalletState = CustomerCouponState;
export type CouponWalletItem = CustomerCoupon;

type Payload = Record<string, unknown>;
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const DAY = 86_400_000, JST = 9 * 3_600_000;
const jstDay = (ms: number) => Math.floor((ms + JST) / DAY);

function maxUses(payload: Payload): number | null {
  if (payload.maxUsesPerFriend != null) return Number(payload.maxUsesPerFriend);
  return payload.oncePerFriend === false ? null : 1;
}

function item(row: CouponReceipt & { used_count: number; last_used_at: string | null }, now: Date): CouponWalletItem | null {
  let payload: Payload;
  try { payload = JSON.parse(row.payload_snapshot) as Payload; } catch { return null; }
  if (couponPayloadError(payload)) return null;
  const from = couponDate(text(payload.startsAt)), until = couponDate(text(payload.endsAt));
  const max = maxUses(payload), used = Number(row.used_count ?? 0);
  const state: CouponWalletState = max !== null && used >= max ? 'used'
    : now.getTime() >= until ? 'expired' : now.getTime() < from ? 'upcoming' : 'usable';
  const view = couponPresentation(payload, row.asset_name);
  const from9 = /^(\d{4})-(\d{2})-(\d{2})/.exec(text(payload.startsAt));
  return {
    id: row.asset_id, receiptId: row.id, state,
    title: view.title, kindLabel: view.kindLabel, countLabel: view.countLabel, benefit: view.benefit, beforePrice: view.beforePrice,
    conditions: view.conditions, code: view.code, instructions: view.instructions, imageUrl: text(payload.imageUrl),
    periodShort: view.periodShort, periodLong: view.periodLong,
    startShort: from9 ? `${Number(from9[2])}/${Number(from9[3])}` : text(payload.startsAt),
    // 終了の時刻ちょうど（0:00 など）は、その前の日までとして数える。
    daysLeft: jstDay(until - 1) - jstDay(now.getTime()),
    usedCount: used, remainingUses: max === null ? null : Math.max(0, max - used),
    lastUsedAt: row.last_used_at ?? null, receivedAt: row.received_at,
  };
}

const WALLET_SQL = `SELECT r.*,
    (SELECT COUNT(*) FROM coupon_redemptions u WHERE u.asset_id = r.asset_id AND u.friend_id = r.friend_id AND u.revoked_at IS NULL) AS used_count,
    (SELECT MAX(u.used_at) FROM coupon_redemptions u WHERE u.asset_id = r.asset_id AND u.friend_id = r.friend_id AND u.revoked_at IS NULL) AS last_used_at
  FROM coupon_receipts r
  JOIN broadcast_message_assets a ON a.id = r.asset_id AND a.kind = 'coupon' AND a.line_account_id = r.line_account_id AND a.published_version >= 1
  WHERE r.line_account_id = ? AND r.friend_id = ?`;

/** 本人確認済みの友だちの分だけ。削除したクーポンは出さない。止めたクーポンは期限まで出す。 */
export async function listFriendCoupons(db: D1Database, friend: Pick<Friend, 'id' | 'line_account_id'>, accountId: string, now = new Date()) {
  if (friend.line_account_id !== accountId) return { usable: [], past: [] };
  const rows = await db.prepare(WALLET_SQL).bind(accountId, friend.id).all<CouponReceipt & { used_count: number; last_used_at: string | null }>();
  const items = rows.results.map(row => item(row, now)).filter((value): value is CouponWalletItem => value !== null);
  const end = (value: CouponWalletItem) => value.daysLeft;
  const usable = items.filter(value => value.state === 'usable' || value.state === 'upcoming')
    .sort((a, b) => Number(a.state === 'upcoming') - Number(b.state === 'upcoming') || end(a) - end(b) || a.title.localeCompare(b.title, 'ja'));
  const past = items.filter(value => value.state === 'used' || value.state === 'expired')
    .sort((a, b) => (b.lastUsedAt ?? b.receivedAt).localeCompare(a.lastUsedAt ?? a.receivedAt));
  return { usable, past };
}

/** 受け取りを1行だけ作る。公開中・同じアカウント・止めていない・期限内のクーポンだけ。 */
export async function ensureCouponReceipt(db: D1Database, input: { accountId: string; friendId: string; assetId: string; source: string; allowStopped?: boolean }, now = new Date()): Promise<boolean> {
  const asset = await getBroadcastMessageAsset(db, input.assetId);
  if (!asset || asset.kind !== 'coupon' || asset.published_version < 1 || asset.line_account_id !== input.accountId) return false;
  if (asset.coupon_stopped_at && !input.allowStopped) return false;
  try {
    const payload = JSON.parse(asset.payload_json) as Payload;
    if (couponPayloadError(payload) || now.getTime() >= couponDate(text(payload.endsAt))) return false;
  } catch { return false; }
  const timestamp = toJstString(now);
  await db.prepare(`INSERT OR IGNORE INTO coupon_receipts
      (id, line_account_id, asset_id, friend_id, source, asset_name, payload_snapshot, created_at, received_at)
    SELECT ?, a.line_account_id, a.id, f.id, ?, a.name, a.payload_json, ?, ?
    FROM broadcast_message_assets a JOIN friends f ON f.id = ? AND f.line_account_id = a.line_account_id
    WHERE a.id = ? AND a.line_account_id = ? AND a.kind = 'coupon' AND a.published_version = ? AND a.payload_json = ?`)
    .bind(crypto.randomUUID(), input.source, timestamp, timestamp, input.friendId, asset.id, input.accountId, asset.published_version, asset.payload_json).run();
  return true;
}

/**
 * 詳細。受け取りの記録が無いときは、トークのカードから開いた人として1行作る
 * （送達が分からなかった人・記録を始める前に届いた人のため。QRの受け取りと同じ考え方）。
 */
export async function getFriendCoupon(db: D1Database, friend: Pick<Friend, 'id' | 'line_account_id'>, accountId: string, assetId: string, now = new Date()): Promise<CouponWalletItem | null> {
  if (friend.line_account_id !== accountId) return null;
  const read = () => db.prepare(`${WALLET_SQL} AND r.asset_id = ?`).bind(accountId, friend.id, assetId)
    .first<CouponReceipt & { used_count: number; last_used_at: string | null }>();
  let row = await read();
  if (!row && await ensureCouponReceipt(db, { accountId, friendId: friend.id, assetId, source: 'card' }, now)) row = await read();
  return row ? item(row, now) : null;
}

export async function countUsableCoupons(db: D1Database, friend: Pick<Friend, 'id' | 'line_account_id'>, accountId: string, now = new Date()): Promise<number> {
  return (await listFriendCoupons(db, friend, accountId, now)).usable.filter(value => value.state === 'usable').length;
}

export async function couponReceiptFor(db: D1Database, accountId: string, friendId: string, assetId: string): Promise<CouponReceipt | null> {
  return db.prepare('SELECT * FROM coupon_receipts WHERE line_account_id = ? AND friend_id = ? AND asset_id = ?')
    .bind(accountId, friendId, assetId).first<CouponReceipt>();
}
