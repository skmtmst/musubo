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
let tenant: string;
let impersonating: boolean;
let uber: { token: number; list: number; live?: boolean; calls: string[] };

const run = (sql: string, ...args: unknown[]) => s.raw.prepare(sql).run(...args);
const app = new Hono<Env>();
app.use('*', async (c, next) => { c.set('staff', { id: 'me', name: '担当', role, readOnly: false, tenantId: tenant, accountScope: 'all' } as never); if (impersonating) c.set('impersonation', { mode: 'write' } as never); await next(); });
app.route('/', restaurantDelivery);
async function call(method: string, path: string, body?: unknown, account = 'shop') {
  const response = await app.request(`${BASE}/${path}${path.includes('?') ? '&' : '?'}account_id=${account}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }) }, env);
  return { status: response.status, body: await response.json() as { success: boolean; error?: string; data: any } };
}
const settings = async () => (await call('GET', 'settings')).body.data;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  role = 'owner';
  tenant = TENANT;
  impersonating = false;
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
    expect(saved.body.data).toEqual({ ready: true, connected: true, broken: false, testMode: true, customerIdTail: 'abcd', connectedAt: NOW.toISOString(), openOrders: 0, otherServices: false });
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

  it('スタッフは設定を見るだけ。つなぐ・設定の変更はできない', async () => {
    role = 'staff';
    expect((await call('GET', 'settings')).status).toBe(200);
    expect((await call('PUT', 'connection', KEYS)).status).toBe(403);
    expect((await call('DELETE', 'connection')).status).toBe(403);
    expect((await call('PUT', 'settings', {})).status).toBe(403);
  });
});

describe('ほかの会社・代理ログイン・ほかの配達サービス', () => {
  it('ほかの会社の人には、つながりも設定も見せず、変えさせない', async () => {
    await call('PUT', 'connection', KEYS);
    run("INSERT INTO tenants(id,name,feature_packs) VALUES('rival','別の会社','[\"restaurant\"]')");
    tenant = 'rival';
    for (const [method, path, body] of [['GET', 'connection'], ['GET', 'settings'], ['PUT', 'connection', KEYS], ['PUT', 'settings', {}], ['DELETE', 'connection']] as const) {
      const result = await call(method, path, body);
      expect([403, 404]).toContain(result.status);
      expect(JSON.stringify(result.body)).not.toContain('abcd');
    }
    tenant = TENANT;
    expect((await call('GET', 'connection')).body.data.connected).toBe(true);
  });

  it('代理ログイン中は見るだけで、鍵も設定も変えられない', async () => {
    impersonating = true;
    expect((await call('GET', 'settings')).status).toBe(200);
    expect((await call('PUT', 'connection', KEYS)).status).toBe(403);
    expect((await call('PUT', 'settings', await settings())).status).toBe(403);
    expect((await call('DELETE', 'connection')).status).toBe(403);
    expect(uber.calls).toEqual([]);
  });

  it('お店の登録が無くても、使えない環境では「使えない」とだけ返す', async () => {
    env.LINE_DELIVERY_ENABLED = undefined;
    run("UPDATE rt_stores SET line_account_id=NULL WHERE id='other'");
    expect(await call('GET', 'connection', undefined, 'other')).toMatchObject({ status: 200, body: { data: { ready: false } } });
  });

  it('ほかの配達サービスの受注がある店は、それが分かる', async () => {
    await call('PUT', 'connection', KEYS);
    expect((await call('GET', 'connection')).body.data.otherServices).toBe(false);
    run("INSERT INTO rt_delivery_orders(id,account_id,store_id,service,external_order_id,order_number,status,total_amount,currency,item_count,urgency,received_at,version,created_at,updated_at,order_source) VALUES('u','shop','shop','demaecan','u','A1','new',1000,'JPY',1,'normal',1,1,1,1,'external')");
    expect((await call('GET', 'connection')).body.data.otherServices).toBe(true);
  });

  it('つないだことのない店の解除は、理由を取り違えない', async () => {
    expect((await call('DELETE', 'connection')).status).toBe(404);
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

  it('同じ時刻の同時の保存でも、断られた側の値段は書かれない', async () => {
    const data = await settings();
    const save = (linePrice: number) => call('PUT', 'settings', { ...data, menus: [{ ...data.menus[0], linePrice }, data.menus[1]] });
    const [first, second] = await Promise.all([save(1500), save(1600)]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect((await settings()).menus[0].linePrice).toBe(first.status === 200 ? 1500 : 1600);
  });

  it('店の値段が上がって2品とも安すぎる時も、1品ずつ直せる', async () => {
    run("INSERT INTO rt_menu_items(id,store_id,kind,name,price,status) VALUES('soup','shop','a_la_carte','soup',1000,'active')");
    const data = await settings();
    await call('PUT', 'settings', { ...data, menus: data.menus.map((menu: { alcohol: boolean }) => ({ ...menu, shown: !menu.alcohol })) });
    run("UPDATE rt_menu_items SET price=2000 WHERE id IN('curry','soup')");
    const now = await settings();
    const fix = (linePrice: number, change = {}) => ({ ...now, ...change, menus: now.menus.map((menu: { id: string }) => menu.id === 'curry' ? { ...menu, linePrice } : menu) });
    expect((await call('PUT', 'settings', fix(1600))).status).toBe(400);
    expect((await call('PUT', 'settings', fix(deliveryPriceFloor(2000, now), { keepPercent: 90 }))).status).toBe(400);
    expect((await call('PUT', 'settings', fix(deliveryPriceFloor(2000, now)))).status).toBe(200);
  });

  it('出している料理を送らずに、目標だけを変えることはできない', async () => {
    const data = await settings();
    await call('PUT', 'settings', { ...data, menus: [{ ...data.menus[0], shown: true }, data.menus[1]] });
    expect((await call('PUT', 'settings', { ...(await settings()), keepPercent: 100, menus: [] })).status).toBe(409);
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
