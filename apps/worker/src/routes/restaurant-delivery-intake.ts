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
 * 自動の再開（期限の過ぎた停止）を送る。1回の処理につき1サービス1回まで。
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

/** 自動の再開を送っている間に手で押された時の文（まだ何も送っていない）。 */
export const INTAKE_AUTO_SENDING_MESSAGE = '自動で［再開］を送っているところです。少し待って、もう一度押してください';

export interface IntakeOpsOutcome {
  applied: DeliveryService[];
  /** 自動の再開を送っているところなので、送らずに断ったサービス。 */
  autoSending: DeliveryService[];
  failed: Array<{ service: DeliveryService; code: string; retryable: boolean }>;
  /** 送る途中で記録（DB）に失敗し、相手へ届いたか・画面の状態がそろっているか分からないサービス。 */
  unsure: DeliveryService[];
  /** 届いたか分からないサービスがある（202 で返す）。 */
  unconfirmed: boolean;
  /** 画面が見ていた版から変わっていた。after_send は相手へ送った後に分かった。 */
  conflict: null | 'before_send' | 'after_send';
  sync: Partial<Record<DeliveryService, IntakeSync>>;
}

/**
 * 手で押した停止・再開をサービスごとに1回ずつ送る。届いたか分からない・ほかの操作と重なった時は送り直さず、
 * そろい具合（sync）で「確かめて」を返す。自動の再開を送っているサービスには送らない（autoSending）。
 */
export async function sendIntakeOps(
  c: Context<Env>,
  store: StoreContext,
  services: readonly DeliveryService[],
  op: IntakeOp,
  now: number,
  expected: Array<{ service: DeliveryService; version: number }> | null,
): Promise<IntakeOpsOutcome> {
  const outcome: IntakeOpsOutcome = { applied: [], autoSending: [], failed: [], unsure: [], unconfirmed: false, conflict: null, sync: {} };
  for (const service of services) {
    // 1つのサービスの記録に失敗しても、残りのサービスと監査の記録は続ける。そのサービスは「確かめて」で返す。
    const result = await sendManualIntake(c.env, store, service, op, now, {
      expectedVersion: expected?.find((entry) => entry.service === service)?.version,
      requestedBy: c.get('staff')?.id ?? 'unknown',
    }).catch(() => null);
    if (!result) {
      outcome.unsure.push(service);
      outcome.unconfirmed = true;
      continue;
    }
    if (result.kind === 'conflict') {
      if (outcome.conflict !== 'after_send') outcome.conflict = result.sent ? 'after_send' : 'before_send';
      // 画面が見ていた版で送る時は、残りを送らずに読み直してもらう。
      if (expected) break;
      continue;
    }
    if (result.kind === 'auto_sending') {
      outcome.autoSending.push(service);
      continue;
    }
    if (result.kind === 'refused') {
      outcome.failed.push({ service, code: result.code, retryable: result.retryable });
      continue;
    }
    outcome.applied.push(service);
    if (result.reach !== 'delivered') outcome.unconfirmed = true;
  }
  // サービスを順に送った後なので、そろい具合は今の時刻で読む。
  const views = await intakeViews(c.env, store.id, services, Math.max(now, Math.floor(Date.now() / 1000))).catch(() => null);
  outcome.sync = views ? syncMap(views) : {};
  // 記録に失敗したサービスは、読めた時の値によらず「確かめて」にする（送ったかどうかも分からない）。
  for (const service of outcome.unsure) outcome.sync[service] = 'needs_check';
  return outcome;
}

/** 自動の再開を送っている間に押された時の返し方（何も送っていない）。画面の通信は data の中だけを渡すので、data にも同じ物を入れる。 */
export function autoSendingResponse(c: Context<Env>, detail: Record<string, unknown>) {
  return fail(c, 409, INTAKE_AUTO_SENDING_MESSAGE, { code: 'INTAKE_AUTO_SENDING', ...detail, data: detail });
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
 * 一覧を読んだ時に、自動の再開が要るサービス（期限の過ぎた停止・届いた再開の受付中の書き直し）だけを拾う。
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
    return view !== undefined && intakeNeedsWork(view);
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
      if (result.kind === 'blocked') return fail(c, 409, '停止の期限が過ぎています。配達サービスの画面で確かめ、［再開］を押してください', { code: 'INTAKE_AUTO_BLOCKED' });
      if (result.kind === 'redo') return fail(c, 409, '送った操作がこの画面に記録できていません。配達サービスの画面で確かめ、もう一度［止める］か［再開］を押してください', { code: 'INTAKE_REDO' });
      auditLog(c, 'restaurant.delivery.intake.check_confirmed', { id: store.id, kind: 'rt_store' }, {
        result: 'success',
        lineAccountId: store.lineAccountId,
        after: { service, version: result.version },
      });
      const views = await intakeViews(c.env, store.id, [service], now);
      const view = views.get(service);
      return c.json({
        success: true, service, version: result.version, sync: view?.sync ?? 'confirmed', checkMark: view?.checkMark ?? null,
        checkReason: view?.checkReason ?? null, checkMessage: view?.checkMessage ?? null,
      });
    },
  );
}
