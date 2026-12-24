import type { Context, Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { requireRole } from '../middleware/role-guard.js';
import { auditLog } from '../lib/audit-log.js';
import { DELIVERY_SERVICES, isDeliveryService } from '../services/restaurant-delivery.js';
import type { DeliveryService } from '../services/delivery-service-types.js';
import {
  confirmIntakeChecked,
  intakeNeedsWork,
  intakeViews,
  sendManualIntake,
  syncIntake,
  type IntakeOp,
  type IntakeSync,
  type IntakeServiceView,
} from '../services/restaurant-delivery-intake-sync.js';
import { fail } from '../lib/fail.js';
import type { StoreContext } from './restaurant-google.js';
import { deliveryStore, serviceStates } from './restaurant-delivery-common.js';
import type { DeliveryServiceStateRow } from './restaurant-delivery-types.js';

function backgroundTasks(c: Context<Env>): ExecutionContext | null {
  try { return c.executionCtx as ExecutionContext; } catch { return null; }
}

/**
 * 送った処理自身が、返事の後にその場でそろえる（上限は1回の処理につき2回）。
 * 本番の Worker では後ろで走らせて応答を待たせない。後ろで走らせる口が無い時（試験など）は終えてから返す。
 */
export async function runIntakeSync(c: Context<Env>, store: StoreContext, services: readonly DeliveryService[], now: number): Promise<void> {
  if (services.length === 0) return;
  const work = Promise.all(services.map((service) => syncIntake(c.env, store, service, now).catch(() => null)));
  const ctx = backgroundTasks(c);
  if (ctx) {
    ctx.waitUntil(work);
    return;
  }
  await work;
}

export interface IntakeOpsOutcome {
  applied: DeliveryService[];
  failed: Array<{ service: DeliveryService; code: string; retryable: boolean }>;
  /** 届いたか分からないサービスがある（202 で返す）。 */
  unconfirmed: boolean;
  /** 画面が見ていた版から変わっていた。after_send は相手へ送った後に分かった。 */
  conflict: null | 'before_send' | 'after_send';
  sync: Partial<Record<DeliveryService, IntakeSync>>;
}

/**
 * 手で押した停止・再開をサービスごとに送る。届いたサービスは、その場でそろえる処理を回す
 * （送っている途中だった自動の操作と重なった場合の補正）。届いたか分からないサービスは、すぐには送り直さない。
 */
export async function sendIntakeOps(
  c: Context<Env>,
  store: StoreContext,
  services: readonly DeliveryService[],
  op: IntakeOp,
  now: number,
  expected: Array<{ service: DeliveryService; version: number }> | null,
): Promise<IntakeOpsOutcome> {
  const outcome: IntakeOpsOutcome = { applied: [], failed: [], unconfirmed: false, conflict: null, sync: {} };
  const delivered: DeliveryService[] = [];
  for (const service of services) {
    const result = await sendManualIntake(c.env, store, service, op, now, {
      expectedVersion: expected?.find((entry) => entry.service === service)?.version,
      requestedBy: c.get('staff')?.id ?? 'unknown',
    });
    if (result.kind === 'conflict') {
      // 送った後に分かった重なりは、結果が分からなくても、その場で最新の望む状態へそろえる。
      if (result.sent === 'delivered' || result.sent === 'unknown') delivered.push(service);
      if (outcome.conflict !== 'after_send') outcome.conflict = result.sent ? 'after_send' : 'before_send';
      // 画面が見ていた版で送る時は、残りを送らずに読み直してもらう。
      if (expected) break;
      continue;
    }
    if (result.kind === 'refused') {
      outcome.failed.push({ service, code: result.code, retryable: result.retryable });
      continue;
    }
    outcome.applied.push(service);
    if (result.reach === 'delivered') delivered.push(service);
    else outcome.unconfirmed = true;
  }
  await runIntakeSync(c, store, delivered, now);
  outcome.sync = syncMap(await intakeViews(c.env, store.id, services, now));
  return outcome;
}

/** どのサービスにも送れなかった時の返し方（前と同じ）。 */
export function refusedResponse(c: Context<Env>, failed: IntakeOpsOutcome['failed']) {
  const first = failed[0];
  return fail(
    c,
    first?.retryable ? 503 : 502,
    '各サービスへ送れませんでした。しばらくしてからもう一度お試しください',
    { code: first?.code ?? 'delivery_send_failed', retryable: first?.retryable ?? false, failed },
  );
}

export function syncMap(views: Map<DeliveryService, IntakeServiceView>): Partial<Record<DeliveryService, IntakeSync>> {
  return Object.fromEntries([...views].map(([service, view]) => [service, view.sync]));
}

/**
 * 一覧を読んだ時に、そろえる処理が要るサービス（期限の過ぎた停止・落ちた送信など）だけを拾う。
 * 閲覧のみの人は送らない（読むだけ）。
 */
export async function syncOnListRead(
  c: Context<Env>,
  store: StoreContext,
  states: DeliveryServiceStateRow[],
  now: number,
): Promise<{ states: DeliveryServiceStateRow[]; sync: Map<DeliveryService, IntakeServiceView> }> {
  // 記録の列がまだ無い（DB の更新より先にコードが出た）時も、一覧は読めるようにする（そろい具合だけ出さない）。
  const views = await intakeViews(c.env, store.id, DELIVERY_SERVICES, now).catch(() => null);
  if (!views) return { states, sync: new Map() };
  if (c.get('staff')?.readOnly) return { states, sync: views };
  const due = DELIVERY_SERVICES.filter((service) => {
    const view = views.get(service);
    return view !== undefined && intakeNeedsWork(view, now);
  });
  if (due.length === 0) return { states, sync: views };
  const hadBackground = backgroundTasks(c) !== null;
  await runIntakeSync(c, store, due, now);
  if (hadBackground) return { states, sync: views };
  return { states: await serviceStates(c, store), sync: await intakeViews(c.env, store.id, DELIVERY_SERVICES, now) };
}

export function registerIntakeCheck(restaurantDelivery: Hono<Env>): void {
  /**
   * ［確かめました］。配達サービスの画面で受付の状態を確かめた後に押す。
   * 停止・再開と同じ権限・店舗の範囲。画面が見ていた版のまま、送信中の操作が無い時だけ記録する。
   */
  restaurantDelivery.post(
    '/api/restaurant-test/delivery/intake/check-confirmed',
    requireRole('owner', 'admin'),
    async (c) => {
      const store = await deliveryStore(c);
      if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
      const body = await c.req.json<{ service?: unknown; expectedVersion?: unknown; checkMark?: unknown }>()
        .catch(() => ({} as { service?: unknown; expectedVersion?: unknown; checkMark?: unknown }));
      if (!isDeliveryService(body.service)) return fail(c, 400, '対象のサービスが選べていません');
      if (!Number.isSafeInteger(body.expectedVersion) || Number(body.expectedVersion) < 0
        || !Number.isSafeInteger(body.checkMark) || Number(body.checkMark) < 0) return fail(c, 400, '受付の状態を読み直してください');
      const service = body.service;
      const now = Math.floor(Date.now() / 1000);
      const result = await confirmIntakeChecked(c.env, store, service, { version: Number(body.expectedVersion), checkMark: Number(body.checkMark) }, now);
      if (result.kind === 'stale') return fail(c, 409, '受付の状態が変わりました。画面を読み直してください', { code: 'STALE_INTAKE' });
      if (result.kind === 'sending') return fail(c, 409, 'まだ送っている途中です。少し待ってから確かめてください', { code: 'INTAKE_SENDING' });
      if (result.kind === 'nothing') return fail(c, 409, '確かめる必要のある操作はありません。画面を読み直してください', { code: 'NOTHING_TO_CHECK' });
      if (result.kind === 'blocked') return fail(c, 409, 'この配達サービスは自動で再開・停止できません。配達サービスの画面で確かめ、停止・再開のボタンで送ってください', { code: 'INTAKE_AUTO_BLOCKED' });
      auditLog(c, 'restaurant.delivery.intake.check_confirmed', { id: store.id, kind: 'rt_store' }, {
        result: 'success',
        lineAccountId: store.lineAccountId,
        after: { service, version: result.version },
      });
      const views = await intakeViews(c.env, store.id, [service], now);
      const view = views.get(service);
      return c.json({ success: true, service, version: result.version, sync: view?.sync ?? 'confirmed', checkMark: view?.checkMark ?? null });
    },
  );
}
