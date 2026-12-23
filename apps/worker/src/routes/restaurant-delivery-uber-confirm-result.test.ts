/** Uber Eats の注文も、結果が分からない操作は人が相手の画面で確かめた結果で動かす。実 SQLite と署名付きの通知で、取り消しの通知・記録と実際の食い違いまで確かめる。 */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { restaurantDelivery } from './restaurant-delivery.js';
import { deliveryIntegrationFailures } from '../services/operations-health-delivery.js';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ACCOUNT = 'confirm-account';
const STORE = 'confirm-store';
const UBER_STORE = 'uber-confirm-store';
const ORDER = 'uber-confirm-order';
const SECRET = 'synthetic-uber-confirm-secret';
const BASE = '/api/restaurant-test/delivery';
const CONFIRM_RESULT = 'delivery-order-confirm-result';
const ACCEPT_URL = `https://test-api.uber.com/v1/eats/orders/${ORDER}/accept_pos_order`;

let database: SqliteD1;
let env: Env['Bindings'];
let acceptRespond: () => Promise<Response>;
let acceptCalls: number;
let role: 'owner' | 'admin' | 'staff';

const timeout = async (): Promise<Response> => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
const accepted = async () => new Response(null, { status: 204 });

beforeEach(() => {
  database = createTestD1({ loginPolicy: 'off' });
  database.raw.prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = ?`).run(TENANT);
  database.raw.prepare(`INSERT INTO line_accounts
    (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
    VALUES (?, 'confirm-channel', '店舗', 'synthetic-token', 'synthetic-secret', 1, ?)`).run(ACCOUNT, TENANT);
  database.raw.prepare(`INSERT INTO rt_organizations (id, account_id, tenant_id, name, status)
    VALUES ('confirm-org', ?, ?, '統括', 'active')`).run(ACCOUNT, TENANT);
  database.raw.prepare(`INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id)
    VALUES (?, 'confirm-org', '店舗', 'CONFIRM', '東京', 20, 'active', ?)`).run(STORE, ACCOUNT);
  database.raw.prepare(`INSERT INTO rt_delivery_uber_connections
    (store_id, account_id, uber_store_id, status, provisioned_at, created_at, updated_at)
    VALUES (?, ?, ?, 'connected', 1, 1, 1)`).run(STORE, ACCOUNT, UBER_STORE);
  const now = Math.floor(Date.now() / 1000);
  database.raw.prepare(`INSERT INTO rt_delivery_orders
    (id, account_id, store_id, service, external_order_id, order_number, status,
     total_amount, currency, item_count, received_at, version, created_at, updated_at)
    VALUES ('order-1', ?, ?, 'ubereats', ?, 'CONFIRM-1', 'new', 2400, 'JPY', 2, ?, 1, ?, ?)`)
    .run(ACCOUNT, STORE, ORDER, now - 60, now - 60, now - 60);
  env = {
    DB: database.db,
    DEPLOY_ENV: 'test',
    RESTAURANT_TEST_ENABLED: 'true',
    RT_DELIVERY_SEND_ENABLED: 'true',
    RT_DELIVERY_UBEREATS_ENVIRONMENT: 'sandbox',
    RT_DELIVERY_UBEREATS_CLIENT_ID: 'synthetic-app',
    RT_DELIVERY_UBEREATS_CLIENT_SECRET: SECRET,
    WORKER_PUBLIC_URL: 'https://worker.example.test',
    LINE_CREDENTIAL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  } as unknown as Env['Bindings'];
  acceptRespond = accepted;
  acceptCalls = 0;
  role = 'owner';
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === 'https://sandbox-login.uber.com/oauth/v2/token') {
      return Response.json({ access_token: 'synthetic-app-token', expires_in: 3600, scope: 'eats.order eats.store.orders.read' });
    }
    if (url === ACCEPT_URL) {
      acceptCalls += 1;
      return acceptRespond();
    }
    throw new Error('unexpected_synthetic_transport');
  }));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  database.raw.close();
});

function app() {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.set('staff', { id: `${role}-1`, name: '運営', role, readOnly: false, tenantId: TENANT });
    return next();
  });
  instance.route('/', restaurantDelivery);
  return instance;
}
function post(path: string, body: object, confirm?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (confirm) headers['x-confirm-irreversible'] = confirm;
  return app().request(`${BASE}${path}?account_id=${ACCOUNT}`, { method: 'POST', headers, body: JSON.stringify(body) }, env);
}
const accept = (expectedVersion = 1) => post('/orders/order-1/accept', { expectedVersion });
/** 画面が見ている送信の印（いちばん新しい確かめ待ち）。一覧・詳細の pendingResult.id と同じ。 */
function pendingId(): string {
  const row = database.raw.prepare(`SELECT id FROM rt_delivery_dispatches
    WHERE target_id = 'order-1' AND status = 'pending' ORDER BY updated_at DESC, id DESC LIMIT 1`).get() as { id: string } | undefined;
  return row?.id ?? 'none';
}
const confirm = (body: object) => post('/orders/order-1/confirm-result', { expectedPendingId: pendingId(), ...body }, CONFIRM_RESULT);
async function listed() {
  const response = await app().request(`${BASE}/orders?account_id=${ACCOUNT}`, {}, env);
  const body = await response.json() as { orders: Array<{ id: string; pendingResult: unknown }> };
  return body.orders.find((order) => order.id === 'order-1')?.pendingResult;
}
/** 一覧の印の期待値。id は確かめの記録に送る値、since は送り始めた時刻。 */
function pendingResult(state: 'unknown' | 'in_progress') {
  const row = database.raw.prepare(`SELECT id, requested_at FROM rt_delivery_dispatches
    WHERE target_id = 'order-1' AND status = 'pending' ORDER BY updated_at DESC, id DESC LIMIT 1`).get() as { id: string; requested_at: number };
  return { id: row.id, action: 'accept', state, since: new Date(row.requested_at * 1000).toISOString() };
}
function orderRow() {
  return database.raw.prepare("SELECT status, version FROM rt_delivery_orders WHERE id = 'order-1'").get();
}
function pendingRows() {
  return database.raw.prepare("SELECT status, error_code FROM rt_delivery_dispatches WHERE target_id = 'order-1' AND status = 'pending'").all();
}
async function sign(raw: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
/** Uber からの取り消しの通知（署名付き）。 */
async function cancelNotice(eventId: string) {
  const raw = JSON.stringify({ event_id: eventId, event_type: 'orders.cancel', meta: { resource_id: ORDER, user_id: UBER_STORE } });
  return app().request(`${BASE}/webhooks/ubereats`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-uber-signature': await sign(raw) }, body: raw,
  }, env);
}
async function unknownAccept() {
  acceptRespond = timeout;
  const response = await accept();
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    code: 'delivery_result_unknown', outcome: 'unknown', data: { outcome: 'unknown', alreadyPending: false, pendingResult: pendingResult('unknown') },
  });
  acceptRespond = accepted;
}
const health = () => deliveryIntegrationFailures(database.db, ACCOUNT, new Date().toISOString());

describe('Uber Eats の結果が分からない注文を、確かめた結果で動かす', () => {
  it('結果が分からない注文は一覧で「確認できない」と分かり、運用状態にも失敗とは別に数える', async () => {
    await unknownAccept();
    expect(await listed()).toEqual(pendingResult('unknown'));
    expect(await health()).toMatchObject({ resultUnknownCount: 1, failingCount: 0 });
    const again = await accept();
    expect(again.status).toBe(409);
    // 押し直しは前から残っている印で止まり、外へ出さない。
    expect(await again.json()).toMatchObject({ data: { outcome: 'unknown', alreadyPending: true, pendingResult: pendingResult('unknown') } });
    expect(acceptCalls).toBe(1);
  });

  it('「受け付けられていた」を記録すると、外へ送らずに調理中へ進み、一覧の印も消える', async () => {
    await unknownAccept();
    const response = await confirm({ expectedVersion: 1, outcome: 'applied' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, orderChanged: true, order: { status: 'cooking', version: 2 } });
    expect(orderRow()).toEqual({ status: 'cooking', version: 2 });
    expect(pendingRows()).toEqual([]);
    expect(await listed()).toBeNull();
    expect(acceptCalls).toBe(1);
  });

  it('「受け付けられていなかった」を記録すると、注文の版が進み、押し直すともう一度だけ送れる', async () => {
    await unknownAccept();
    const response = await confirm({ expectedVersion: 1, outcome: 'not_applied' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ orderChanged: false, order: { status: 'new', version: 2 } });
    expect((await accept(2)).status).toBe(200);
    expect(orderRow()).toEqual({ status: 'cooking', version: 3 });
    expect(acceptCalls).toBe(2);
  });

  it('送信・通知の取り込みが注文の鍵を持っている間は記録せず、一覧では送信中と分かる', async () => {
    await unknownAccept();
    database.raw.prepare(`INSERT INTO rt_resource_locks (resource_key, owner_token, expires_at, created_at) VALUES (?, 'other', ?, ?)`)
      .run(`uber-webhook-order:${ORDER}`, new Date(Date.now() + 30_000).toISOString(), new Date().toISOString());
    expect(await listed()).toEqual(pendingResult('in_progress'));
    expect(await health()).toMatchObject({ resultUnknownCount: 0 });
    const response = await confirm({ expectedVersion: 1, outcome: 'applied' });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'delivery_order_in_progress', outcome: 'in_progress' });
    expect(orderRow()).toEqual({ status: 'new', version: 1 });
  });

  it('担当者は記録できず、取り消せない操作の確認が無ければ記録しない', async () => {
    await unknownAccept();
    expect((await post('/orders/order-1/confirm-result', { expectedVersion: 1, outcome: 'applied' })).status).toBe(428);
    role = 'staff';
    expect((await confirm({ expectedVersion: 1, outcome: 'applied' })).status).toBe(403);
    expect(orderRow()).toEqual({ status: 'new', version: 1 });
  });

  it('記録の前に Uber から取り消しが届いたら、注文は取り消しのまま・印は事実どおり閉じられる', async () => {
    await unknownAccept();
    expect((await cancelNotice('cancel-before')).status).toBe(200);
    expect(orderRow()).toEqual({ status: 'canceled', version: 2 });
    // 終わった注文は、一覧の印にも運用状態の数にも出さない。
    expect(await listed()).toBeNull();
    expect(await health()).toMatchObject({ resultUnknownCount: 0 });
    const response = await confirm({ expectedVersion: 2, outcome: 'applied' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ orderChanged: false, order: { status: 'canceled' } });
    expect(orderRow()).toEqual({ status: 'canceled', version: 2 });
    expect(pendingRows()).toEqual([]);
  });

  it('「受け付けられていた」と記録したが実際は通っていなかった時は、あとから届く取り消しで取り消しになる', async () => {
    await unknownAccept();
    expect((await confirm({ expectedVersion: 1, outcome: 'applied' })).status).toBe(200);
    expect((await cancelNotice('cancel-after')).status).toBe(200);
    expect(orderRow()).toEqual({ status: 'canceled', version: 3 });
  });

  it('「受け付けられていなかった」と記録したが実際は通っていた時は、押し直しを Uber が断り、注文は動かず二重にも進まない', async () => {
    await unknownAccept();
    expect((await confirm({ expectedVersion: 1, outcome: 'not_applied' })).status).toBe(200);
    acceptRespond = async () => new Response('{}', { status: 409 });
    const response = await accept(2);
    expect(response.status).not.toBe(200);
    expect(await response.json()).toMatchObject({ outcome: 'failed' });
    expect(orderRow()).toEqual({ status: 'new', version: 2 });
    expect(acceptCalls).toBe(2);
    expect(pendingRows()).toEqual([]);
  });
});
