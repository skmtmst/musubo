import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { auditLog } from '../lib/audit-log.js';
import { dbFor } from '../services/db-router.js';
import { canTransitionOrder, nowSec, safeDeliveryError, type DeliveryAction, type DeliveryOrderStatus } from '../services/restaurant-delivery.js';
import { fail } from './restaurant-google.js';
import { ORDER_STATUS_LABELS, deliveryStore, dispatchFailure, isoOrNull, orderFor } from './restaurant-delivery-common.js';
import { advanceOrderStatement, pendingIsInProgress, pendingOrderDispatch, settleMarkStatement, usesOrderSendOnce } from './restaurant-delivery-order-send.js';

/** 操作ごとの行き先。送信の印に残した操作から、確かめた後の注文の状態を決める。 */
const ACTION_TARGETS: Partial<Record<DeliveryAction, { to: DeliveryOrderStatus; timeColumn: 'accepted_at' | 'ready_at' | 'handed_over_at' | 'canceled_at' }>> = {
  accept: { to: 'cooking', timeColumn: 'accepted_at' },
  reject: { to: 'rejected', timeColumn: 'canceled_at' },
  ready: { to: 'ready', timeColumn: 'ready_at' },
  handed_over: { to: 'handed_over', timeColumn: 'handed_over_at' },
  cancel: { to: 'canceled', timeColumn: 'canceled_at' },
};
const CANCEL_REASON_CODES = new Set(['out_of_stock', 'store_busy', 'equipment_trouble', 'customer_request', 'other']);

/**
 * 送信結果を確認できない注文を、人が相手の画面で確かめた結果で動かす（外へは送らない）。
 * - applied（受け付けられていた）：注文を、その操作の後の状態へ進める
 * - not_applied（受け付けられていなかった）：送信の印を閉じ、もう一度押せるようにする
 * 送っている途中（印から30秒以内）と、版が違う注文は動かさない。
 */
export async function confirmOrderResult(c: Context<Env>) {
  const store = await deliveryStore(c);
  if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
  const body = await c.req.json<{ expectedVersion?: unknown; outcome?: unknown; reason_code?: unknown }>()
    .catch(() => ({} as { expectedVersion?: unknown; outcome?: unknown; reason_code?: unknown }));
  if (!Number.isSafeInteger(body.expectedVersion) || Number(body.expectedVersion) < 1) return fail(c, 400, '注文の版を確認してください');
  if (body.outcome !== 'applied' && body.outcome !== 'not_applied') {
    return fail(c, 400, '相手の画面で確かめた結果を選んでください', { code: 'OUTCOME_REQUIRED' });
  }
  const orderId = c.req.param('id');
  const order = orderId ? await orderFor(c, store, orderId) : null;
  if (!order) return fail(c, 404, 'この注文は見つかりません');
  const target = { id: order.id, kind: 'rt_delivery_order' };
  if (body.expectedVersion !== order.version) {
    return fail(c, 409, '注文が変わりました。画面を開き直してください', { code: 'STALE_ORDER', order: { id: order.id, status: order.status, version: order.version } });
  }
  if (!usesOrderSendOnce(order.service)) return dispatchFailure(c, { ok: false, error: safeDeliveryError('delivery_action_unsupported'), nextAttemptAt: null });

  const db = dbFor(c.env, store.id);
  const now = nowSec();
  const pending = await pendingOrderDispatch(db, store.id, order.id);
  if (!pending) return fail(c, 409, 'この注文に、確かめる送信はありません。画面を開き直してください', { code: 'NOTHING_TO_CONFIRM' });
  if (pendingIsInProgress(pending, now)) return dispatchFailure(c, { ok: false, error: safeDeliveryError('delivery_order_in_progress'), nextAttemptAt: null });
  const mark = { id: pending.id, version: pending.version };
  const applied = body.outcome === 'applied';
  const errorCode = applied ? 'delivery_confirmed_applied' : 'delivery_confirmed_not_applied';
  const settleStatus = applied ? 'succeeded' : 'failed';

  // 進める先。相手が受け付けていて、注文がまだその手前にいる時だけ注文を進める。
  // 注文がほかの道で先へ進んだ・取り消された後は、事実（受け付けられていた）を記録して印だけ閉じ、注文は巻き戻さない。
  const next = applied ? ACTION_TARGETS[pending.action] : undefined;
  const advance = next !== undefined && canTransitionOrder(order.status, next.to);
  let cancel: { reasonCode: string; canceledBy: 'store' } | undefined;
  if (advance && pending.action === 'cancel') {
    if (typeof body.reason_code !== 'string' || !CANCEL_REASON_CODES.has(body.reason_code)) {
      return fail(c, 400, 'キャンセルの理由を選んでください', { code: 'REASON_REQUIRED' });
    }
    cancel = { reasonCode: body.reason_code, canceledBy: 'store' };
  }

  // 1文目：注文を進める（または、注文の版がそのままかを確かめて）印を閉じる。2文目以降は1文目が書けた時だけ動く。
  const first: D1PreparedStatement[] = advance && next
    ? [
        advanceOrderStatement(db, { order, to: next.to, timeColumn: next.timeColumn, cancel, now }, store.id, mark),
        settleMarkStatement(db, mark, { status: settleStatus, errorCode, now, afterOrderUpdate: true }),
      ]
    : [db.prepare(`UPDATE rt_delivery_dispatches
          SET status = ?, error_code = ?, next_attempt_at = NULL,
              attempts = CASE WHEN attempts < 1 THEN 1 ELSE attempts END,
              completed_at = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND status = 'pending' AND version = ?
          AND EXISTS (SELECT 1 FROM rt_delivery_orders WHERE id = ? AND store_id = ? AND version = ?)`)
        .bind(settleStatus, errorCode, now, now, mark.id, mark.version, order.id, store.id, order.version)];
  // 同じ注文に前から残っている印（この仕組みより前の残骸など）も、人の確かめた結果で一緒に閉じる。
  const rest = db.prepare(`UPDATE rt_delivery_dispatches
      SET status = ?, error_code = ?, next_attempt_at = NULL,
          completed_at = ?, version = version + 1, updated_at = ?
    WHERE store_id = ? AND target_kind = 'order' AND target_id = ? AND status = 'pending' AND id <> ?
      AND changes() >= 1`)
    .bind(settleStatus, errorCode, now, now, store.id, order.id, mark.id);
  const results = await db.batch([...first, rest]);
  const written = results.slice(0, first.length).every((r) => Number(r?.meta?.changes ?? 0) === 1);
  if (!written) return fail(c, 409, 'ほかの端末がこの注文を進めました。画面を開き直してください', { code: 'STALE_ORDER' });

  const status = advance && next ? next.to : order.status;
  // 誰が・いつは監査の記録そのものに残る。ここでは確かめた結果と操作だけを足す（お客さまの情報は入れない）。
  auditLog(c, 'restaurant.delivery.order.confirm_result', target, {
    result: 'success',
    lineAccountId: order.account_id,
    after: { outcome: body.outcome, action: pending.action, orderChanged: advance, confirmedAt: isoOrNull(now) },
  });
  return c.json({
    success: true,
    orderChanged: advance,
    order: { id: order.id, status, statusLabel: ORDER_STATUS_LABELS[status], updatedAt: advance ? isoOrNull(now) : null },
  });
}
