import { sqlIdSet } from '@line-crm/db/id-queries';
import type { DeliveryAction } from './restaurant-delivery.js';

/**
 * 外へ送ったが結果が分からない注文（「確認できない」）と、いま送っている注文を見分ける。
 * 注文の操作・一覧・運用状態の集計が、同じ線で数える。
 *
 * 出前館・ロケットナウ：送り始めた印（delivery_send_started）から 60 秒たっても結果が書かれていなければ、
 * 処理が途中で切れたものとして「確認できない」にする。
 * 60 秒にした理由：外への送信は 10 秒で打ち切る（SEND_TIMEOUT_MS）。その前後の記録の書き込みを足しても、
 * 生きている送信は 60 秒より前に必ず結果を書く。Uber の送信中の鍵（rt_resource_locks）も 60 秒で切れる。
 * 線を短くすると、まだ送っている途中の注文を人が「受け付けられていなかった」と記録できてしまい、
 * 押し直しで二重に届く。長くすると、途中で切れた注文を確かめられるまでの待ちが延びるだけで済む。
 *
 * Uber Eats：送信中は注文ごとの鍵を持つ。鍵が生きている間は送信中、切れていれば「確認できない」。
 */
export const SEND_STARTED = 'delivery_send_started';
export const RESULT_UNKNOWN = 'delivery_result_unknown';
export const UNKNOWN_AFTER_SECONDS = 60;
/** Uber の送信と通知の取り込みが持つ、注文ごとの鍵の名前。 */
export const uberOrderLockKey = (externalOrderId: string) => `uber-webhook-order:${externalOrderId}`;

export type PendingResultState = 'unknown' | 'in_progress';
/** 画面に返す「確かめ待ち」の印。id は送信の記録の id（確かめた結果の記録で expectedPendingId に使う）。 */
export interface PendingResult {
  id: string;
  action: DeliveryAction;
  state: PendingResultState;
  /** 送り始めた時刻（ISO）。 */
  since: string | null;
}

export function isoFromEpoch(seconds: number | null | undefined): string | null {
  return seconds === null || seconds === undefined || !Number.isFinite(Number(seconds)) ? null : new Date(Number(seconds) * 1000).toISOString();
}

/** 終わった注文（受け渡し済み・キャンセル・断った）は、もう操作しないので数えない。 */
const OPEN_ORDER = "o.status IN ('new', 'cooking', 'ready')";

/** d（送信の記録）と o（注文）について「いま送っている」を判定する SQL と、その値。 */
function inProgressSql(now: number): { sql: string; binds: unknown[] } {
  return {
    sql: `((o.service <> 'ubereats' AND d.error_code = ? AND d.updated_at > ?)
      OR (o.service = 'ubereats' AND EXISTS (SELECT 1 FROM rt_resource_locks l
        WHERE l.resource_key = 'uber-webhook-order:' || o.external_order_id
          AND julianday(l.expires_at) > julianday(?))))`,
    binds: [SEND_STARTED, now - UNKNOWN_AFTER_SECONDS, new Date(now * 1000).toISOString()],
  };
}

/**
 * 開いている注文ごとの、いちばん新しい送信の印（pendingOrderDispatch と同じ並び：updated_at、同じなら id）。
 * 一覧の印と運用状態の数は、どちらもこの1件で判定する。
 */
const PENDING_ORDER_DISPATCH = `FROM rt_delivery_dispatches d
  JOIN rt_delivery_orders o ON o.id = d.target_id AND o.store_id = d.store_id
  WHERE d.target_kind = 'order' AND d.status = 'pending' AND ${OPEN_ORDER}
    AND NOT EXISTS (SELECT 1 FROM rt_delivery_dispatches n
      WHERE n.store_id = d.store_id AND n.target_kind = 'order' AND n.target_id = d.target_id AND n.status = 'pending'
        AND (n.updated_at > d.updated_at OR (n.updated_at = d.updated_at AND n.id > d.id)))`;

/**
 * 注文ごとの「確認できない」「送信中」。印の無い注文は Map に入らない。
 * 同じ注文に印が複数あれば、確かめた結果の記録が対象にするのと同じ1件（いちばん新しいもの）を返す。
 */
export async function pendingResultsFor(
  db: D1Database,
  storeId: string,
  orderIds: readonly string[],
  now: number,
): Promise<Map<string, PendingResult>> {
  const found = new Map<string, PendingResult>();
  if (orderIds.length === 0) return found;
  const ids = sqlIdSet(orderIds);
  const progress = inProgressSql(now);
  const rows = await db.prepare(`SELECT d.target_id AS order_id, d.id, d.action, d.requested_at,
      CASE WHEN ${progress.sql} THEN 'in_progress' ELSE 'unknown' END AS outcome
      ${PENDING_ORDER_DISPATCH} AND d.store_id = ? AND d.target_id IN (${ids.sql})
      ORDER BY d.updated_at, d.id`)
    .bind(...progress.binds, storeId, ...ids.binds)
    .all<{ order_id: string; id: string; action: DeliveryAction; requested_at: number | null; outcome: PendingResultState }>();
  // 古い順に並べ、後の行で上書きする（いちばん新しい印が残る。pendingOrderDispatch と同じ並び）。
  for (const row of rows.results ?? []) {
    found.set(row.order_id, { id: row.id, action: row.action, state: row.outcome, since: isoFromEpoch(row.requested_at) });
  }
  return found;
}

/** LINE アカウントの中で「確認できない」まま残っている注文の数。送信中は数えない。 */
export async function resultUnknownOrderCount(db: D1Database, lineAccountId: string, now: number): Promise<number> {
  const progress = inProgressSql(now);
  const row = await db.prepare(`SELECT COUNT(DISTINCT d.target_id) AS count
      ${PENDING_ORDER_DISPATCH} AND d.account_id = ? AND NOT ${progress.sql}`)
    .bind(lineAccountId, ...progress.binds)
    .first<{ count: number }>();
  return Number(row?.count ?? 0);
}
