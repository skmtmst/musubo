import type { Context, Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { requireRole } from '../middleware/role-guard.js';
import { auditLog } from '../lib/audit-log.js';
import { dbFor } from '../services/db-router.js';
import { changeIntake, checkUberDirect, lineDeliveryReady, readConnection, readSettings, removeConnection, saveConnection, saveSettings, SettingsError } from '../features/line-delivery/index.js';
import { deliveryStore } from './restaurant-delivery-common.js';
import { fail, type StoreContext } from './restaurant-google.js';

const NO_STORE = 'このLINEアカウントに店舗が紐付いていません';
const PROBLEMS = {
  keys: [400, 'Client ID か Client Secret が違います。Uber Direct の「Developer」の値を、もう一度写してください'],
  customer: [400, 'Customer ID が違うか、この鍵では使えません。Uber Direct の「Developer」の値を、もう一度写してください'],
  unavailable: [503, 'いま Uber Direct に確かめられません。少し待ってから、もう一度お試しください'],
} as const;
const problem = (c: Context<Env>, reason: keyof typeof PROBLEMS): Response => fail(c, PROBLEMS[reason][0], PROBLEMS[reason][1]);

/** LINE の中のデリバリーの準備（つなぐ・設定・メニューと値段・受け付けの状態・利益）。店の所属は、共通の入口（deliveryAccessGuard）と店舗の引き当ての2段で確かめる。 */
export function registerLineDelivery(restaurantDelivery: Hono<Env>): void {
  type Work = (c: Context<Env>, store: StoreContext, db: D1Database) => Promise<Response>;
  const handle = (work: Work, evenHidden = false) => async (c: Context<Env>): Promise<Response> => {
    c.header('Cache-Control', 'no-store');
    if (!evenHidden && !lineDeliveryReady(c.env)) return fail(c, 404, 'Not found');
    const store = await deliveryStore(c);
    if (!store) return fail(c, 404, NO_STORE);
    try {
      return await work(c, store, dbFor(c.env, store.id));
    } catch (error) {
      if (error instanceof SettingsError) return fail(c, error.status, error.message);
      throw error;
    }
  };
  const input = async (c: Context<Env>): Promise<Record<string, unknown>> => {
    const body: unknown = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SettingsError('入力の内容が正しくありません');
    return body as Record<string, unknown>;
  };
  const target = (store: StoreContext) => ({ id: store.id, kind: 'rt_store' });

  restaurantDelivery.get('/api/restaurant-test/delivery/line/connection', requireRole('owner', 'admin', 'staff'),
    handle(async (c, store, db) => c.json({ success: true, data: await readConnection(c.env, db, store) }), true));

  restaurantDelivery.put('/api/restaurant-test/delivery/line/connection', requireRole('owner', 'admin'), handle(async (c, store, db) => {
    const body = await input(c);
    const [customerId, clientId, clientSecret] = ['customerId', 'clientId', 'clientSecret'].map((key) => typeof body[key] === 'string' ? (body[key] as string).trim() : '') as [string, string, string];
    if (!/^[-\w]{8,100}$/.test(customerId)) return problem(c, 'customer');
    if (![clientId, clientSecret].every((value) => /^[\x21-\x7e]{8,300}$/.test(value))) return problem(c, 'keys');
    const checked = await checkUberDirect({ customerId, clientId, clientSecret });
    if (!checked.ok) {
      auditLog(c, 'restaurant.delivery.line.connect', target(store), { result: 'failed', lineAccountId: store.lineAccountId, after: { reason: checked.reason } });
      return problem(c, checked.reason);
    }
    await saveConnection(c.env, db, store, { customerId, clientId, clientSecret }, checked.testMode, new Date().toISOString());
    auditLog(c, 'restaurant.delivery.line.connect', target(store), { lineAccountId: store.lineAccountId });
    return c.json({ success: true, data: await readConnection(c.env, db, store) });
  }));

  restaurantDelivery.delete('/api/restaurant-test/delivery/line/connection', requireRole('owner', 'admin'), handle(async (c, store, db) => {
    const removed = await removeConnection(db, store, new Date().toISOString());
    auditLog(c, 'restaurant.delivery.line.disconnect', target(store), { result: removed ? 'success' : 'failed', lineAccountId: store.lineAccountId });
    return removed ? c.json({ success: true, data: null }) : fail(c, 409, 'お届けが終わっていない注文があるため、解除できません');
  }));

  restaurantDelivery.get('/api/restaurant-test/delivery/line/settings', requireRole('owner', 'admin', 'staff'),
    handle(async (c, store, db) => c.json({ success: true, data: await readSettings(db, store, Date.now()) })));

  restaurantDelivery.put('/api/restaurant-test/delivery/line/settings', requireRole('owner', 'admin'), handle(async (c, store, db) => {
    const now = Date.now();
    await saveSettings(db, store, await input(c), now);
    const data = await readSettings(db, store, now);
    auditLog(c, 'restaurant.delivery.line.settings', target(store), { lineAccountId: store.lineAccountId, after: { accepting: data.accepting, autoAccept: data.autoAccept, feeMode: data.feeMode, version: data.version } });
    return c.json({ success: true, data });
  }));

  restaurantDelivery.put('/api/restaurant-test/delivery/line/intake', requireRole('owner', 'admin'), handle(async (c, store, db) => {
    const data = await changeIntake(db, store, await input(c), Date.now());
    auditLog(c, 'restaurant.delivery.line.intake', target(store), { lineAccountId: store.lineAccountId, after: { status: data.status, until: data.until } });
    return c.json({ success: true, data });
  }));

  // 利益は、オーナーと管理者だけに見せる。
  // 注文を受けられるようになるまでは、利益にのせる注文は1件も無い。月の形だけを確かめて空で返す。
  restaurantDelivery.get('/api/restaurant-test/delivery/line/profit', requireRole('owner', 'admin'), handle(async (c) => {
    if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(c.req.query('month') ?? '')) return fail(c, 400, '月を選んでください');
    return c.json({ success: true, data: { orders: [] } });
  }));
}
