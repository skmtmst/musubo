import {noticeQueueJoinSql,noteNoticeQueueScopes,noticeQueueOrderSql} from './notice-queue-cursor.js';
import { BookingLineDeliveryIncomplete, BookingLineNotSent, bookingLinePlan, deliverBookingLine } from '../features/booking/booking-line-delivery/index.js';
import { LineApiError, type Message } from '@line-crm/line-sdk';
import { parseRetryAfter } from '../lib/external-call/policy.js';
import { buildRestaurantConfirmationCard, reservationInstant } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import { sendAutomaticBookingLine } from '../features/booking/booking-automatic-line/index.js';
import { restaurantVisitDate, restaurantVisitTime } from './restaurant-followup-card-values.js';
import { restaurantFollowupSendingGuard } from './restaurant-followup-enabled.js';
import { activeTenantLineAccountSql, isOperationCapabilityStopped, workflowJson } from '@line-crm/db';
import { featureJobCanRun } from './feature-enforcement.js';
import { dbFor } from './db-router.js';
import type { Env } from '../worker-env.js';

interface ConfirmationSnapshot {
  kind: 'restaurant_confirmation'; route: 'standard' | 'followup';
  storeId: string; reservationId: string; version: number; startsAt: string; guestCount: number; to: string; text: string;
  /** 送るカード。カードにする前に作られた記録には無く、その時は文字のまま送る。 */
  messages?: Message[];
}
const operationId = (reservationId: string, version: number) => `restaurant-confirmation:${reservationId}:${version}`;
// 受領が完了しても、送れる仕事が一つも残らなければ「送信中」の札だけでは任せない。
const followupFinishedWithoutWorkSql=`EXISTS(SELECT 1 FROM rt_reservation_events e
  WHERE e.event_type='restaurant.reservation.created'
    AND workflow_steps.scope_id='line:'||e.line_account_id
    AND workflow_steps.subject_id='restaurant-confirmation:'||e.reservation_id||':'||e.reservation_version
    AND EXISTS(SELECT 1 FROM rt_reservation_event_receipts r WHERE r.event_id=e.id AND r.consumer_key IN('followup','event_bus'))
    AND NOT EXISTS(SELECT 1 FROM rt_reservation_event_receipts r WHERE r.event_id=e.id AND r.consumer_key IN('followup','event_bus') AND r.status<>'succeeded')
    AND NOT EXISTS(SELECT 1 FROM scenario_source_jobs j JOIN scenario_versions v ON v.id=j.scenario_version_id
      JOIN rt_store_followup_step_bindings b ON b.store_id=e.store_id AND b.trigger='reservation_created'
      WHERE j.source_event_id=e.id AND j.status IN('pending','running','failed') AND j.attempt_count<50
        AND EXISTS(SELECT 1 FROM json_each(v.steps_snapshot) step WHERE json_extract(step.value,'$.version_step_id')=j.step_id
          AND json_extract(step.value,'$.live_step_id')=b.step_id))
    AND NOT EXISTS(SELECT 1 FROM automation_runs run JOIN rt_store_followup_targets ft ON ft.automation_id=run.automation_id
      WHERE run.source_event_id=e.id AND ft.store_id=e.store_id AND ft.trigger='reservation_created'
        AND run.status IN('queued','running','waiting'))) `;

/** 並列の先読みはSELECTだけにし、拒否する予約の入口リンクを作らない。 */
export async function readRestaurantConfirmationContext(db: D1Database, input: {accountId:string;storeId:string}) {
  const [account,sending]=await Promise.all([
    db.prepare('SELECT a.liff_id,l.token FROM line_accounts a LEFT JOIN rt_reservation_links l ON l.store_id=? WHERE a.id=?').bind(input.storeId,input.accountId).first<{liff_id:string|null;token:string|null}>(),
    restaurantFollowupSendingGuard(db,input.storeId,'reservation_created'),
  ]);
  return {account,sending};
}

export function formatRestaurantReservationSummary(input: {
  storeName: string;
  timezone: string;
  startsAt: string;
  guestCount: number;
}): string {
  const date = new Intl.DateTimeFormat('ja-JP', {
    timeZone: input.timezone || 'Asia/Tokyo',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(reservationInstant(input.startsAt)));
  return `${input.storeName}／${date}〜・${input.guestCount}名`;
}

export function formatRestaurantCancellationNotice(input: {
  storeName: string;
  timezone: string;
  startsAt: string;
  guestCount: number;
}): string {
  return `ご予約を取り消しました。\n${formatRestaurantReservationSummary(input)}`;
}

/** 全検査を通ってから確定と同じ取引に積むSQLを組み立てる。 */
export async function prepareRestaurantConfirmation(db: D1Database, input: {
  accountId: string; storeId: string; storeName: string; timezone: string;
  reservationId: string; version: number; startsAt: string; guestCount: number; to: string; courseName?: string | null;
}, context?: Awaited<ReturnType<typeof readRestaurantConfirmationContext>>): Promise<D1PreparedStatement> {
  const {account,sending}=context??await readRestaurantConfirmationContext(db,input);
  if (!account?.liff_id) throw new Error('restaurant_confirmation_liff_unavailable');
  // 確定の書込からだけ入口を用意する。並行した予約も同じ店の既存トークンを使う。
  let link=account.token?{token:account.token}:null;
  if(!link){
    await db.prepare('INSERT OR IGNORE INTO rt_reservation_links(store_id,token) VALUES(?,?)').bind(input.storeId,crypto.randomUUID()).run();
    link=await db.prepare('SELECT token FROM rt_reservation_links WHERE store_id=?').bind(input.storeId).first<{token:string}>();
  }
  if (!link) throw new Error('restaurant_confirmation_link_unavailable');
  const url = `https://liff.line.me/${encodeURIComponent(account.liff_id)}/?${new URLSearchParams({ page: 'restaurant', token: link.token, view: 'mine' })}`;
  const summary = formatRestaurantReservationSummary(input);
  const startsAt = reservationInstant(input.startsAt);
  const card = buildRestaurantConfirmationCard({ storeName: input.storeName, guests: `${input.guestCount}名さま`, courseName: input.courseName ?? null, bookingUrl: url,
    datetime: `${restaurantVisitDate(startsAt, input.timezone)}${restaurantVisitTime(startsAt, input.timezone)}から` });
  const snapshot: ConfirmationSnapshot = { kind: 'restaurant_confirmation', route: 'standard',
    storeId: input.storeId, reservationId: input.reservationId, version: input.version, startsAt: input.startsAt, guestCount: input.guestCount, to: input.to,
    text: `ご予約を承りました。\n${summary}\n変更・取り消しはこちら\n${url}`,
    messages: [{ type: 'flex', altText: card.altText, contents: card.contents }] };
  const plan = await bookingLinePlan({ accountId: input.accountId, operationId: operationId(input.reservationId, input.version), snapshot, maxAttempts: 4 });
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

export async function processRestaurantConfirmationDeliveries(env: Env['Bindings'], storeId?: string, reservationId?: string, recoverInterrupted = false): Promise<number> {
  const db = dbFor(env);
  const now = Date.now();
  // LINEの同一retry keyは24時間以内の再要求で二重受理されない。
  // HTTPのwaitUntilが開始記録直後に消えても、予算と不変の入力を残したまま再開する。
  // 旧実行が後から帰ってもresult_jsonのCASが負け、結果を上書きできない。
  if (recoverInterrupted) await db.prepare(`UPDATE workflow_steps
    SET status='pending',error_code=NULL,next_attempt_at=?,updated_at=?,
      result_json=json_remove(json_set(result_json,'$.callState.phase','ready','$.callState.nextAt',?,
        '$.callState.revision',json_extract(result_json,'$.callState.revision')+1),
        '$.callState.reason','$.callState.status')
    WHERE process_kind='booking_line_delivery' AND step_key='send' AND status='unknown'
      AND json_extract(input_json,'$.snapshot.kind')='restaurant_confirmation'
      AND json_extract(input_json,'$.snapshot.route')='standard'
      AND (? IS NULL OR json_extract(input_json,'$.snapshot.storeId')=?)
      AND customer_redaction_requested_at IS NULL
      AND updated_at<=? AND created_at>? AND attempt_count<max_attempts
      AND (next_attempt_at IS NULL OR next_attempt_at<=?)
      AND EXISTS(SELECT 1 FROM rt_reservations r WHERE r.id=json_extract(input_json,'$.snapshot.reservationId')
        AND r.status='confirmed' AND r.customer_version>=json_extract(input_json,'$.snapshot.version')
        AND julianday(r.starts_at)=julianday(json_extract(input_json,'$.snapshot.startsAt'))
        AND r.guest_count=json_extract(input_json,'$.snapshot.guestCount')
        AND NOT EXISTS(SELECT 1 FROM rt_customer_notice_outbox newer WHERE newer.reservation_id=r.id
          AND newer.customer_version>json_extract(workflow_steps.input_json,'$.snapshot.version') AND newer.valid=1))
      AND json_extract(input_json,'$.policy.deadlineAt')>?
      AND (json_extract(result_json,'$.callState.phase')='started'
        OR (json_extract(result_json,'$.callState.phase')='unknown'
          AND json_extract(result_json,'$.callState.reason') IN ('network','timeout','storage')))`)
    .bind(now,now,now,storeId??null,storeId??null,now-30_000,now-86_400_000,now,now).run();
  // フォローがまだ一度もLINEを呼んでいない予約だけを、停止時に標準文へ戻す。
  // 送信直前のフォロー側も同じ行をつかむため、切替と送信の並走で2通にしない。
  const waiting=await db.prepare(`SELECT DISTINCT json_extract(input_json,'$.snapshot.storeId') store_id FROM workflow_steps
    WHERE process_kind='booking_line_delivery' AND step_key='send' AND status='canceled' AND attempt_count=0
      AND json_extract(input_json,'$.snapshot.kind')='restaurant_confirmation'
      AND json_extract(input_json,'$.snapshot.route')='followup'
      AND (? IS NULL OR json_extract(input_json,'$.snapshot.storeId')=?)
      AND (? IS NULL OR json_extract(input_json,'$.snapshot.reservationId')=?)`)
    .bind(storeId??null,storeId??null,reservationId??null,reservationId??null).all<{store_id:string}>();
  // 送信中の先頭50件で、停止した店の回収が永久に隠れないよう店舗ごとに切り替える。
  for(const row of waiting.results){
    const guard=await restaurantFollowupSendingGuard(db,row.store_id,'reservation_created');
    await db.prepare(`UPDATE workflow_steps SET input_json=json_set(input_json,'$.snapshot.route','standard'),
      status='pending',error_code=NULL,updated_at=? WHERE process_kind='booking_line_delivery'
      AND step_key='send' AND status='canceled' AND attempt_count=0
      AND json_extract(input_json,'$.snapshot.kind')='restaurant_confirmation'
      AND json_extract(input_json,'$.snapshot.route')='followup'
      AND json_extract(input_json,'$.snapshot.storeId')=?
      AND (? IS NULL OR json_extract(input_json,'$.snapshot.reservationId')=?) AND (NOT (${guard.sql}) OR ${followupFinishedWithoutWorkSql})`)
      .bind(Date.now(),row.store_id,reservationId??null,reservationId??null,...guard.binds).run();
  }
  const rows = await db.prepare(`SELECT w.scope_id,w.subject_id,w.input_json,s.id store_id,s.line_account_id FROM workflow_steps w
    JOIN rt_reservations r ON r.id=json_extract(w.input_json,'$.snapshot.reservationId')
    JOIN rt_stores s ON s.id=r.store_id JOIN line_accounts la ON la.id=s.line_account_id
    JOIN friends f ON f.line_account_id=la.id AND f.line_platform_user_id=r.line_uid
    ${storeId?'':noticeQueueJoinSql('confirmation','la.id','s.id')}
    WHERE s.status='active' AND f.is_following=1 AND f.is_hidden=0 AND r.line_uid=json_extract(w.input_json,'$.snapshot.to')
      AND ${activeTenantLineAccountSql('la.id')} AND r.status='confirmed' AND r.store_id=json_extract(w.input_json,'$.snapshot.storeId')
      AND r.customer_version>=json_extract(w.input_json,'$.snapshot.version')
      AND julianday(r.starts_at)=julianday(json_extract(w.input_json,'$.snapshot.startsAt'))
      AND r.guest_count=json_extract(w.input_json,'$.snapshot.guestCount')
      AND NOT EXISTS(SELECT 1 FROM rt_customer_notice_outbox newer WHERE newer.reservation_id=r.id
        AND newer.customer_version>json_extract(w.input_json,'$.snapshot.version') AND newer.valid=1)
      AND w.process_kind='booking_line_delivery' AND w.step_key='send' AND w.status='pending' AND w.customer_redaction_requested_at IS NULL
      AND json_extract(w.input_json,'$.snapshot.kind')='restaurant_confirmation'
      AND json_extract(w.input_json,'$.snapshot.route')='standard'
      AND (? IS NULL OR json_extract(w.input_json,'$.snapshot.storeId')=?)
      AND (? IS NULL OR json_extract(w.input_json,'$.snapshot.reservationId')=?)
      AND (w.next_attempt_at IS NULL OR w.next_attempt_at<=?) ${noticeQueueOrderSql('s.id',"COALESCE(w.next_attempt_at,0)",'w.subject_id',Boolean(storeId))} LIMIT 50`)
    .bind(storeId ?? null, storeId ?? null, reservationId??null,reservationId??null, Date.now()).all<{ scope_id:string;subject_id: string; input_json: string;store_id:string;line_account_id:string }>();
  if(!storeId)await noteNoticeQueueScopes(db,'confirmation',rows.results.map(row=>({accountId:row.line_account_id,scopeId:row.store_id})));
  let sent = 0;
  for (const row of rows.results) {
    let retryAfterAt: number | undefined;
    try {
      const saved = JSON.parse(row.input_json) as { identity: { scope: { accountId: string }; idempotencyKey: string }; policy: { deadlineAt: number; maxAttempts: number }; snapshot: ConfirmationSnapshot };
      const accountId = saved.identity.scope.accountId;
      const isCurrent = async (snapshot: Readonly<ConfirmationSnapshot>) => Boolean(await db.prepare(`SELECT 1 FROM rt_reservations r JOIN rt_stores s ON s.id=r.store_id
          JOIN line_accounts la ON la.id=s.line_account_id JOIN friends f ON f.line_account_id=la.id AND f.line_platform_user_id=r.line_uid
          WHERE r.id=? AND r.store_id=? AND r.customer_version>=? AND r.status='confirmed' AND r.line_uid=?
            AND julianday(r.starts_at)=julianday(?) AND r.guest_count=?
            AND NOT EXISTS(SELECT 1 FROM rt_customer_notice_outbox newer WHERE newer.reservation_id=r.id AND newer.customer_version>? AND newer.valid=1)
            AND s.status='active' AND la.id=? AND f.is_following=1 AND f.is_hidden=0 AND ${activeTenantLineAccountSql('la.id')}`)
          .bind(snapshot.reservationId, snapshot.storeId, snapshot.version, snapshot.to, snapshot.startsAt, snapshot.guestCount, snapshot.version, accountId).first());
      await deliverBookingLine(db, { accountId, operationId: row.subject_id, snapshot: saved.snapshot,
        retryKey: saved.identity.idempotencyKey, deadlineAt: saved.policy.deadlineAt, maxAttempts: saved.policy.maxAttempts,
        authorize: async snapshot => await isCurrent(snapshot)
          && !await isOperationCapabilityStopped(db, accountId, 'broadcast_dispatch')
          && await featureJobCanRun(db, { accountId, featureId: 'restaurant_test', job: '予約確定の確認' }),
        send: async (_signal, snapshot, key) => {
          try {
            if (!await sendAutomaticBookingLine(env, { accountId, to: snapshot.to, text: snapshot.text, messages: snapshot.messages, retryKey: key, featureId: 'restaurant_test' }, () => isCurrent(snapshot))) throw new BookingLineNotSent();
          } catch (error) {
            // HarnessのHTTP拒否をネットワーク不明と混同しない。本文は引き継がない。
            const rejected = error as {status?: unknown;retryAfter?: unknown} | null;
            const status = rejected?.status;
            if (typeof status === 'number') {
              logger.error('restaurant_confirmation.line_rejected', {status});
              if (status === 400 || status === 404) throw new LineApiError(status, null);
              if (typeof rejected?.retryAfter === 'string') retryAfterAt = parseRetryAfter(rejected.retryAfter, Date.now());
            }
            throw error;
          }
        },
      });
      sent++;
    } catch (error) {
      // LINEを呼ぶ前の拒否だけを待機へ回す。送信中・結果不明・成功の記録は変えない。
      if(error instanceof BookingLineDeliveryIncomplete&&error.beforeSend&&error.kind==='stopped'){
        await db.prepare(`UPDATE workflow_steps SET next_attempt_at=? WHERE scope_id=? AND subject_id=?
          AND process_kind='booking_line_delivery' AND step_key='send' AND status='pending'`)
          .bind(Date.now()+300000,row.scope_id,row.subject_id).run();
      }
      // 任意の例外文や送信内容は渡さず、共通実行器の固定分類だけを運用ログへ残す。
      const code = error instanceof BookingLineDeliveryIncomplete && error.kind === 'unknown' ? 'restaurant_confirmation.delivery_failed.unknown'
        : error instanceof BookingLineDeliveryIncomplete && error.kind === 'stopped' ? 'restaurant_confirmation.delivery_failed.stopped'
          : error instanceof BookingLineDeliveryIncomplete && error.kind === 'deferred' ? 'restaurant_confirmation.delivery_failed.deferred'
            : error instanceof BookingLineDeliveryIncomplete && error.kind === 'busy' ? 'restaurant_confirmation.delivery_failed.busy'
              : 'restaurant_confirmation.delivery_failed.error';
      logger.error(code, { failedCount: 1 });
      if (retryAfterAt !== undefined) {
        await db.prepare(`UPDATE workflow_steps SET next_attempt_at=MAX(COALESCE(next_attempt_at,0),?)
          WHERE scope_id=? AND process_kind='booking_line_delivery' AND subject_id=? AND step_key='send' AND status='unknown'`)
          .bind(retryAfterAt, row.scope_id, row.subject_id).run();
      }
    }
  }
  return sent;
}
