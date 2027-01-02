import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { restaurantDelivery } from './restaurant-delivery.js';

const tenant = '00000000-0000-4000-8000-000000000001';
const now = new Date('2026-10-23T03:00:00.000Z');
let database: SqliteD1;
let env: Env['Bindings'];
let transport: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  database = createTestD1({ loginPolicy: 'off' });
  database.raw.prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = ?`).run(tenant);
  database.raw.prepare(`INSERT INTO line_accounts
    (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
    VALUES ('delivery-account', 'delivery-channel', '店舗', 'test-token', 'test-secret', 1, ?)`).run(tenant);
  database.raw.prepare(`INSERT INTO rt_organizations (id, account_id, tenant_id, name)
    VALUES ('delivery-org', 'delivery-account', ?, '統括')`).run(tenant);
  database.raw.prepare(`INSERT INTO rt_stores
    (id, organization_id, name, code, area, capacity, status, line_account_id)
    VALUES ('delivery-store', 'delivery-org', '店舗', 'DELIVERY', '東京', 20, 'active', 'delivery-account')`).run();
  env = { DB: database.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as Env['Bindings'];
  transport = vi.fn(() => { throw new Error('Unexpected external request'); });
  vi.stubGlobal('fetch', transport);
});

afterEach(() => {
  expect(transport).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  database.raw.close();
});

/** 上流の認証を重ねず、実際のrouteへ登録された店舗・環境ゲートを確かめる。 */
function read(query = 'account_id=delivery-account') {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', { id: 'env-owner', name: '運営', role: 'owner', readOnly: false, tenantId: tenant });
    return next();
  });
  app.route('/', restaurantDelivery);
  return app.request(`/api/restaurant-test/delivery/orders?${query}`, {}, env);
}

function seedOrder(id: string, status: string, receivedAt: number): void {
  database.raw.prepare(`INSERT INTO rt_delivery_orders
    (id, account_id, store_id, service, external_order_id, order_number, status,
     total_amount, currency, item_count, pickup_method, wanted_at, urgency,
     received_at, version, created_at, updated_at)
    VALUES (?, 'delivery-account', 'delivery-store', 'demaecan', ?, ?, ?,
      1000, 'JPY', 1, '配達', ?, 'normal', ?, 1, ?, ?)`)
    .run(id, `external-${id}`, `#${id}`, status, receivedAt + 1800,
      receivedAt, receivedAt, receivedAt);
}

describe('registered delivery access boundary', () => {
  it('keeps the read routes and protected write routes registered', () => {
    for (const [method,paths] of [
      ['POST',['/api/restaurant-test/delivery/orders/:id/accept','/api/restaurant-test/delivery/orders/:id/cancel','/api/restaurant-test/delivery/menu-items/bulk-sold-out','/api/restaurant-test/delivery/intake/stop']],
      ['GET',['/api/restaurant-test/delivery/orders','/api/restaurant-test/delivery/orders/:id','/api/restaurant-test/delivery/history','/api/restaurant-test/delivery/menu-items']],
    ] as const) for(const path of paths)expect(restaurantDelivery.routes.some(route=>route.method===method&&route.path===path)).toBe(true);
  });

  it('keeps a valid same-tenant store readable', async () => {
    const response = await read();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true, orders: [] });
  });

  it('keeps ready orders actionable without counting them as handed over', async () => {
    const nowSec = Math.floor(now.getTime() / 1000);
    seedOrder('order-new', 'new', nowSec - 60);
    seedOrder('order-cooking', 'cooking', nowSec - 60);
    seedOrder('order-ready-yesterday', 'ready', nowSec - 26 * 60 * 60);
    seedOrder('order-handed-over', 'handed_over', nowSec - 60);

    const cookingResponse = await read('account_id=delivery-account&tab=cooking');
    expect(cookingResponse.status).toBe(200);
    const cookingBody = (await cookingResponse.json()) as {
      kpis: { handedOverCount: number };
      tabCounts: { all: number; new: number; cooking: number; handed_over: number };
      orders: Array<{ id: string; status: string; statusLabel: string }>;
    };
    expect(cookingBody.kpis.handedOverCount).toBe(1);
    expect(cookingBody.tabCounts).toEqual({ all: 4, new: 1, cooking: 2, handed_over: 1 });
    expect(cookingBody.orders.map((order) => order.id).sort()).toEqual([
      'order-cooking',
      'order-ready-yesterday',
    ]);
    expect(cookingBody.orders.find((order) => order.status === 'ready')).toMatchObject({
      statusLabel: '準備完了',
    });

    const handedOverResponse = await read('account_id=delivery-account&tab=handed_over');
    expect(handedOverResponse.status).toBe(200);
    const handedOverBody = (await handedOverResponse.json()) as {
      orders: Array<{ id: string }>;
    };
    expect(handedOverBody.orders.map((order) => order.id)).toEqual(['order-handed-over']);

    const allResponse = await read('account_id=delivery-account&tab=all');
    expect(allResponse.status).toBe(200);
    const allBody = (await allResponse.json()) as { orders: Array<{ id: string }> };
    expect(allBody.orders.map((order) => order.id).sort()).toEqual([
      'order-cooking',
      'order-handed-over',
      'order-new',
      'order-ready-yesterday',
    ]);
  });

  it.each(['production', 'unknown'])('keeps %s closed even with an enabled flag', async (environment) => {
    env.DEPLOY_ENV = environment;
    expect((await read()).status).toBe(404);
  });

  it('keeps the environment switch off', async () => {
    env.RESTAURANT_TEST_ENABLED = 'false';
    expect((await read()).status).toBe(404);
  });

  it('requires the current restaurant feature pack', async () => {
    database.raw.prepare(`UPDATE tenants SET feature_packs = '[]' WHERE id = ?`).run(tenant);
    expect((await read()).status).toBe(404);
  });

  it('keeps an account without a linked store unavailable', async () => {
    database.raw.prepare('DELETE FROM rt_stores WHERE id = ?').run('delivery-store');
    const response=await read();
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({error:'このLINEアカウントに店舗が紐付いていません'});
  });

  it('rejects a requested tenant different from the authenticated tenant', async () => {
    expect((await read('account_id=delivery-account&tenant_id=other-tenant')).status).toBe(403);
  });

  it('rejects an account outside the current visible scope', async () => {
    expect((await read('account_id=other-account')).status).toBe(403);
  });

  it('本番では統括の許可によらず、飲食店を選んだアカウントだけに開く', async () => {
    env.DEPLOY_ENV = 'production';
    expect((await read()).status).toBe(404);
    database.raw.prepare(`UPDATE tenants SET feature_packs = '[]' WHERE id = ?`).run(tenant);
    database.raw.exec(`INSERT INTO account_styles(line_account_id,style,selection_mode,selected_at,updated_at)
      VALUES ('delivery-account','restaurant','configured','2026-10-23T00:00:00Z','2026-10-23T00:00:00Z')`);
    expect((await read()).status).toBe(200);
    env.DEPLOY_ENV = 'test';
    expect((await read()).status).toBe(404);
  });

  it('200件を超える注文一覧と注文履歴を offset で漏れなくたどれる', async () => {
    const nowSec = Math.floor(now.getTime() / 1000);
    const tx = database.raw.transaction(() => {
      for (let index = 0; index < 205; index += 1) {
        seedOrder(`ord-${String(index).padStart(3, '0')}`, 'new', nowSec - index);
      }
    });
    tx();

    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.set('staff', { id: 'env-owner', name: '運営', role: 'owner', readOnly: false, tenantId: tenant });
      return next();
    });
    app.route('/', restaurantDelivery);

    const firstOrdersRes = await app.request(
      '/api/restaurant-test/delivery/orders?account_id=delivery-account&tab=new',
      {},
      env,
    );
    expect(firstOrdersRes.status).toBe(200);
    const firstOrdersBody = (await firstOrdersRes.json()) as {
      hasMore: boolean;
      tabCounts: { new: number };
      orders: Array<{ id: string }>;
    };
    expect(firstOrdersBody.tabCounts.new).toBe(205);
    expect(firstOrdersBody.hasMore).toBe(true);
    expect(firstOrdersBody.orders).toHaveLength(200);

    const secondOrdersRes = await app.request(
      '/api/restaurant-test/delivery/orders?account_id=delivery-account&tab=new&offset=200',
      {},
      env,
    );
    expect(secondOrdersRes.status).toBe(200);
    const secondOrdersBody = (await secondOrdersRes.json()) as {
      hasMore: boolean;
      orders: Array<{ id: string }>;
    };
    expect(secondOrdersBody.hasMore).toBe(false);
    expect(secondOrdersBody.orders.map((item) => item.id)).toEqual([
      'ord-200',
      'ord-201',
      'ord-202',
      'ord-203',
      'ord-204',
    ]);
    expect(new Set([...firstOrdersBody.orders, ...secondOrdersBody.orders].map((item) => item.id)).size).toBe(205);

    const firstHistoryRes = await app.request(
      '/api/restaurant-test/delivery/history?account_id=delivery-account&from=2026-10-23&to=2026-10-23',
      {},
      env,
    );
    expect(firstHistoryRes.status).toBe(200);
    const firstHistoryBody = (await firstHistoryRes.json()) as {
      hasMore: boolean;
      totals: { count: number };
      orders: Array<{ id: string }>;
    };
    expect(firstHistoryBody.totals.count).toBe(205);
    expect(firstHistoryBody.hasMore).toBe(true);
    expect(firstHistoryBody.orders).toHaveLength(200);

    const secondHistoryRes = await app.request(
      '/api/restaurant-test/delivery/history?account_id=delivery-account&from=2026-10-23&to=2026-10-23&offset=200',
      {},
      env,
    );
    expect(secondHistoryRes.status).toBe(200);
    const secondHistoryBody = (await secondHistoryRes.json()) as {
      hasMore: boolean;
      orders: Array<{ id: string }>;
    };
    expect(secondHistoryBody.hasMore).toBe(false);
    expect(secondHistoryBody.orders.map((item) => item.id)).toEqual([
      'ord-200',
      'ord-201',
      'ord-202',
      'ord-203',
      'ord-204',
    ]);

    const badOffsetRes = await app.request(
      '/api/restaurant-test/delivery/orders?account_id=delivery-account&tab=new&offset=-1',
      {},
      env,
    );
    expect(badOffsetRes.status).toBe(400);

    const badLimitRes = await app.request(
      '/api/restaurant-test/delivery/orders?account_id=delivery-account&tab=new&limit=0',
      {},
      env,
    );
    expect(badLimitRes.status).toBe(400);
  });

  it('見ている1ページ分だけを limit/offset で返し、注文減少で offset が総数を超えても最終ページへ寄せて未受付注文を隠さない', async () => {
    const nowSec = Math.floor(now.getTime() / 1000);
    for (let index = 0; index < 21; index += 1) {
      seedOrder(`p-${String(index + 1).padStart(2, '0')}`, 'new', nowSec - index);
    }

    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.set('staff', { id: 'env-owner', name: '運営', role: 'owner', readOnly: false, tenantId: tenant });
      return next();
    });
    app.route('/', restaurantDelivery);

    const page2Before = await app.request(
      '/api/restaurant-test/delivery/orders?account_id=delivery-account&tab=new&limit=20&offset=20',
      {},
      env,
    );
    expect(page2Before.status).toBe(200);
    const bodyBefore = (await page2Before.json()) as {
      total: number;
      limit: number;
      offset: number;
      page: number;
      hasMore: boolean;
      tabCounts: { new: number };
      orders: Array<{ id: string }>;
    };
    expect(bodyBefore).toMatchObject({
      total: 21,
      limit: 20,
      offset: 20,
      page: 2,
      hasMore: false,
      tabCounts: { new: 21 },
    });
    expect(bodyBefore.orders.map((item) => item.id)).toEqual(['p-21']);

    // 別端末で先頭2件が受け付け済みになり新着が19件へ減った状態で page=2 (offset=20) を再読込
    database.raw
      .prepare(`UPDATE rt_delivery_orders SET status = 'cooking' WHERE id IN ('p-01', 'p-02')`)
      .run();

    const page2AfterShrink = await app.request(
      '/api/restaurant-test/delivery/orders?account_id=delivery-account&tab=new&limit=20&offset=20',
      {},
      env,
    );
    expect(page2AfterShrink.status).toBe(200);
    const bodyAfter = (await page2AfterShrink.json()) as {
      total: number;
      offset: number;
      page: number;
      tabCounts: { new: number };
      orders: Array<{ id: string }>;
    };
    expect(bodyAfter.tabCounts.new).toBe(19);
    expect(bodyAfter.total).toBe(19);
    expect(bodyAfter.offset).toBe(0);
    expect(bodyAfter.page).toBe(1);
    expect(bodyAfter.orders).toHaveLength(19);
    expect(bodyAfter.orders[0]?.id).toBe('p-03');
    expect(bodyAfter.orders[18]?.id).toBe('p-21');

    // 検索・並び順（古い順）もサーバー側で動作する
    const oldestSearchRes = await app.request(
      '/api/restaurant-test/delivery/orders?account_id=delivery-account&tab=new&sort=oldest&q=p-2&limit=20',
      {},
      env,
    );
    expect(oldestSearchRes.status).toBe(200);
    const oldestSearchBody = (await oldestSearchRes.json()) as {
      total: number;
      orders: Array<{ id: string }>;
    };
    expect(oldestSearchBody.total).toBe(2);
    expect(oldestSearchBody.orders.map((item) => item.id)).toEqual(['p-21', 'p-20']);
  });

  it('読み取り途中で他端末が受付や状態変更を行っても件数・タブ数・一覧ページが食い違わず空ページにならない', async () => {
    const t = Math.floor(now.getTime() / 1000);
    for (let index = 0; index < 21; index += 1) {
      seedOrder(`race-${index}`, 'new', t - index);
    }
    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.set('staff', { id: 'env-owner', name: '運営', role: 'owner', readOnly: false, tenantId: tenant });
      return next();
    });
    app.route('/', restaurantDelivery);

    const original = database.db.prepare.bind(database.db);
    let changed = false;
    database.db.prepare = ((sql: string) => {
      if (sql.includes('SELECT * FROM rt_delivery_orders') && sql.includes('LIMIT ? OFFSET ?') && !changed) {
        changed = true;
        database.raw.prepare("UPDATE rt_delivery_orders SET status='cooking' WHERE id='race-0'").run();
      }
      return original(sql);
    }) as typeof database.db.prepare;
    try {
      const response = await app.request(
        '/api/restaurant-test/delivery/orders?account_id=delivery-account&tab=new&limit=20&offset=20',
        {},
        env,
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        total: number;
        selectableCount: number;
        offset: number;
        page: number;
        hasMore: boolean;
        tabCounts: { new: number; cooking: number };
        orders: Array<{ id: string }>;
      };
      expect(changed).toBe(true);
      expect(body.orders.length).toBeGreaterThan(0);
      expect(body.orders).toHaveLength(20);
      expect(body.total).toBe(20);
      expect(body.selectableCount).toBe(20);
      expect(body.tabCounts.new).toBe(20);
      expect(body.tabCounts.cooking).toBe(1);
      expect(body.offset).toBe(0);
      expect(body.page).toBe(1);
      expect(body.hasMore).toBe(false);
    } finally {
      database.db.prepare = original;
    }

    let historyChanged = false;
    database.db.prepare = ((sql: string) => {
      if (sql.includes('SELECT * FROM rt_delivery_orders') && sql.includes('LIMIT ? OFFSET ?') && !historyChanged) {
        historyChanged = true;
        database.raw.prepare("UPDATE rt_delivery_orders SET received_at = 0 WHERE id='race-1'").run();
      }
      return original(sql);
    }) as typeof database.db.prepare;
    try {
      const todayText = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(now);
      const historyRes = await app.request(
        `/api/restaurant-test/delivery/history?account_id=delivery-account&from=${todayText}&to=${todayText}&limit=20&offset=20`,
        {},
        env,
      );
      expect(historyRes.status).toBe(200);
      const historyBody = (await historyRes.json()) as {
        total: number;
        offset: number;
        page: number;
        hasMore: boolean;
        totals: { count: number; byService: Array<{ count: number }> };
        orders: Array<{ id: string }>;
      };
      expect(historyChanged).toBe(true);
      expect(historyBody.orders.length).toBeGreaterThan(0);
      expect(historyBody.orders).toHaveLength(20);
      expect(historyBody.total).toBe(20);
      expect(historyBody.totals.count).toBe(20);
      expect(historyBody.totals.byService.reduce((sum, item) => sum + item.count, 0)).toBe(20);
      expect(historyBody.offset).toBe(0);
      expect(historyBody.page).toBe(1);
      expect(historyBody.hasMore).toBe(false);
    } finally {
      database.db.prepare = original;
    }
  });
});
