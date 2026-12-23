import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { auditLog } from '../lib/audit-log.js';
import { dbFor } from '../services/db-router.js';
import { dispatchToDeliveryService } from '../services/restaurant-delivery.js';
import type { DeliveryService } from '../services/delivery-service-types.js';
import type { StoreContext } from './restaurant-google.js';
import type { DeliveryServiceStateRow } from './restaurant-delivery-types.js';
import { closeDispatch } from './restaurant-delivery-common.js';

/**
 * 期限の過ぎた受付停止の自動再開（D-6 `XCVGd` の「過ぎると自動で再開します」）。
 *
 * 時刻起動（cron）は検証環境で使えないため、注文一覧を読んだ時に確かめる。
 * 送れなかった時は、続けて失敗した回数に応じて間をあける（1分→5分→15分、以後15分）。
 * 回数は送信の台帳から数える（列は足さない）：
 * - 数え始めは受付の状態の行の updated_at。手動の停止・期限の変更・手動の再開（成功・失敗とも）・自動の再開の成功で動く
 * - その後に起こした自動・手動の再開の台帳の行のうち、送り終わった行の数が「続けて失敗した回数」
 * - 送っている途中（pending で60秒以内）の行があれば、ほかの画面が送っているので送らない
 */
export const AUTO_RESUME_RETRY_SECONDS = [60, 5 * 60, 15 * 60] as const;
/** 送っている途中とみなす長さ。相手への送信の時間切れ（10秒）より十分長く、落ちた要求の行は待たずに数える。 */
export const AUTO_RESUME_SENDING_SECONDS = 60;

/** 続けて failures 回失敗した後、最後の試みから何秒あけるか。0回なら待たない。 */
export function autoResumeDelaySeconds(failures: number): number {
  if (failures <= 0) return 0;
  return AUTO_RESUME_RETRY_SECONDS[Math.min(failures, AUTO_RESUME_RETRY_SECONDS.length) - 1]!;
}

interface ResumeAttempts {
  intake_status: 'open' | 'stopped';
  stop_until: number | null;
  reset_at: number;
  total: number;
  failures: number;
  sending: number;
  last_at: number | null;
}

const ATTEMPT_ROWS = `FROM rt_delivery_dispatches d
  WHERE d.store_id = s.store_id AND d.target_kind = 'service' AND d.target_id = s.service
    AND d.action = 'intake_resume' AND d.created_at > s.updated_at`;

async function readAttempts(db: D1Database, storeId: string, service: DeliveryService, now: number): Promise<ResumeAttempts | null> {
  return db.prepare(`SELECT s.intake_status, s.stop_until, s.updated_at AS reset_at,
      (SELECT COUNT(*) ${ATTEMPT_ROWS}) AS total,
      (SELECT COUNT(*) ${ATTEMPT_ROWS} AND NOT (d.status = 'pending' AND d.created_at > ?)) AS failures,
      (SELECT COUNT(*) ${ATTEMPT_ROWS} AND d.status = 'pending' AND d.created_at > ?) AS sending,
      (SELECT MAX(d.created_at) ${ATTEMPT_ROWS}) AS last_at
    FROM rt_delivery_service_states s WHERE s.store_id = ? AND s.service = ?`)
    .bind(now - AUTO_RESUME_SENDING_SECONDS, now - AUTO_RESUME_SENDING_SECONDS, storeId, service)
    .first<ResumeAttempts>();
}

/** 今このサービスへ自動の再開を送ってよいか。送ってよければ、読んだ時の数え始めと試みの数を返す。 */
export function autoResumeDue(attempts: ResumeAttempts | null, now: number): { resetAt: number; total: number } | null {
  if (!attempts || attempts.intake_status !== 'stopped' || attempts.stop_until === null || attempts.stop_until > now) return null;
  if (Number(attempts.sending) > 0) return null;
  const failures = Number(attempts.failures);
  const dueAt = failures === 0 ? attempts.stop_until : Number(attempts.last_at ?? 0) + autoResumeDelaySeconds(failures);
  if (now < dueAt) return null;
  return { resetAt: Number(attempts.reset_at), total: Number(attempts.total) };
}

/**
 * 1つのサービスについて、間隔が来ていれば1回だけ再開を送る。
 * 送る権利は台帳の行を書けた1人だけが持つ（読んだ後にほかの画面が試していたら書けない）。
 * 通った時だけ、数え始めが読んだ時のまま（手動で止め直していない）なら受付中へ戻す。
 * 結果が分からない（時間切れなど）時は開いたと決めつけず、停止のまま次の間隔で送り直す。
 * 再開は何度送っても同じ結果になる操作なので、送り直しで二重の害は出ない。
 */
async function resumeOne(c: Context<Env>, store: StoreContext, service: DeliveryService, now: number): Promise<boolean> {
  const db = dbFor(c.env, store.id);
  const due = autoResumeDue(await readAttempts(db, store.id, service, now), now);
  if (!due) return false;
  const dispatchId = crypto.randomUUID();
  const claimed = await db.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at)
    SELECT ?, ?, s.store_id, s.service, 'intake_resume', 'service', s.service, 'pending', 0, ?, ?, ?
      FROM rt_delivery_service_states s
     WHERE s.store_id = ? AND s.service = ? AND s.intake_status = 'stopped'
       AND s.stop_until IS NOT NULL AND s.stop_until <= ? AND s.updated_at = ?
       AND (SELECT COUNT(*) ${ATTEMPT_ROWS}) = ?`)
    .bind(dispatchId, store.lineAccountId, now, now, now, store.id, service, now, due.resetAt, due.total)
    .run();
  if (Number(claimed.meta?.changes ?? 0) !== 1) return false;

  const result = await dispatchToDeliveryService(
    c.env,
    { service, action: 'intake_resume', externalId: null },
    { completedAttempts: 0, now: new Date(now * 1000) },
  );
  await closeDispatch(c, store, dispatchId, result, now);
  if (!result.ok) return false;
  const opened = await db.prepare(`UPDATE rt_delivery_service_states
      SET intake_status = 'open', stop_until = NULL, resumed_at = ?, version = version + 1, updated_at = ?
    WHERE store_id = ? AND service = ? AND intake_status = 'stopped' AND updated_at = ?`)
    .bind(now, now, store.id, service, due.resetAt)
    .run();
  return Number(opened.meta?.changes ?? 0) === 1;
}

async function resumeAll(c: Context<Env>, store: StoreContext, services: DeliveryService[], now: number): Promise<Set<DeliveryService>> {
  const resumed = new Set<DeliveryService>();
  for (const service of services) {
    if (await resumeOne(c, store, service, now).catch(() => false)) resumed.add(service);
  }
  if (resumed.size > 0) {
    auditLog(c, 'restaurant.delivery.intake.resume', { id: store.id, kind: 'rt_store' }, { result: 'success', lineAccountId: store.lineAccountId });
  }
  return resumed;
}

function backgroundTasks(c: Context<Env>): ExecutionContext | null {
  try { return c.executionCtx as ExecutionContext; } catch { return null; }
}

/**
 * 一覧を読んだ時に、期限の過ぎた停止を戻す。
 * 本番の Worker では送信を後ろで走らせ、一覧の応答は待たせない（戻った状態は次の読み直しで出る）。
 * 後ろで走らせる口が無い時（試験など）だけ、送り終えてから戻った状態を返す。
 */
export async function resumeExpiredIntake(
  c: Context<Env>,
  store: StoreContext,
  states: DeliveryServiceStateRow[],
  now: number,
): Promise<DeliveryServiceStateRow[]> {
  const expired = states
    .filter((state) => state.intake_status === 'stopped' && state.stop_until !== null && state.stop_until <= now)
    .map((state) => state.service);
  if (expired.length === 0) return states;
  const ctx = backgroundTasks(c);
  if (ctx) {
    ctx.waitUntil(resumeAll(c, store, expired, now).catch(() => undefined));
    return states;
  }
  const resumed = await resumeAll(c, store, expired, now);
  return states.map((state) => resumed.has(state.service)
    ? { ...state, intake_status: 'open' as const, stop_until: null, resumed_at: now, version: state.version + 1 }
    : state);
}

/** 手動の再開を送れなかった時に、自動の再開の数え直しの起点を今へ動かす（状態・版は変えない）。 */
export async function restartAutoResumeCount(c: Context<Env>, store: StoreContext, service: DeliveryService, now: number): Promise<void> {
  await dbFor(c.env, store.id).prepare(`UPDATE rt_delivery_service_states SET updated_at = ?
    WHERE store_id = ? AND service = ? AND intake_status = 'stopped' AND updated_at < ?`)
    .bind(now, store.id, service, now)
    .run();
}
