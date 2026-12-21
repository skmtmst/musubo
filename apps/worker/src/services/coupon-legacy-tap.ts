import type { Friend } from '@line-crm/db';
import type { Message } from '@line-crm/line-sdk';
import { liffActionUrl } from '@line-crm/shared';
import { ensureCouponReceipt } from './coupon-wallet.js';

const GUIDE = 'クーポンの画面を開いて、お店の方の前で使用済みにしてください';

/**
 * 以前のカードの「使う」が押されたとき。LINEの署名で本人のカードと分かるので、
 * 受け取りを1行残し、詳細を開くボタンを返す。使用済みにはしない。
 */
export async function legacyCouponTapReply(db: D1Database, friend: Pick<Friend, 'id' | 'line_account_id'>, accountId: string | null, assetId: string, now = new Date()): Promise<Message> {
  if (!accountId || friend.line_account_id !== accountId || !/^[A-Za-z0-9_-]{1,64}$/.test(assetId)) return { type: 'text', text: 'このクーポンは使えません' };
  const received = await ensureCouponReceipt(db, { accountId, friendId: friend.id, assetId, source: 'card', allowStopped: true }, now)
    || Boolean(await db.prepare('SELECT 1 FROM coupon_receipts WHERE line_account_id = ? AND friend_id = ? AND asset_id = ?').bind(accountId, friend.id, assetId).first());
  if (!received) return { type: 'text', text: 'このクーポンは使えません' };
  const account = await db.prepare('SELECT liff_id FROM line_accounts WHERE id = ?').bind(accountId).first<{ liff_id: string | null }>();
  if (!account?.liff_id) return { type: 'text', text: GUIDE };
  return {
    type: 'template', altText: GUIDE,
    template: { type: 'buttons', text: GUIDE, actions: [{ type: 'uri', label: 'クーポンを見る', uri: liffActionUrl({ kind: 'coupon', liffId: account.liff_id, couponId: assetId }) }] },
  } as Message;
}
