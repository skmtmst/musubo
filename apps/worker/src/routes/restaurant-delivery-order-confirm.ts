import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { auditLog } from '../lib/audit-log.js';
import { dbFor } from '../services/db-router.js';
import { canTransitionOrder, nowSec, safeDeliveryError, type DeliveryAction, type DeliveryOrderStatus } from '../services/restaurant-delivery.js';
import { acquireOrderMutationLease, releaseOrderMutationLease } from '../features/uber-delivery/order-dispatch-retry.js';
import { fail } from './restaurant-google.js';
import { ORDER_STATUS_LABELS, deliveryStore, dispatchFailure, isoOrNull, orderFor } from './restaurant-delivery-common.js';
import { advanceOrderStatement, pendingIsInProgress, pendingOrderDispatch, settleMarkStatement, usesOrderSendOnce } from './restaurant-delivery-order-send.js';
import type { DeliveryOrderRow } from './restaurant-delivery-types.js';
import { pendingResultsFor, type PendingResult } from '../services/restaurant-delivery-unconfirmed.js';

/** 操作ごとの行き先。送信の印に残した操作から、確かめた後の注文の状態を決める。 */
const ACTION_TARGETS: Partial<Record<DeliveryAction, { to: DeliveryOrderStatus; timeColumn: 'accepted_at' | 'ready_at' | 'handed_over_at' | 'canceled_at' }>> = {
  accept: { to: 'cooking', timeColumn: 'accepted_at' },
  reject: { to: 'rejected', timeColumn: 'canceled_at' },
  ready: { to: 'ready', timeColumn: 'ready_at' },
  handed_over: { to: 'handed_over', timeColumn: 'handed_over_at' },
  cancel: { to: 'canceled', timeColumn: 'canceled_at' },
};
const CANCEL_REASON_CODES = new Set(['out_of_stock', 'store_busy', 'equipment_trouble', 'customer_request', 'other']);

interface ConfirmBody { expectedVersion?: unknown; expectedPendingId?: unknown; outcome?: unknown; reason_code?: unknown }

/**
 * 送信結果を確認できない注文を、人が相手の画面で確かめた結果で動かす（外へは送らない）。
 * 出前館・ロケットナウ・Uber Eats で同じ。
 * - applied（受け付けられていた）：注文を、その操作の後の状態へ進める
 * - not_applied（受け付けられていなかった）：送信の印を閉じ、注文の版を1つ進めて、もう一度押せるようにする
 *   （Uber は送信の予約を注文の版ごとに1つしか作らないので、版を進めないと押し直せない。ほかも同じにそろえる）
 * 送っている途中（出前館・ロケットナウは印から60秒以内、Uber は注文ごとの鍵が生きている間）と、版が違う注文は動かさない。
 */
export async function confirmOrderResult(c: Context<Env>) {
  const store = await deliveryStore(c);
  if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
  const body = await c.req.json<ConfirmBody>().catch(() => ({} as ConfirmBody));
  if (!Number.isSafeInteger(body.expectedVersion) || Number(body.expectedVersion) < 1) return fail(c, 400, '注文の版を確認してください');
  // 画面が見ていた送信の印（一覧・詳細の pendingResult.id）。別の印に記録が付かないよう必ず受け取る。
  if (typeof body.expectedPendingId !== 'string' || body.expectedPendingId.length === 0) {
    return fail(c, 400, '確かめる送信を選び直してください。画面を開き直してください', { code: 'PENDING_ID_REQUIRED' });
  }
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
  const uber = order.service === 'ubereats';
  if (!uber && !usesOrderSendOnce(order.service)) return dispatchFailure(c, { ok: false, error: safeDeliveryError('delivery_action_unsupported'), nextAttemptAt: null });

  const db = dbFor(c.env, store.id);
  const now = nowSec();
  // Uber は送信と通知の取り込みが注文ごとの鍵を持つ。同じ鍵を取れた時だけ記録し、送信中・取り込み中とぶつけない。
  const lease = uber ? await acquireOrderMutationLease(db, order.external_order_id, now).catch(() => null) : null;
  if (uber && !lease) return dispatchFailure(c, { ok: false, error: safeDeliveryError('delivery_order_in_progress'), nextAttemptAt: null });
  try {
    return await record(c, db, store, order, target, body, now);
  } finally {
    if (lease) await releaseOrderMutationLease(db, lease).catch(() => {});
  }
}

async function record(
  c: Context<Env>,
  db: D1Database,
  store: { id: string },
  order: DeliveryOrderRow,
  target: { id: string; kind: string },
  body: ConfirmBody,
  now: number,
) {
  const pending = await pendingOrderDispatch(db, store.id, order.id);
  if (!pending) return fail(c, 409, 'この注文に、確かめる送信はありません。画面を開き直してください', { code: 'NOTHING_TO_CONFIRM' });
  // 画面を開いた後に別の送信が始まっていたら、人が確かめたのはその送信ではない。何も書かずに返す。
  if (pending.id !== body.expectedPendingId) {
    return fail(c, 409, '確かめる送信が変わりました。画面を開き直してください', { code: 'STALE_PENDING' });
  }
  if (order.service !== 'ubereats' && pendingIsInProgress(pending, now)) {
    return dispatchFailure(c, { ok: false, error: safeDeliveryError('delivery_order_in_progress'), nextAttemptAt: null });
  }
  const mark = { id: pending.id, version: pending.version };
  const applied = body.outcome === 'applied';
  const errorCode = applied ? 'delivery_confirmed_applied' : 'delivery_confirmed_not_applied';
  const settleStatus = applied ? 'succeeded' : 'failed';

  // 進める先。相手が受け付けていて、注文がまだその手前にいる時だけ注文を進める。
  // 注文がほかの道で先へ進んだ・取り消された後は、事実（受け付けられていた）を記録して印だけ閉じ、注文は巻き戻さない。
  const next = applied ? ACTION_TARGETS[pending.action] : undefined;
  // Uber から取り消し・失敗の通知が届いていれば、注文の状態へ反映される前でも進めない。
  const advance = next !== undefined && canTransitionOrder(order.status, next.to)
    && !(order.service === 'ubereats' && await uberCancellationArrived(db, order));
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
  // 同じ注文に前から残っている印（この仕組みより前の残骸など）の扱い。
  // - 通っていた：注文の状態はこの結果で決まる。同じ操作の印は同じ結果、別の操作の印は「後の結果で決まった」として閉じる
  //   （別の操作が通っていなかったとは書かない）。
  // - 通っていなかった：同じ操作の印だけを閉じる。別の操作の印は結果不明のまま残し、次にその操作を確かめてもらう
  //   （残っている間は押し直しも止まる）。
  const rest = applied
    ? db.prepare(`UPDATE rt_delivery_dispatches
          SET status = 'succeeded', error_code = CASE WHEN action = ? THEN ? ELSE 'delivery_confirmed_superseded' END,
              next_attempt_at = NULL, completed_at = ?, version = version + 1, updated_at = ?
        WHERE store_id = ? AND target_kind = 'order' AND target_id = ? AND status = 'pending' AND id <> ?
          AND changes() >= 1`)
      .bind(pending.action, errorCode, now, now, store.id, order.id, mark.id)
    : db.prepare(`UPDATE rt_delivery_dispatches
          SET status = 'failed', error_code = ?, next_attempt_at = NULL,
              completed_at = ?, version = version + 1, updated_at = ?
        WHERE store_id = ? AND target_kind = 'order' AND target_id = ? AND status = 'pending' AND id <> ?
          AND action = ? AND changes() >= 1`)
      .bind(errorCode, now, now, store.id, order.id, mark.id, pending.action);
  // 受け付けられていなかった時は、注文の版を1つ進めて押し直せるようにする（状態はそのまま）。
  const bump = applied ? [] : [db.prepare(`UPDATE rt_delivery_orders SET version = version + 1, updated_at = ?
      WHERE id = ? AND store_id = ? AND version = ? AND changes() = 1`)
    .bind(now, order.id, store.id, order.version)];
  const must = [...first, ...bump];
  const results = await db.batch([...must, rest]);
  const written = results.slice(0, must.length).every((r) => Number(r?.meta?.changes ?? 0) === 1);
  if (!written) return fail(c, 409, 'ほかの端末がこの注文を進めました。画面を開き直してください', { code: 'STALE_ORDER' });

  const status = advance && next ? next.to : order.status;
  const changed = advance || !applied;
  // まだ確かめていない印（別の操作の結果不明）が残っていれば返す。画面は続けてそれを確かめてもらう。
  // 通っていた時は同じ batch で全部閉じたので null。読み直しに失敗した時は「無い」と言えないので項目ごと返さない。
  let remaining: { pendingResult: PendingResult | null } | Record<string, never> = { pendingResult: null };
  if (!applied) {
    const found = await pendingResultsFor(db, store.id, [order.id], now).catch(() => null);
    remaining = found ? { pendingResult: found.get(order.id) ?? null } : {};
  }
  // 誰が・いつは監査の記録そのものに残る。ここでは確かめた結果と操作だけを足す（お客さまの情報は入れない）。
  auditLog(c, 'restaurant.delivery.order.confirm_result', target, {
    result: 'success',
    lineAccountId: order.account_id,
    after: { outcome: body.outcome, action: pending.action, orderChanged: advance, confirmedAt: isoOrNull(now) },
  });
  return c.json({
    success: true,
    orderChanged: advance,
    order: {
      id: order.id,
      status,
      statusLabel: ORDER_STATUS_LABELS[status],
      version: changed ? order.version + 1 : order.version,
      updatedAt: changed ? isoOrNull(now) : null,
    },
    ...remaining,
  });
}

/** Uber から取り消し・失敗の通知が届いているか（注文の状態へ反映される前でも見る）。 */
async function uberCancellationArrived(db: D1Database, order: DeliveryOrderRow): Promise<boolean> {
  const row = await db.prepare(`SELECT 1 FROM rt_delivery_events
      WHERE account_id = ? AND service = 'ubereats' AND external_order_id = ?
        AND event_type IN ('orders.cancel', 'orders.failure') LIMIT 1`)
    .bind(order.account_id, order.external_order_id).first();
  return row !== null;
}
