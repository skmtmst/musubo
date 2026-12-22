import { BookingLineDeliveryIncomplete, bookingLinePlan, deliverBookingLine } from '../features/booking/booking-line-delivery/index.js';
import { logger } from '@line-crm/shared/server';
import { sendAutomaticBookingLine } from '../features/booking/booking-automatic-line/index.js';
import { restaurantFollowupSendingGuard } from './restaurant-followup-enabled.js';
import { activeTenantLineAccountSql, isOperationCapabilityStopped, workflowJson } from '@line-crm/db';
import { featureJobCanRun } from './feature-enforcement.js';
import { dbFor } from './db-router.js';
import type { Env } from '../worker-env.js';

interface ConfirmationSnapshot {
  kind: 'restaurant_confirmation'; route: 'standard' | 'followup';
  storeId: string; reservationId: string; version: number; startsAt: string; guestCount: number; to: string; text: string;
}
const operationId = (reservationId: string, version: number) => `restaurant-confirmation:${reservationId}:${version}`;

/** 確定と同じ取引に積む。旧固定通知の行・無効化トリガーとは独立した既存の送信記録を使う。 */
export async function prepareRestaurantConfirmation(db: D1Database, input: {
  accountId: string; storeId: string; storeName: string; timezone: string;
  reservationId: string; version: number; startsAt: string; guestCount: number; to: string;
}): Promise<D1PreparedStatement> {
  const account = await db.prepare('SELECT liff_id FROM line_accounts WHERE id=?').bind(input.accountId).first<{ liff_id: string | null }>();
  if (!account?.liff_id) throw new Error('restaurant_confirmation_liff_unavailable');
  // 確定の書込からだけ入口を用意する。並行した予約も同じ店の既存トークンを使う。
  await db.prepare('INSERT OR IGNORE INTO rt_reservation_links(store_id,token) VALUES(?,?)').bind(input.storeId, crypto.randomUUID()).run();
  const link = await db.prepare('SELECT token FROM rt_reservation_links WHERE store_id=?').bind(input.storeId).first<{ token: string }>();
  if (!link) throw new Error('restaurant_confirmation_link_unavailable');
  const url = `https://liff.line.me/${encodeURIComponent(account.liff_id)}/?${new URLSearchParams({ page: 'restaurant', token: link.token, view: 'mine' })}`;
  const date = new Intl.DateTimeFormat('ja-JP', { timeZone: input.timezone, month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(input.startsAt));
  const snapshot: ConfirmationSnapshot = { kind: 'restaurant_confirmation', route: 'standard',
    storeId: input.storeId, reservationId: input.reservationId, version: input.version, startsAt: input.startsAt, guestCount: input.guestCount, to: input.to,
    text: `ご予約を承りました。\n${input.storeName}／${date}〜・${input.guestCount}名\n変更・取り消しはこちら\n${url}` };
  const plan = await bookingLinePlan({ accountId: input.accountId, operationId: operationId(input.reservationId, input.version), snapshot, maxAttempts: 4 });
  const sending = await restaurantFollowupSendingGuard(db, input.storeId, 'reservation_created');
  const now = Date.now();
  // changes()は直前の確定CAS。送信中かの選択もその同じ取引で固定し、後日の承認で2通にしない。
  return db.prepare(`INSERT OR IGNORE INTO workflow_steps
    (scope_id,process_kind,subject_id,step_key,retry_key,input_json,max_attempts,status,error_code,created_at,updated_at,attempt_count)
    SELECT ?,?,?,?,?,json_set(?,'$.snapshot.route',CASE WHEN ${sending.sql} THEN 'followup' ELSE 'standard' END),?,
      CASE WHEN ${sending.sql} THEN 'canceled' ELSE 'pending' END,CASE WHEN ${sending.sql} THEN 'restaurant_followup_selected' ELSE NULL END,?,?,0
    FROM rt_stores st WHERE st.id=? AND changes()=1`)
    .bind(plan.ref.scopeId, plan.ref.processKind, plan.ref.subjectId, plan.ref.stepKey, plan.identity.idempotencyKey,
      workflowJson({ identity: plan.identity, policy: plan.policy, snapshot }), ...sending.binds, plan.policy.maxAttempts,
      ...sending.binds, ...sending.binds, now, now, input.storeId);
}

export async function processRestaurantConfirmationDeliveries(env: Env['Bindings'], storeId?: string): Promise<number> {
  const db = dbFor(env);
  const rows = await db.prepare(`SELECT w.subject_id,w.input_json FROM workflow_steps w
    WHERE w.process_kind='booking_line_delivery' AND w.step_key='send' AND w.status='pending'
      AND json_extract(w.input_json,'$.snapshot.kind')='restaurant_confirmation'
      AND json_extract(w.input_json,'$.snapshot.route')='standard'
      AND (? IS NULL OR json_extract(w.input_json,'$.snapshot.storeId')=?)
      AND (w.next_attempt_at IS NULL OR w.next_attempt_at<=?) ORDER BY w.created_at LIMIT 50`)
    .bind(storeId ?? null, storeId ?? null, Date.now()).all<{ subject_id: string; input_json: string }>();
  let sent = 0;
  for (const row of rows.results) {
    try {
      const saved = JSON.parse(row.input_json) as { identity: { scope: { accountId: string }; idempotencyKey: string }; policy: { deadlineAt: number; maxAttempts: number }; snapshot: ConfirmationSnapshot };
      const accountId = saved.identity.scope.accountId;
      await deliverBookingLine(db, { accountId, operationId: row.subject_id, snapshot: saved.snapshot,
        retryKey: saved.identity.idempotencyKey, deadlineAt: saved.policy.deadlineAt, maxAttempts: saved.policy.maxAttempts,
        authorize: async snapshot => Boolean(await db.prepare(`SELECT 1 FROM rt_reservations r JOIN rt_stores s ON s.id=r.store_id
          JOIN line_accounts la ON la.id=s.line_account_id JOIN friends f ON f.line_account_id=la.id AND f.line_platform_user_id=r.line_uid
          WHERE r.id=? AND r.store_id=? AND r.customer_version>=? AND r.status='confirmed' AND r.line_uid=?
            AND julianday(r.starts_at)=julianday(?) AND r.guest_count=?
            AND s.status='active' AND la.id=? AND f.is_following=1 AND f.is_hidden=0 AND ${activeTenantLineAccountSql('la.id')}`)
          .bind(snapshot.reservationId, snapshot.storeId, snapshot.version, snapshot.to, snapshot.startsAt, snapshot.guestCount, accountId).first())
          && !await isOperationCapabilityStopped(db, accountId, 'broadcast_dispatch')
          && await featureJobCanRun(db, { accountId, featureId: 'restaurant_test', job: '予約確定の確認' }),
        send: async (_signal, snapshot, key) => {
          if (!await sendAutomaticBookingLine(env, { accountId, to: snapshot.to, text: snapshot.text, retryKey: key, featureId: 'restaurant_test' })) throw new Error('restaurant_confirmation_not_sent');
        },
      });
      sent++;
    } catch (error) {
      // 任意の例外文や送信内容は渡さず、共通実行器の固定分類だけを運用ログへ残す。
      const code = error instanceof BookingLineDeliveryIncomplete && error.kind === 'unknown' ? 'restaurant_confirmation.delivery_failed.unknown'
        : error instanceof BookingLineDeliveryIncomplete && error.kind === 'stopped' ? 'restaurant_confirmation.delivery_failed.stopped'
          : error instanceof BookingLineDeliveryIncomplete && error.kind === 'deferred' ? 'restaurant_confirmation.delivery_failed.deferred'
            : error instanceof BookingLineDeliveryIncomplete && error.kind === 'busy' ? 'restaurant_confirmation.delivery_failed.busy'
              : 'restaurant_confirmation.delivery_failed.error';
      logger.error(code, { failedCount: 1 });
    }
  }
  return sent;
}
