import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { auditLog } from '../lib/audit-log.js';
import { dbFor } from '../services/db-router.js';
import { canTransitionOrder, nowSec, safeDeliveryError, type DeliveryAction, type DeliveryOrderStatus } from '../services/restaurant-delivery.js';
import { acquireOrderMutationLease, releaseOrderMutationLease } from '../features/uber-delivery/order-dispatch-retry.js';
import { fail } from './restaurant-google.js';
import { ORDER_STATUS_LABELS, deliveryStore, dispatchFailure, isoOrNull, orderFor } from './restaurant-delivery-common.js';
import { advanceOrderStatement, pendingIsInProgress, pendingOrderDispatch, usesOrderSendOnce } from './restaurant-delivery-order-send.js';
import type { DeliveryOrderRow } from './restaurant-delivery-types.js';

/** 操作ごとの行き先。送信の印に残した操作から、確かめた後の注文の状態を決める。 */
const ACTION_TARGETS: Partial<Record<DeliveryAction, { to: DeliveryOrderStatus; timeColumn: 'accepted_at' | 'ready_at' | 'handed_over_at' | 'canceled_at' }>> = {
  accept: { to: 'cooking', timeColumn: 'accepted_at' },
  reject: { to: 'rejected', timeColumn: 'canceled_at' },
  ready: { to: 'ready', timeColumn: 'ready_at' },
  handed_over: { to: 'handed_over', timeColumn: 'handed_over_at' },
  cancel: { to: 'canceled', timeColumn: 'canceled_at' },
};
const CANCEL_REASON_CODES = new Set(['out_of_stock', 'store_busy', 'equipment_trouble', 'customer_request', 'other']);
type ConfirmBody = { expectedVersion?: unknown; outcome?: unknown; reason_code?: unknown };

/**
 * 送信結果を確認できない注文を、人が相手の画面で確かめた結果で動かす（外へは送らない）。
 * 出前館・ロケットナウ・Uber Eats で同じ。
 * - applied（受け付けられていた）：注文を、その操作の後の状態へ進める
 * - not_applied（受け付けられていなかった）：送信の印を閉じ、注文の版を1つ進めて、もう一度押せるようにする
 *   （Uber は送信の予約を注文の版ごとに1つしか作らないので、版を進めないと押し直せない。ほかも同じにそろえる）
 * 送っている途中・版が違う・相手から取り消しが届いた注文は動かさない。
 */
export async function confirmOrderResult(c: Context<Env>) {
  const store = await deliveryStore(c);
  if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
  const body = await c.req.json<ConfirmBody>().catch(() => ({} as ConfirmBody));
  if (!Number.isSafeInteger(body.expectedVersion) || Number(body.expectedVersion) < 1) return fail(c, 400, '注文の版を確認してください');
  if (body.outcome !== 'applied' && body.outcome !== 'not_applied') {
    return fail(c, 400, '相手の画面で確かめた結果を選んでください', { code: 'OUTCOME_REQUIRED' });
  }
  const orderId = c.req.param('id');
  const order = orderId ? await orderFor(c, store, orderId) : null;
  if (!order) return fail(c, 404, 'この注文は見つかりません');
  if (body.expectedVersion !== order.version) {
    return fail(c, 409, '注文が変わりました。画面を開き直してください', { code: 'STALE_ORDER', order: { id: order.id, status: order.status, version: order.version } });
  }
  const uber = order.service === 'ubereats';
  if (!uber && !usesOrderSendOnce(order.service)) return dispatchFailure(c, { ok: false, error: safeDeliveryError('delivery_action_unsupported'), nextAttemptAt: null });

  const db = dbFor(c.env, store.id);
  const now = nowSec();
  // Uber は送信と通知の取り込みが注文ごとの鍵を持つ。同じ鍵を取れた時だけ記録し、送信中・取り込み中とぶつけない。
  const lease = uber ? await acquireOrderMutationLease(db, order.external_order_id, now).catch(() => null) : null;
  if (uber && !lease) return dispatchFailure(c, { ok: false, error: safeDeliveryError('delivery_order_in_progress'), nextAttemptAt: null });
  try {
    return await record(c, db, store.id, order, body, now);
  } finally {
    if (lease) await releaseOrderMutationLease(db, lease).catch(() => {});
  }
}

async function record(c: Context<Env>, db: D1Database, storeId: string, order: DeliveryOrderRow, body: ConfirmBody, now: number) {
  const pending = await pendingOrderDispatch(db, storeId, order.id);
  if (!pending) return fail(c, 409, 'この注文に、確かめる送信はありません。画面を開き直してください', { code: 'NOTHING_TO_CONFIRM' });
  if (order.service !== 'ubereats' && pendingIsInProgress(pending, now)) {
    return dispatchFailure(c, { ok: false, error: safeDeliveryError('delivery_order_in_progress'), nextAttemptAt: null });
  }
  const stale = () => fail(c, 409, 'ほかの端末がこの注文を進めました。画面を開き直してください', { code: 'STALE_ORDER' });
  const done = (status: DeliveryOrderStatus) => {
    auditLog(c, 'restaurant.delivery.order.confirm_result', { id: order.id, kind: 'rt_delivery_order' }, { result: 'success', lineAccountId: order.account_id });
    return c.json({ success: true, order: { id: order.id, status, statusLabel: ORDER_STATUS_LABELS[status], version: order.version + 1, updatedAt: isoOrNull(now) } });
  };
  // 印は読んだ時のまま（同じ更新時刻）の時だけ書く。2人が同時に記録しても1人だけ通す。
  const sameMark = `id = ? AND status = 'pending' AND updated_at = ?`;

  if (body.outcome === 'not_applied') {
    const [closed, bumped] = await db.batch([
      db.prepare(`UPDATE rt_delivery_dispatches
          SET status = 'failed', error_code = 'delivery_confirmed_not_applied', next_attempt_at = NULL,
              completed_at = ?, version = version + 1, updated_at = ?
        WHERE ${sameMark}
          AND EXISTS (SELECT 1 FROM rt_delivery_orders WHERE id = ? AND store_id = ? AND version = ?)`)
        .bind(now, now, pending.id, pending.updated_at, order.id, storeId, order.version),
      db.prepare(`UPDATE rt_delivery_orders SET version = version + 1, updated_at = ?
        WHERE id = ? AND store_id = ? AND version = ? AND changes() = 1`)
        .bind(now, order.id, storeId, order.version),
    ]);
    if (Number(closed?.meta?.changes ?? 0) !== 1 || Number(bumped?.meta?.changes ?? 0) !== 1) return stale();
    return done(order.status);
  }

  const next = ACTION_TARGETS[pending.action];
  if (!next) return dispatchFailure(c, { ok: false, error: safeDeliveryError('delivery_action_unsupported'), nextAttemptAt: null });
  if (!canTransitionOrder(order.status, next.to)) {
    return fail(c, 409, `この注文は${ORDER_STATUS_LABELS[order.status]}のため、この操作はできません`, { code: 'INVALID_STATUS', status: order.status });
  }
  if (order.service === 'ubereats' && await uberCancellationArrived(db, order)) {
    return fail(c, 409, 'Uber Eats から取り消しが届いています。画面を開き直してください', { code: 'INVALID_STATUS', status: order.status });
  }
  let cancel: { reasonCode: string; canceledBy: 'store' } | undefined;
  if (pending.action === 'cancel') {
    if (typeof body.reason_code !== 'string' || !CANCEL_REASON_CODES.has(body.reason_code)) {
      return fail(c, 400, 'キャンセルの理由を選んでください', { code: 'REASON_REQUIRED' });
    }
    cancel = { reasonCode: body.reason_code, canceledBy: 'store' };
  }
  const [advanced, settled] = await db.batch([
    advanceOrderStatement(db, { order, to: next.to, timeColumn: next.timeColumn, cancel, now }, storeId, pending.id),
    db.prepare(`UPDATE rt_delivery_dispatches
        SET status = 'succeeded', error_code = 'delivery_confirmed_applied', next_attempt_at = NULL,
            completed_at = ?, version = version + 1, updated_at = ?
      WHERE ${sameMark} AND changes() = 1`)
      .bind(now, now, pending.id, pending.updated_at),
  ]);
  if (Number(advanced?.meta?.changes ?? 0) !== 1 || Number(settled?.meta?.changes ?? 0) !== 1) return stale();
  return done(next.to);
}

/** Uber から取り消し・失敗の通知が届いているか（注文の状態へ反映される前でも見る）。 */
async function uberCancellationArrived(db: D1Database, order: DeliveryOrderRow): Promise<boolean> {
  const row = await db.prepare(`SELECT 1 FROM rt_delivery_events
      WHERE account_id = ? AND service = 'ubereats' AND external_order_id = ?
        AND event_type IN ('orders.cancel', 'orders.failure') LIMIT 1`)
    .bind(order.account_id, order.external_order_id).first();
  return row !== null;
}
