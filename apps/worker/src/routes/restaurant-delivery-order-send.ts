import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { dbFor } from '../services/db-router.js';
import {
  DELIVERY_SERVICE_LABELS,
  dispatchToDeliveryService,
  safeDeliveryError,
  type DeliveryAction,
  type DeliveryDispatchResult,
  type DeliveryOrderStatus,
  type DeliveryService,
  type SafeDeliveryError,
} from '../services/restaurant-delivery.js';
import type { DeliveryOrderRow } from './restaurant-delivery-types.js';
import type { StoreContext } from './restaurant-google.js';
import { closeDispatch } from './restaurant-delivery-common.js';

/**
 * 出前館・ロケットナウへの注文の操作を、1回だけ外へ出す。
 *
 * Uber の専用経路（features/uber-delivery/order-dispatch.ts）と同じ考え方にそろえる。
 * - 外へ出す前に、送信台帳へ「送信を始めた」印（status='pending'）を書く。書けた1人だけが送る。
 * - 時間切れ・通信失敗・相手の 5xx・408・途中で処理が切れた時は、印を残したまま「確認できない」にする。
 *   その注文は、普通の操作では二度と外へ出さない（版が変わっても出さない）。
 * - 相手がはっきり断った時と、外へ出す前に止めた時だけ、印を閉じて押し直せるようにする。
 * - 外で受け付けられた後、注文の更新と印の成功を同じ batch で書く。書けなければ「確認できない」で残す。
 * 「確認できない」の注文は、人が相手の画面で確かめた結果（confirmOrderResult）でだけ動かせる。
 */

/** 送信を始めた印。外への送信が返るまでの間だけ使う。 */
export const SEND_STARTED = 'delivery_send_started';
export const RESULT_UNKNOWN = 'delivery_result_unknown';
/** 送信を始めた印が、まだ送っている途中とみなす長さ（送信の時間切れ10秒＋余裕）。 */
export const IN_PROGRESS_SECONDS = 30;

export type OrderSendFailureKind = 'failed' | 'unknown' | 'in_progress' | 'conflict';

export type OrderSendResult =
  | { ok: true }
  | { ok: false; kind: OrderSendFailureKind; result: Extract<DeliveryDispatchResult, { ok: false }> };

export interface OrderSendInput {
  order: DeliveryOrderRow;
  action: DeliveryAction;
  to: DeliveryOrderStatus;
  timeColumn: 'accepted_at' | 'ready_at' | 'handed_over_at' | 'canceled_at' | null;
  cancel?: { reasonCode: string; canceledBy: 'store' };
  body?: Record<string, unknown>;
  now: number;
}

interface PendingRow {
  id: string;
  action: DeliveryAction;
  error_code: string | null;
  updated_at: number;
}

/** この経路で守る相手。Uber は専用経路、LINE の自社注文は外へ送らない。 */
export function usesOrderSendOnce(service: string): service is Exclude<DeliveryService, 'ubereats'> {
  return service === 'demaecan' || service === 'rocketnow';
}

export function resultUnknownError(service: DeliveryService): SafeDeliveryError {
  return {
    code: RESULT_UNKNOWN,
    message: `送信結果を確認できません。二重の操作を防ぐため、もう一度は送りません。${DELIVERY_SERVICE_LABELS[service]}側の画面で注文の状態を確かめてください。`,
    retryable: false,
  };
}

function failure(kind: OrderSendFailureKind, error: SafeDeliveryError): OrderSendResult {
  return { ok: false, kind, result: { ok: false, error, nextAttemptAt: null } };
}

/** その注文に残っている「送信を始めた」印。版をまたいで見る。 */
export async function pendingOrderDispatch(db: D1Database, storeId: string, orderId: string): Promise<PendingRow | null> {
  return db.prepare(`SELECT id, action, error_code, updated_at FROM rt_delivery_dispatches
      WHERE store_id = ? AND target_kind = 'order' AND target_id = ? AND status = 'pending'
      ORDER BY updated_at DESC, id DESC LIMIT 1`)
    .bind(storeId, orderId).first<PendingRow>();
}

/** 送っている途中か（印を書いてから時間切れまでの間）。 */
export function pendingIsInProgress(row: PendingRow, now: number): boolean {
  return row.error_code === SEND_STARTED && now - Number(row.updated_at) < IN_PROGRESS_SECONDS;
}

function blockedBy(row: PendingRow, service: DeliveryService, now: number): OrderSendResult {
  return pendingIsInProgress(row, now)
    ? failure('in_progress', safeDeliveryError('delivery_order_in_progress'))
    : failure('unknown', resultUnknownError(service));
}

/** 注文の状態を進める文。版・元の状態・送信の印がそろう時だけ書く。 */
export function advanceOrderStatement(
  db: D1Database,
  input: Pick<OrderSendInput, 'order' | 'to' | 'timeColumn' | 'cancel' | 'now'>,
  storeId: string,
  dispatchId: string,
): D1PreparedStatement {
  const sets = ['status = ?', 'updated_at = ?', 'version = version + 1'];
  const binds: unknown[] = [input.to, input.now];
  if (input.timeColumn) {
    sets.push(`${input.timeColumn} = ?`);
    binds.push(input.now);
  }
  if (input.cancel) {
    sets.push('cancel_reason_code = ?', 'canceled_by = ?');
    binds.push(input.cancel.reasonCode, input.cancel.canceledBy);
  }
  return db.prepare(`UPDATE rt_delivery_orders SET ${sets.join(', ')}
      WHERE id = ? AND store_id = ? AND status = ? AND version = ?
        AND EXISTS (SELECT 1 FROM rt_delivery_dispatches
          WHERE id = ? AND status = 'pending' AND target_kind = 'order' AND target_id = rt_delivery_orders.id)`)
    .bind(...binds, input.order.id, storeId, input.order.status, input.order.version, dispatchId);
}

/** 外へ出す。成功した時は注文も進めてある。 */
export async function sendOrderActionOnce(
  c: Context<Env>,
  store: StoreContext,
  input: OrderSendInput,
): Promise<OrderSendResult> {
  const db = dbFor(c.env, store.id);
  const service = input.order.service as DeliveryService;
  const existing = await pendingOrderDispatch(db, store.id, input.order.id);
  if (existing) return blockedBy(existing, service, input.now);

  // 送信を始めた印。注文の版と元の状態、ほかの印が無いことを同じ文で確かめ、書けた1人だけが送る。
  const dispatchId = crypto.randomUUID();
  const claimed = await db.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id,
       status, error_code, attempts, next_attempt_at, requested_at, completed_at, version, created_at, updated_at)
      SELECT ?, o.account_id, o.store_id, o.service, ?, 'order', o.id,
        'pending', ?, 1, NULL, ?, NULL, 1, ?, ?
        FROM rt_delivery_orders o
       WHERE o.id = ? AND o.store_id = ? AND o.status = ? AND o.version = ?
         AND NOT EXISTS (SELECT 1 FROM rt_delivery_dispatches d
           WHERE d.store_id = o.store_id AND d.target_kind = 'order' AND d.target_id = o.id AND d.status = 'pending')`)
    .bind(dispatchId, input.action, SEND_STARTED, input.now, input.now, input.now,
      input.order.id, store.id, input.order.status, input.order.version)
    .run();
  if (Number(claimed.meta?.changes ?? 0) !== 1) {
    const taken = await pendingOrderDispatch(db, store.id, input.order.id);
    if (taken) return blockedBy(taken, service, input.now);
    return failure('conflict', safeDeliveryError('delivery_order_conflict'));
  }

  const result = await dispatchToDeliveryService(
    c.env,
    { service, action: input.action, externalId: input.order.external_order_id, body: input.body },
    { completedAttempts: 0, now: new Date(input.now * 1000) },
  );

  if (!result.ok) {
    if (result.reach === 'unknown') {
      await markUnknown(db, dispatchId, input.now);
      return failure('unknown', resultUnknownError(service));
    }
    // 外へ出す前に止めた・相手がはっきり断った。印を閉じ、押し直せるようにする。
    await closeDispatch(c, store, dispatchId, result, input.now);
    return { ok: false, kind: 'failed', result };
  }

  try {
    const [order, dispatch] = await db.batch([
      advanceOrderStatement(db, input, store.id, dispatchId),
      db.prepare(`UPDATE rt_delivery_dispatches
          SET status = 'succeeded', error_code = NULL, next_attempt_at = NULL,
              completed_at = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND status = 'pending' AND changes() = 1`)
        .bind(input.now, input.now, dispatchId),
    ]);
    if (Number(order?.meta?.changes ?? 0) === 1 && Number(dispatch?.meta?.changes ?? 0) === 1) return { ok: true };
  } catch {
    // 下で「確認できない」として残す。
  }
  // 相手は受け付けたのに、こちらの注文を進められなかった（ほかの端末・通知で注文が変わった等）。
  await markUnknown(db, dispatchId, input.now);
  return failure('unknown', resultUnknownError(service));
}

async function markUnknown(db: D1Database, dispatchId: string, now: number): Promise<void> {
  try {
    await db.prepare(`UPDATE rt_delivery_dispatches
        SET error_code = ?, next_attempt_at = NULL, completed_at = NULL, version = version + 1, updated_at = ?
      WHERE id = ? AND status = 'pending'`)
      .bind(RESULT_UNKNOWN, now, dispatchId).run();
  } catch {
    // 印（pending）は残っているので、送り直しは止まる。
  }
}
