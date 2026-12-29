import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { decryptCredential } from '@line-crm/db';
import { deliveryPriceFloor } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from '../../test-utils/d1-sqlite.js';
import type { Env } from '../../worker-env.js';
import { restaurantDelivery } from '../../routes/restaurant-delivery.js';
import { checkUberDirect } from './uber-direct.js';

const TENANT = '00000000-0000-4000-8000-000000000001';
const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const BASE = '/api/restaurant-test/delivery/line';
const KEYS = { customerId: 'customer-0000-abcd', clientId: 'client-id-0000', clientSecret: 'client-secret-0000' };
const NOW = new Date('2026-12-29T12:00:00.000Z');
let s: SqliteD1;
let env: Env['Bindings'];
let role: 'owner' | 'admin' | 'staff';
let uber: { token: number; list: number; live?: boolean; calls: string[] };

const run = (sql: string, ...args: unknown[]) => s.raw.prepare(sql).run(...args);
const app = new Hono<Env>();
app.use('*', async (c, next) => { c.set('staff', { id: 'me', name: '担当', role, readOnly: false, tenantId: TENANT, accountScope: 'all' } as never); await next(); });
app.route('/', restaurantDelivery);
async function call(method: string, path: string, body?: unknown, account = 'shop') {
  const response = await app.request(`${BASE}/${path}${path.includes('?') ? '&' : '?'}account_id=${account}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }) }, env);
  return { status: response.status, body: await response.json() as { success: boolean; error?: string; data: any } };
}
const settings = async () => (await call('GET', 'settings')).body.data;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  role = 'owner';
  uber = { token: 200, list: 200, calls: [] };
  s = createTestD1({ foreignKeys: true, now: () => new Date() });
  env = { DB: s.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true', LINE_DELIVERY_ENABLED: 'true', LINE_CREDENTIAL_ENCRYPTION_KEY: KEY } as unknown as Env['Bindings'];
  run(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id=?`, TENANT);
  for (const id of ['shop', 'other']) {
    run('INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,is_active,tenant_id) VALUES(?,?,?,?,?,1,?)', id, id, id, 'token', 'secret', TENANT);
    if (id === 'shop') run('INSERT INTO rt_organizations(id,account_id,tenant_id,name) VALUES(?,?,?,?)', 'org', id, TENANT, id);
    run("INSERT INTO rt_stores(id,organization_id,name,code,status,line_account_id) VALUES(?,'org',?,?,'active',?)", id, `${id}店`, id, id);
  }
  for (const [id, store, price, category, kind, status] of [['curry', 'shop', 1000, 'メイン', 'a_la_carte', 'active'], ['wine', 'shop', 800, 'お酒', 'a_la_carte', 'active'], ['course', 'shop', 5000, null, 'course', 'active'], ['draft', 'shop', 500, null, 'a_la_carte', 'draft'], ['theirs', 'other', 900, null, 'a_la_carte', 'active']]) {
    run('INSERT INTO rt_menu_items(id,store_id,kind,name,price,category,status) VALUES(?,?,?,?,?,?,?)', id, store, kind, id, price, category, status);
  }
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    uber.calls.push(url);
    if (url.startsWith('https://auth.uber.com/')) return Response.json({ access_token: 'uber-token' }, { status: uber.token });
    return Response.json({ data: uber.live === undefined ? [] : [{ live_mode: uber.live }] }, { status: uber.list });
  }));
});
afterEach(() => { s.raw.close(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Uber Direct をつなぐ', () => {
  it('スイッチが入っていない環境では、使えないと返し、つなぐ口も閉じる', async () => {
    env.LINE_DELIVERY_ENABLED = undefined;
    expect((await call('GET', 'connection')).body.data).toMatchObject({ ready: false, connected: false });
    expect((await call('PUT', 'connection', KEYS)).status).toBe(404);
    expect((await call('GET', 'settings')).status).toBe(404);
    expect(uber.calls).toEqual([]);
  });

  it('Uber に確かめてから、暗号で保存する。鍵は応答にも表にもそのまま出さない', async () => {
    uber.live = false;
    const saved = await call('PUT', 'connection', { ...KEYS, clientSecret: ` ${KEYS.clientSecret} ` });
    expect(saved.body.data).toEqual({ ready: true, connected: true, broken: false, testMode: true, customerIdTail: 'abcd', connectedAt: NOW.toISOString(), openOrders: 0 });
    const row = s.raw.prepare('SELECT * FROM line_delivery_connections').get() as Record<string, string>;
    expect(JSON.stringify([saved.body, row])).not.toContain(KEYS.clientSecret);
    expect(JSON.parse(await decryptCredential(row.credentials_encrypted!, KEY))).toEqual(KEYS);
    expect(uber.calls[1]).toBe(`https://api.uber.com/v1/customers/${KEYS.customerId}/deliveries?limit=1`);
  });

  it.each([[{ token: 401 }, 400, 'Client Secret'], [{ list: 404 }, 400, 'Customer ID'], [{ token: 500 }, 503, '少し待って'], [{ list: 502 }, 503, '少し待って']] as const)('使えない鍵は保存しない %#', async (answer, status, words) => {
    Object.assign(uber, answer);
    const result = await call('PUT', 'connection', KEYS);
    expect(result.status).toBe(status);
    expect(result.body.error).toContain(words);
    expect(s.raw.prepare('SELECT COUNT(*) AS n FROM line_delivery_connections').get()).toEqual({ n: 0 });
  });

  it('形の違う値は Uber へ送らない。通信が落ちた時は「確かめられない」になる', async () => {
    expect((await call('PUT', 'connection', { ...KEYS, customerId: '../orders' })).status).toBe(400);
    expect((await call('PUT', 'connection', { ...KEYS, clientSecret: '' })).status).toBe(400);
    expect(uber.calls).toEqual([]);
    expect(await checkUberDirect(KEYS, (async () => { throw new Error('down'); }) as never)).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('終わっていない注文がある間は解除できない。解除すると鍵が消え、つないだ日だけが残る', async () => {
    await call('PUT', 'connection', KEYS);
    run("INSERT INTO rt_delivery_orders(id,account_id,store_id,service,external_order_id,order_number,status,total_amount,currency,item_count,urgency,received_at,version,created_at,updated_at,order_source) VALUES('o','shop','shop','line','o','1229-01','cooking',1000,'JPY',1,'normal',1,1,1,1,'line_direct')");
    expect((await call('GET', 'connection')).body.data.openOrders).toBe(1);
    expect((await call('DELETE', 'connection')).status).toBe(409);
    run("UPDATE rt_delivery_orders SET status='handed_over'");
    expect((await call('DELETE', 'connection')).status).toBe(200);
    expect((await call('GET', 'connection')).body.data).toMatchObject({ connected: false, customerIdTail: null, connectedAt: NOW.toISOString() });
    expect(s.raw.prepare('SELECT credentials_encrypted FROM line_delivery_connections').get()).toEqual({ credentials_encrypted: null });
  });

  it('スタッフは設定を見るだけ。利益は見られず、つなぐ・設定・受け付けの変更はできない', async () => {
    role = 'staff';
    expect((await call('GET', 'settings')).status).toBe(200);
    expect((await call('GET', 'profit?month=2026-12')).status).toBe(403);
    expect((await call('PUT', 'connection', KEYS)).status).toBe(403);
    expect((await call('DELETE', 'connection')).status).toBe(403);
    expect((await call('PUT', 'settings', {})).status).toBe(403);
    expect((await call('PUT', 'intake', { status: 'open', minutes: 0 })).status).toBe(403);
  });
});

describe('設定とメニューの値段', () => {
  it('公開中の単品だけが並び、まだ決めていない値段は最低の値段で出る', async () => {
    const data = await settings();
    expect(data.menus.map((menu: { id: string }) => menu.id)).toEqual(['curry', 'wine']);
    expect(data.menus[0]).toMatchObject({ price: 1000, linePrice: deliveryPriceFloor(1000, data), shown: false, alcohol: false });
    expect(data).toMatchObject({ version: 0, accepting: false, payments: false, legalNotice: false, ratePercent: null, store: { name: 'shop店', address: null, phone: null } });
  });

  it('保存すると次も同じ内容で開き、名前や店の値段を送っても変わらない', async () => {
    const data = await settings();
    const menus = [{ ...data.menus[0], name: '書き換え', price: 1, shown: true, linePrice: 1500, options: [{ id: 'big', name: ' 大盛り ', price: 100, soldOut: true }] }, data.menus[1]];
    const saved = await call('PUT', 'settings', { ...data, prepMinutes: 30, menus });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ version: 1, prepMinutes: 30 });
    expect(saved.body.data.menus[0]).toMatchObject({ name: 'curry', price: 1000, linePrice: 1500, shown: true, options: [{ id: 'big', name: '大盛り', price: 100, soldOut: true }] });
    expect(await settings()).toEqual(saved.body.data);
  });

  it('売り切れは、日本の日付が変わると自動で戻る', async () => {
    const data = await settings();
    await call('PUT', 'settings', { ...data, menus: data.menus.map((menu: object, index: number) => index ? menu : { ...menu, shown: true, soldOut: true, options: [{ id: 'a', name: '卵', price: 0, soldOut: true }] }) });
    vi.setSystemTime(new Date('2026-12-29T14:59:00Z'));
    expect((await settings()).menus[0]).toMatchObject({ soldOut: true, options: [{ soldOut: true }] });
    vi.setSystemTime(new Date('2026-12-29T15:00:00Z'));
    expect((await settings()).menus[0]).toMatchObject({ soldOut: false, shown: true, options: [{ soldOut: false }] });
  });

  it('先に保存した人の内容を、後の人が消さない', async () => {
    const data = await settings();
    expect((await call('PUT', 'settings', { ...data, prepMinutes: 30 })).status).toBe(200);
    const late = await call('PUT', 'settings', { ...data, prepMinutes: 40, menus: [{ ...data.menus[0], linePrice: 9999 }] });
    expect(late.status).toBe(409);
    expect(late.body.error).toContain('読み直して');
    expect(await settings()).toMatchObject({ prepMinutes: 30, menus: [{ linePrice: data.menus[0].linePrice }, {}] });
  });

  it.each([
    ['最低より安い値段', { menu: { shown: true, linePrice: 1000 } }, 'からにしてください'],
    ['お酒を出す', { wine: { shown: true, linePrice: 9000 } }, 'お酒'],
    ['名前の無い追加', { menu: { options: [{ id: 'a', name: ' ', price: 0, soldOut: false }] } }, '名前'],
    ['純利益の目標が範囲の外', { keepPercent: 40 }, '50〜100'],
    ['小数の配達料', { fee: 10.5 }, '配達料'],
    ['時刻の形', { opensAt: '25:00' }, '時間'],
    ['知らない配達料の選び方', { feeMode: 'none' }, '配達料'],
  ] as const)('%sは保存しない', async (_, change, words) => {
    const data = await settings();
    const { menu = {}, wine = {}, ...rest } = change as { menu?: object; wine?: object };
    const result = await call('PUT', 'settings', { ...data, ...rest, menus: [{ ...data.menus[0], ...menu }, { ...data.menus[1], ...wine }] });
    expect(result.status).toBe(400);
    expect(result.body.error).toContain(words);
    expect((await settings()).version).toBe(0);
  });

  it('「○円以上は0円」の額が低すぎる時は保存しない', async () => {
    const data = await settings();
    const menus = [{ ...data.menus[0], shown: true, linePrice: 1500 }];
    expect((await call('PUT', 'settings', { ...data, feeMode: 'free_over', freeOver: 100, menus })).body.error).toContain('0円になる額');
    expect((await call('PUT', 'settings', { ...data, feeMode: 'free_over', freeOver: 5000, menus })).status).toBe(200);
  });

  it('お支払いの準備が無い間は、受け付けを始められない', async () => {
    await call('PUT', 'connection', KEYS);
    const data = await settings();
    expect(data.uberDirect).toBe(true);
    const result = await call('PUT', 'settings', { ...data, accepting: true, menus: [{ ...data.menus[0], shown: true }] });
    expect(result.status).toBe(409);
    expect(result.body.error).toContain('足りないもの');
  });

  it('ほかの店のメニューの番号を送っても、保存も表示もされない', async () => {
    const data = await settings();
    const { menus: [theirs] } = (await call('GET', 'settings', undefined, 'other')).body.data;
    await call('PUT', 'settings', { ...data, menus: [{ ...theirs, shown: true, linePrice: 9000 }] });
    expect(s.raw.prepare('SELECT COUNT(*) AS n FROM line_delivery_menus').get()).toEqual({ n: 0 });
    expect((await call('GET', 'settings', undefined, 'other')).body.data.menus[0].shown).toBe(false);
  });
});

describe('受け付けの状態と受注の画面', () => {
  const intake = (status: string, minutes: number | null) => call('PUT', 'intake', { status, minutes });

  it('混雑中は1時間、お休みは選んだ時間、「あすまで」は日本の0時まで続き、過ぎると自動で戻る', async () => {
    expect((await intake('busy', 20)).body.data).toEqual({ status: 'busy', minutes: 20, until: '2026-12-29T13:00:00.000Z' });
    expect((await intake('paused', 15)).body.data).toEqual({ status: 'paused', minutes: 0, until: '2026-12-29T12:15:00.000Z' });
    expect((await intake('paused', null)).body.data).toEqual({ status: 'paused', minutes: 0, until: null });
    expect(s.raw.prepare('SELECT intake_until FROM line_delivery_settings').get()).toEqual({ intake_until: '2026-12-29T15:00:00.000Z' });
    for (const [status, minutes] of [['busy', 15], ['paused', 5], ['closed', null]] as const) expect((await intake(status, minutes)).status).toBe(400);
    expect((await intake('open', 0)).body.data).toEqual({ status: 'open', minutes: 0, until: null });
  });

  it('受け付けを変えても、書きかけの設定はそのまま保存できる', async () => {
    const data = await settings();
    await intake('busy', 10);
    expect((await call('PUT', 'settings', { ...data, prepMinutes: 25 })).body.data).toMatchObject({ version: 1, prepMinutes: 25 });
  });

  it('つないだ店の受注にだけ札が足され、オンにするまで「受け付け中」と出さない', async () => {
    const services = async () => (await (await app.request('/api/restaurant-test/delivery/orders?account_id=shop', {}, env)).json() as { services: Array<{ service: string }> }).services;
    expect((await services()).map((row) => row.service)).not.toContain('line');
    await call('PUT', 'connection', KEYS);
    expect((await services()).at(-1)).toMatchObject({ service: 'line', connectionStatus: 'connected', intake: null });
    run("INSERT INTO line_delivery_settings(account_id,store_id,accepting,updated_at) VALUES('shop','shop',1,'x')");
    expect((await services()).at(-1)).toMatchObject({ intake: { status: 'open', until: null } });
  });

  it('利益は月の形を確かめ、注文が無い間は空で返す', async () => {
    expect((await call('GET', 'profit?month=2026-12')).body.data).toEqual({ orders: [] });
    expect((await call('GET', 'profit?month=2026-13')).status).toBe(400);
  });
});
