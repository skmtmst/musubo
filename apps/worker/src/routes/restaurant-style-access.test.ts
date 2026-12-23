import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sha256Hex } from '../middleware/auth.js';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { featureSettings } from './feature-settings.js';
import { restaurantTest } from './restaurant-test.js';
import { styles } from './styles.js';

let db: SqliteD1;
const owner: Env['Variables']['staff'] = {
  id: 'owner', name: 'Owner', role: 'owner', readOnly: false, tenantId: 'tenant',
};
const snapshot = '/api/restaurant-test/snapshot';
const settings = '/api/settings/features';

beforeEach(async () => {
  db = createTestD1({ foreignKeys: true });
  db.raw.exec(`
    INSERT INTO tenants(id,name) VALUES ('tenant','Tenant'), ('outside','Outside');
    INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope)
      VALUES ('owner','Owner','owner','fixture-owner','tenant','all'),
             ('limited','Limited','admin','fixture-limited','tenant','accounts');
    INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret)
      VALUES ('restaurant','tenant','test-restaurant','Restaurant','',''),
             ('sibling','tenant','test-sibling','Sibling','',''),
             ('outside','outside','test-outside','Outside','','');
    INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES ('limited','sibling','now');
    INSERT INTO rt_organizations(id,account_id,tenant_id,name) VALUES ('org','tenant','tenant','Org');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id)
      VALUES ('own-store','org','Own','own','restaurant'), ('sibling-store','org','Sibling','sibling','sibling');
  `);
  db.raw.prepare(`INSERT INTO admin_sessions(token_hash,staff_id,expires_at,selected_restaurant_store_id)
    VALUES (?,'owner','2099-01-01T00:00:00Z','sibling-store')`).run(await sha256Hex('fixture-session'));
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('Unexpected external request'))));
});

afterEach(() => { vi.unstubAllGlobals(); db.raw.close(); });

function request(path: string, options: { staff?: Env['Variables']['staff']; environment?: string; featureEnabled?: boolean; body?: unknown; method?: string } = {}) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', options.staff ?? owner); await next(); });
  app.use('/api/restaurant-test/*', featureEnforcementMiddleware);
  app.route('/', styles);
  app.route('/', featureSettings);
  app.route('/', restaurantTest);
  return app.request(path, {
    method: options.method ?? 'GET',
    headers: { Authorization: 'Bearer lh_session:fixture-session', 'Content-Type': 'application/json' },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  }, { DB: db.db, DEPLOY_ENV: options.environment ?? 'test', RESTAURANT_TEST_ENABLED: String(options.featureEnabled ?? true) } as Env['Bindings']);
}

function selectRestaurant(accountId = 'restaurant', options: { staff?: Env['Variables']['staff']; featureEnabled?: boolean; expectedVersion?: number } = {}) {
  return request(`/api/dashboard/style?account_id=${accountId}`, {
    ...options,
    method: 'PUT', body: { expectedVersion: options.expectedVersion ?? 0, style: 'restaurant', answers: { image: { mode: 'later' } } },
  });
}

it('飲食から標準へ変えた後も自分の過去予約を読み、既存予約だけ変更できる', async () => {
  db.raw.exec(`INSERT INTO rt_tables(id,store_id,code,label,seat_type,min_capacity,max_capacity) VALUES('own-table','own-store','T','卓','table',1,4);
    INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES
    ('own-res','own-store','phone','自店',2,'2026-11-29T01:00:00Z','2026-11-29T02:00:00Z','confirmed'),
    ('other-res','sibling-store','phone','別店',2,'2026-11-29T01:00:00Z','2026-11-29T02:00:00Z','confirmed');`);
  expect((await selectRestaurant()).status).toBe(200);
  db.raw.exec("UPDATE account_styles SET selection_mode='later', selected_at=NULL WHERE line_account_id='restaurant'");
  expect((await request('/api/restaurant-test/stores?account_id=restaurant')).status).toBe(200);
  db.raw.exec("UPDATE account_styles SET selection_mode='configured', selected_at='2026-11-29T00:00:00Z' WHERE line_account_id='restaurant'");
  expect((await request('/api/dashboard/style?account_id=restaurant', {
    method: 'PUT', body: { expectedVersion: 1, style: 'standard', answers: { image: { mode: 'later' } } },
  })).status).toBe(200);
  for (const path of [
    '/api/restaurant-test/stores', '/api/restaurant-test/snapshot',
    '/api/restaurant-test/reservations/day?storeId=own-store&date=2026-11-29',
    '/api/restaurant-test/reservations/own-res', '/api/restaurant-test/reservations/own-res/confirmations',
  ]) {
    const separator = path.includes('?') ? '&' : '?';
    expect((await request(`${path}${separator}account_id=restaurant`)).status, path).toBe(200);
  }
  const stores = await request('/api/restaurant-test/stores?account_id=restaurant');
  const data = await stores.json<{data:{stores:Array<{id:string}>}}>();
  expect(data.data.stores.map(s => s.id)).toEqual(['own-store']);
  expect((await request('/api/restaurant-test/reservations/other-res?account_id=restaurant')).status).toBe(404);
  for (const path of ['/reservations/manual','/reservations/walk-in','/tables','/menu']) {
    const res = await request(`/api/restaurant-test${path}?account_id=restaurant`, { method: 'POST', body: {} });
    expect([403,404], path).toContain(res.status);
  }
  for (const [method, path] of [
    ['POST','/reservations/holds'], ['POST','/reservations/own-res/attendance'],
    ['POST','/reservations/own-res/visit'], ['DELETE','/reservations/own-res/visit'], ['PATCH','/stores/own-store'],
  ]) {
    const res = await request(`/api/restaurant-test${path}?account_id=restaurant`, { method, body: {} });
    expect([403,404], `${method} ${path}`).toContain(res.status);
  }
  const updated = await request('/api/restaurant-test/reservations/own-res?account_id=restaurant', {
    method: 'PATCH', body: { expectedVersion: 1, note: '変更' },
  });
  expect(updated.status).toBe(200);
  expect((await request('/api/restaurant-test/reservations/own-res?account_id=restaurant', {
    method: 'PATCH', body: { expectedVersion: 2, status: 'cancelled' },
  })).status).toBe(200);
  expect((await request('/api/restaurant-test/reservations/own-res?account_id=restaurant', {
    method: 'PATCH', body: { expectedVersion: 3, status: 'confirmed' },
  })).status).toBe(200);
  expect((await request('/api/restaurant-test/reservations/other-res?account_id=restaurant', {
    method: 'PATCH', body: { expectedVersion: 1, note: '変更' },
  })).status).toBe(404);
  db.raw.exec("UPDATE account_styles SET selection_mode='later', selected_at=NULL WHERE line_account_id='restaurant'");
  expect((await request('/api/restaurant-test/stores?account_id=restaurant')).status).toBe(200);
  db.raw.exec("UPDATE account_styles SET selection_mode='configured', selected_at='2026-11-29T00:00:00Z' WHERE line_account_id='restaurant'");
  db.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='tenant'`);
  expect((await request('/api/restaurant-test/stores?account_id=restaurant')).status).toBe(200);
  // 旧来の統括の飲食機能は従来どおり入力検査まで進む。
  expect((await request('/api/restaurant-test/reservations/manual?account_id=restaurant', { method:'POST', body:{} })).status).toBe(400);
});

it('以前の店舗がない標準アカウントや担当外の予約は開けない', async () => {
  db.raw.exec("INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('never','tenant','never','標準','','')");
  expect((await request('/api/dashboard/style?account_id=never', {
    method: 'PUT', body: { expectedVersion: 0, style: 'standard', answers: { image: { mode: 'later' } } },
  })).status).toBe(200);
  expect((await request('/api/restaurant-test/stores?account_id=never')).status).toBe(404);
  expect((await selectRestaurant()).status).toBe(200);
  expect((await request('/api/dashboard/style?account_id=restaurant', {
    method: 'PUT', body: { expectedVersion: 1, style: 'standard', answers: { image: { mode: 'later' } } },
  })).status).toBe(200);
  const limited: Env['Variables']['staff'] = { id:'limited', name:'Limited', role:'admin', readOnly:false, tenantId:'tenant' };
  expect((await request('/api/restaurant-test/stores?account_id=restaurant', { staff:limited })).status).toBe(403);
  expect((await request('/api/restaurant-test/stores?account_id=restaurant', { featureEnabled:false })).status).toBe(404);
  db.raw.exec("INSERT INTO rt_organizations(id,account_id,tenant_id,name) VALUES('outside-org','outside','outside','Outside'); UPDATE rt_stores SET organization_id='outside-org' WHERE id='own-store'");
  expect((await request('/api/restaurant-test/stores?account_id=restaurant')).status).toBe(404);
});

it('飲食店だったことが無く予約も無い標準の店は、内部店舗があっても過去予約扱いにならない', async () => {
  // Google 連携などで rt_stores が作られた標準の店（飲食店履歴なし・予約なし）
  db.raw.exec(`
    INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret)
      VALUES ('std-google','tenant','std-google','標準Google','',''),
             ('std-with-res','tenant','std-with-res','予約残存標準','','');
    INSERT INTO rt_stores(id,organization_id,name,code,capacity,line_account_id)
      VALUES ('store-std-google','org','標準Google','line-std-google',0,'std-google'),
             ('store-std-with-res','org','予約残存標準','line-std-with-res',10,'std-with-res');
    INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status)
      VALUES ('legacy-res','store-std-with-res','phone','過去客',2,'2026-11-29T01:00:00Z','2026-11-29T02:00:00Z','confirmed');
  `);
  expect((await request('/api/dashboard/style?account_id=std-google', {
    method: 'PUT', body: { expectedVersion: 0, style: 'standard', answers: { image: { mode: 'later' } } },
  })).status).toBe(200);
  expect((await request('/api/dashboard/style?account_id=std-with-res', {
    method: 'PUT', body: { expectedVersion: 0, style: 'standard', answers: { image: { mode: 'later' } } },
  })).status).toBe(200);

  // 通常テナント：飲食店だったことが無く予約も無い店は 404、予約が残っている店は 200 + pastRestaurantReadable: true
  expect((await request('/api/restaurant-test/stores?account_id=std-google')).status).toBe(404);
  const withRes = await request('/api/restaurant-test/stores?account_id=std-with-res');
  expect(withRes.status).toBe(200);
  expect(await withRes.json()).toMatchObject({ data: { pastRestaurantReadable: true } });

  // 飲食店→標準へ変えた店（予約 0 件でも過去飲食店なので true）
  expect((await selectRestaurant()).status).toBe(200);
  expect((await request('/api/dashboard/style?account_id=restaurant', {
    method: 'PUT', body: { expectedVersion: 1, style: 'standard', answers: { image: { mode: 'later' } } },
  })).status).toBe(200);
  const former = await request('/api/restaurant-test/stores?account_id=restaurant');
  expect(former.status).toBe(200);
  expect(await former.json()).toMatchObject({ data: { pastRestaurantReadable: true } });

  // 旧来の統括設定（feature_packs=["restaurant"]）がある場合でも、
  // 飲食店だったことが無く予約も無い標準の店は pastRestaurantReadable: false を返す
  db.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='tenant'`);
  const legacyNever = await request('/api/restaurant-test/stores?account_id=std-google');
  expect(legacyNever.status).toBe(200);
  expect(await legacyNever.json()).toMatchObject({ data: { pastRestaurantReadable: false } });
  const legacyWithRes = await request('/api/restaurant-test/stores?account_id=std-with-res');
  expect(legacyWithRes.status).toBe(200);
  expect(await legacyWithRes.json()).toMatchObject({ data: { pastRestaurantReadable: true } });
  const legacyFormer = await request('/api/restaurant-test/stores?account_id=restaurant');
  expect(legacyFormer.status).toBe(200);
  expect(await legacyFormer.json()).toMatchObject({ data: { pastRestaurantReadable: true } });
});

it('飲食店を未確定のままあとで選ぶにしてから標準に変えた店は過去予約扱いにならない', async () => {
  db.raw.exec(`
    INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret)
      VALUES ('pending-rest','tenant','pending-rest','未確定飲食','','');
    INSERT INTO rt_stores(id,organization_id,name,code,capacity,line_account_id)
      VALUES ('store-pending-rest','org','未確定飲食','line-pending-rest',0,'pending-rest');
  `);

  // 一度も確定せず「あとで選ぶ」で飲食店を保存し、そのあと標準へ変更する
  expect((await request('/api/dashboard/style?account_id=pending-rest', {
    method: 'PUT', body: { expectedVersion: 0, style: 'restaurant', styleMode: 'later' },
  })).status).toBe(200);
  expect((await request('/api/restaurant-test/stores?account_id=pending-rest')).status).toBe(404);

  expect((await request('/api/dashboard/style?account_id=pending-rest', {
    method: 'PUT', body: { expectedVersion: 1, style: 'standard', answers: { image: { mode: 'later' } } },
  })).status).toBe(200);

  // 未確定の飲食店設定が account_style_preferences に退避されていても、確定履歴が無いので過去飲食店扱いしない
  expect(
    db.raw.prepare("SELECT style FROM account_style_preferences WHERE line_account_id='pending-rest' AND style='restaurant'").get(),
  ).toEqual({ style: 'restaurant' });
  expect((await request('/api/restaurant-test/stores?account_id=pending-rest')).status).toBe(404);

  // 従来設定（feature_packs=["restaurant"]）がある統括でも pastRestaurantReadable は false（帯を出さない）
  db.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='tenant'`);
  const legacyPending = await request('/api/restaurant-test/stores?account_id=pending-rest');
  expect(legacyPending.status).toBe(200);
  expect(await legacyPending.json()).toMatchObject({ data: { pastRestaurantReadable: false } });
});

it('飲食店を確定してから標準に変えた店は過去予約を読めて帯の対象になる', async () => {
  db.raw.exec(`
    INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret)
      VALUES ('confirmed-rest','tenant','confirmed-rest','確定飲食','','');
    INSERT INTO rt_stores(id,organization_id,name,code,capacity,line_account_id)
      VALUES ('store-confirmed-rest','org','確定飲食','line-confirmed-rest',10,'confirmed-rest');
    INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status)
      VALUES ('confirmed-res','store-confirmed-rest','phone','確認客',2,'2026-11-29T01:00:00Z','2026-11-29T02:00:00Z','confirmed');
  `);

  expect((await selectRestaurant('confirmed-rest')).status).toBe(200);
  expect((await request('/api/dashboard/style?account_id=confirmed-rest', {
    method: 'PUT', body: { expectedVersion: 1, style: 'standard', answers: { image: { mode: 'later' } } },
  })).status).toBe(200);

  const storesRes = await request('/api/restaurant-test/stores?account_id=confirmed-rest');
  expect(storesRes.status).toBe(200);
  expect(await storesRes.json()).toMatchObject({ data: { pastRestaurantReadable: true } });

  const reservationRes = await request('/api/restaurant-test/reservations/confirmed-res?account_id=confirmed-rest');
  expect(reservationRes.status).toBe(200);
  expect(await reservationRes.json()).toMatchObject({ data: { reservation: { id: 'confirmed-res' } } });

  db.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='tenant'`);
  const legacyConfirmed = await request('/api/restaurant-test/stores?account_id=confirmed-rest');
  expect(legacyConfirmed.status).toBe(200);
  expect(await legacyConfirmed.json()).toMatchObject({ data: { pastRestaurantReadable: true } });
});

function seedStandardStoreWithInternalRow(accountId: string) {
  db.raw.prepare(
    `INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret)
      VALUES (?,'tenant',?,?,'','')`,
  ).run(accountId, accountId, accountId);
  db.raw.prepare(
    `INSERT INTO rt_stores(id,organization_id,name,code,capacity,line_account_id)
      VALUES (?,'org',?,?,0,?)`,
  ).run(`store-${accountId}`, accountId, `line-${accountId}`, accountId);
  db.raw.prepare(
    `INSERT INTO account_styles(line_account_id,style,answers_json,selection_mode,selected_at,first_selected_at,updated_at)
      VALUES (?,'standard','{"style":{"mode":"configured","value":"standard"}}','configured','2026-11-30T00:00:00Z','2026-11-30T00:00:00Z','2026-11-30T00:00:00Z')`,
  ).run(accountId);
}

it('保存した設定（configured / restaurant）だけが残っている確定済みの店は帯の対象になる', async () => {
  seedStandardStoreWithInternalRow('pref-configured');
  db.raw.prepare(
    `INSERT INTO account_style_preferences(line_account_id,style,answers_json)
      VALUES ('pref-configured','restaurant','{"style":{"mode":"configured","value":"restaurant"}}')`,
  ).run();

  const res = await request('/api/restaurant-test/stores?account_id=pref-configured');
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ data: { pastRestaurantReadable: true } });

  db.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='tenant'`);
  const legacy = await request('/api/restaurant-test/stores?account_id=pref-configured');
  expect(legacy.status).toBe(200);
  expect(await legacy.json()).toMatchObject({ data: { pastRestaurantReadable: true } });
});

it('保存した設定の mode が manual の店は帯の対象にならない', async () => {
  seedStandardStoreWithInternalRow('pref-manual');
  db.raw.prepare(
    `INSERT INTO account_style_preferences(line_account_id,style,answers_json)
      VALUES ('pref-manual','restaurant','{"style":{"mode":"manual","value":"restaurant"}}')`,
  ).run();

  expect((await request('/api/restaurant-test/stores?account_id=pref-manual')).status).toBe(404);

  db.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='tenant'`);
  const legacy = await request('/api/restaurant-test/stores?account_id=pref-manual');
  expect(legacy.status).toBe(200);
  expect(await legacy.json()).toMatchObject({ data: { pastRestaurantReadable: false } });
});

it('保存した設定の mode が欠けている店は帯の対象にならない', async () => {
  seedStandardStoreWithInternalRow('pref-missing-mode');
  db.raw.prepare(
    `INSERT INTO account_style_preferences(line_account_id,style,answers_json)
      VALUES ('pref-missing-mode','restaurant','{}')`,
  ).run();

  expect((await request('/api/restaurant-test/stores?account_id=pref-missing-mode')).status).toBe(404);

  db.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='tenant'`);
  const legacy = await request('/api/restaurant-test/stores?account_id=pref-missing-mode');
  expect(legacy.status).toBe(200);
  expect(await legacy.json()).toMatchObject({ data: { pastRestaurantReadable: false } });
});

it('変更の記録だけがある店は帯の対象になる', async () => {
  seedStandardStoreWithInternalRow('log-only');
  db.raw.prepare(
    `INSERT INTO style_change_logs(id,line_account_id,actor_id,action,before_json,after_json,created_at)
      VALUES ('log-only-1','log-only','owner','profile.save',NULL,'{"style":"restaurant","answers":{"style":{"mode":"configured","value":"restaurant"}},"version":1}','2026-11-29T00:00:00Z')`,
  ).run();

  const res = await request('/api/restaurant-test/stores?account_id=log-only');
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ data: { pastRestaurantReadable: true } });

  db.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='tenant'`);
  const legacy = await request('/api/restaurant-test/stores?account_id=log-only');
  expect(legacy.status).toBe(200);
  expect(await legacy.json()).toMatchObject({ data: { pastRestaurantReadable: true } });
});

it('予約だけがある店は帯の対象になり予約を読める', async () => {
  seedStandardStoreWithInternalRow('reservation-only');
  db.raw.prepare(
    `INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status)
      VALUES ('res-only','store-reservation-only','phone','予約のみ客',2,'2026-11-29T01:00:00Z','2026-11-29T02:00:00Z','confirmed')`,
  ).run();

  const res = await request('/api/restaurant-test/stores?account_id=reservation-only');
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ data: { pastRestaurantReadable: true } });

  const reservationRes = await request('/api/restaurant-test/reservations/res-only?account_id=reservation-only');
  expect(reservationRes.status).toBe(200);
  expect(await reservationRes.json()).toMatchObject({ data: { reservation: { id: 'res-only' } } });

  db.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='tenant'`);
  const legacy = await request('/api/restaurant-test/stores?account_id=reservation-only');
  expect(legacy.status).toBe(200);
  expect(await legacy.json()).toMatchObject({ data: { pastRestaurantReadable: true } });
});

it('保存済みの飲食店スタイルが店舗画面と機能設定を有効にし、古い統括設定を必要としない', async () => {
  expect((await request(`${snapshot}?account_id=restaurant`)).status).toBe(404);
  db.raw.exec(`UPDATE rt_stores SET capacity=12,google_status='connected' WHERE id='own-store'`);
  db.raw.prepare(`INSERT INTO account_settings(id,line_account_id,key,value)
    VALUES ('features','restaurant','feature.settings_bundle_v1',?)`).run(JSON.stringify({
      version: 7, data: { features: { restaurant_test: false, analytics: true }, favoriteItemIds: ['custom'] },
    }));
  expect((await selectRestaurant()).status).toBe(200);
  expect(db.raw.prepare('SELECT name,capacity,google_status FROM rt_stores WHERE id=?').get('own-store'))
    .toEqual({ name: 'Own', capacity: 12, google_status: 'connected' });
  const route = await request(`${snapshot}?account_id=restaurant&tenant_id=tenant`);
  expect(route.status).toBe(200);
  expect((await route.json<{data:{stores: Array<{id:string}>}}>()).data.stores.map(store => store.id)).toEqual(['own-store']);
  const visibility = await request(`${settings}/visibility?account_id=restaurant`);
  expect((await visibility.json<{ data: { features: { restaurant_test: boolean } } }>()).data.features.restaurant_test).toBe(true);
  const config = await request(`${settings}?account_id=restaurant`);
  expect(await config.json()).toMatchObject({ data: { version: 7, features: { analytics: true, restaurant_test: true }, favoriteItemIds: ['custom'] } });
  expect((await request(`${settings}?account_id=restaurant`, {
    method: 'PUT', body: { expectedVersion: 7, reason: '設定を見直す', features: { restaurant_test: true } },
  })).status).toBe(200);
  expect((await request('/api/dashboard/style/summary?account_id=restaurant&style=restaurant')).status).toBe(200);
});

it('飲食店の保存から統括と空の内部店舗を用意し、座席管理を開ける', async () => {
  db.raw.exec(`INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope)
    VALUES ('outside-owner','Outside Owner','owner','fixture-outside-owner','outside','all')`);
  const staff = { ...owner, id: 'outside-owner', tenantId: 'outside' };
  expect((await selectRestaurant('outside')).status).toBe(404);
  expect((await selectRestaurant('outside', { staff, expectedVersion: 1 })).status).toBe(409);
  expect(db.raw.prepare('SELECT id FROM rt_organizations WHERE tenant_id=?').get('outside')).toBeUndefined();

  expect((await selectRestaurant('outside', { staff })).status).toBe(200);
  const store = db.raw.prepare(`SELECT s.id,s.name,s.code,s.capacity,s.line_status,s.google_status,o.tenant_id
    FROM rt_stores s JOIN rt_organizations o ON o.id=s.organization_id WHERE s.line_account_id=?`).get('outside') as { id: string };
  expect(store).toEqual({ id: expect.any(String), name: 'Outside', code: 'line-outside', capacity: 0,
    line_status: 'unconfigured', google_status: 'unconfigured', tenant_id: 'outside' });
  const result = await request(`${snapshot}?account_id=outside`, { staff });
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ data: { stores: [{ id: store.id, capacity: 0 }], tables: [] } });
  expect((await request('/api/restaurant-test/tables?account_id=outside', {
    staff, method: 'POST',
    body: { storeId: store.id, code: '01', label: 'テーブル1', seatType: 'table', minCapacity: 1, maxCapacity: 2 },
  })).status).toBe(201);
  expect((await selectRestaurant('outside', { staff, expectedVersion: 1 })).status).toBe(200);
  expect(db.raw.prepare('SELECT COUNT(*) AS count FROM rt_stores WHERE line_account_id=?').get('outside')).toEqual({ count: 1 });
  expect(db.raw.prepare('SELECT COUNT(*) AS count FROM line_accounts WHERE tenant_id=?').get('outside')).toEqual({ count: 1 });
  expect(db.raw.prepare('SELECT COUNT(*) AS count FROM rt_organization_agreements').get()).toEqual({ count: 0 });
  expect(fetch).not.toHaveBeenCalled();
});

it('並行する飲食店の保存は同じ版を一度だけ確定する', async () => {
  db.raw.exec(`INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret)
    VALUES ('fresh','tenant','test-fresh','Fresh','','')`);
  const results = await Promise.all([selectRestaurant('fresh'), selectRestaurant('fresh')]);
  expect(results.map(result => result.status).sort()).toEqual([200, 409]);
  expect(db.raw.prepare('SELECT COUNT(*) AS count FROM rt_stores WHERE line_account_id=?').get('fresh')).toEqual({ count: 1 });
  expect(db.raw.prepare('SELECT version FROM account_styles WHERE line_account_id=?').get('fresh')).toEqual({ version: 1 });
});

it('あとで選ぶを保存しても内部店舗を作らない', async () => {
  db.raw.exec(`INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret)
    VALUES ('fresh','tenant','test-fresh','Fresh','','')`);
  expect((await request('/api/dashboard/style?account_id=fresh', {
    method: 'PUT', body: { expectedVersion: 0, style: 'restaurant', styleMode: 'later' },
  })).status).toBe(200);
  expect(db.raw.prepare('SELECT 1 FROM rt_stores WHERE line_account_id=?').get('fresh')).toBeUndefined();
});

it('内部店舗を保存できない場合は飲食店スタイルも確定しない', async () => {
  db.raw.exec(`INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope)
    VALUES ('outside-owner','Outside Owner','owner','fixture-outside-owner','outside','all');
    CREATE TEMP TRIGGER reject_outside_store BEFORE INSERT ON rt_stores WHEN NEW.line_account_id='outside'
    BEGIN SELECT RAISE(ABORT, 'fixture_store_insert_failed'); END`);
  const staff = { ...owner, id: 'outside-owner', tenantId: 'outside' };
  expect((await selectRestaurant('outside', { staff })).status).toBe(503);
  expect(db.raw.prepare('SELECT id FROM rt_organizations WHERE tenant_id=?').get('outside')).toBeUndefined();
  expect(db.raw.prepare('SELECT style FROM account_styles WHERE line_account_id=?').get('outside')).toBeUndefined();
});

it.each([false, true])('新規店舗のウィザードで同じ登録済みLINEを結び、卓を作成できる（従来設定あり: %s）', async (legacy) => {
  if (legacy) db.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='tenant'`);
  db.raw.exec(`INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret)
    VALUES ('fresh','tenant','test-fresh','Fresh','','')`);
  expect((await selectRestaurant('fresh', { featureEnabled: false })).status).toBe(200);
  const path = '/api/restaurant-test/stores/connect?account_id=fresh';
  const input = { name: '新しい店', alias: 'fresh', channelId: 'test-fresh', channelSecret: 'fixture-correct' };
  if (!legacy) {
    expect((await request(path, { method: 'POST', body: { ...input, channelId: 'test-sibling' } })).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  }

  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (String(url).endsWith('/v2/oauth/accessToken')) {
      const payload = new URLSearchParams(String(init?.body));
      if (payload.get('client_secret') !== 'fixture-correct') return new Response(null, { status: 401 });
      return Response.json({ access_token: 'fixture-token', expires_in: 600 });
    }
    return Response.json({ displayName: '新しい店のLINE' });
  });
  expect((await request(path, { method: 'POST', body: { ...input, channelSecret: 'fixture-incorrect' } })).status).toBe(400);
  expect(db.raw.prepare('SELECT 1 FROM rt_stores WHERE line_account_id=?').get('fresh')).toBeUndefined();
  const result = await request(path, { method: 'POST', body: input });
  expect(result.status).toBe(201);
  const { data } = await result.json<{ data: { store: { id: string } } }>();
  expect(db.raw.prepare('SELECT line_account_id FROM rt_stores WHERE id=?').get(data.store.id)).toEqual({ line_account_id: 'fresh' });
  expect(db.raw.prepare('SELECT COUNT(*) AS count FROM line_accounts WHERE tenant_id=?').get('tenant')).toEqual({ count: 3 });
  expect((await request(path, { method: 'POST', body: input })).status).toBe(409);
  expect((await request(`/api/restaurant-test/stores/${data.store.id}/select?account_id=fresh`, { method: 'POST' })).status).toBe(200);

  const table = { code: '01', label: 'テーブル1', seatType: 'table', minCapacity: 1, maxCapacity: 2 };
  const tablePath = '/api/restaurant-test/tables?account_id=fresh';
  expect((await request(tablePath, { method: 'POST', body: { ...table, storeId: 'sibling-store' } })).status).toBe(400);
  expect((await request(tablePath, { method: 'POST', body: { ...table, storeId: data.store.id } })).status).toBe(201);
  const saved = await request(`${snapshot}?account_id=fresh`);
  expect(await saved.json()).toMatchObject({ data: { tables: [{ store_id: data.store.id, code: '01' }] } });
});

it('同じ統括でも別のLINEや店舗、セッションに残った別店舗を使えない', async () => {
  expect((await selectRestaurant()).status).toBe(200);
  expect((await request(`${snapshot}?account_id=sibling`)).status).toBe(404);
  expect((await request(`${snapshot}?account_id=restaurant&tenant_id=outside`)).status).toBe(403);
  expect((await request(`${snapshot}?tenant_id=tenant`)).status).toBe(404);
  expect((await request(`${snapshot}?account_id=restaurant`, { staff: { ...owner, id: 'limited', role: 'admin' } })).status).toBe(403);
  const stores = await request('/api/restaurant-test/stores?account_id=restaurant');
  expect((await stores.json<{data:{stores: Array<{id:string}>}}>()).data.stores.map(store => store.id)).toEqual(['own-store']);
  const context = await request('/api/restaurant-test/store-context?account_id=restaurant');
  expect(await context.json()).toMatchObject({ data: { selectedStore: null } });
  expect((await request('/api/restaurant-test/stores/sibling-store/select?account_id=restaurant', { method: 'POST' })).status).toBe(403);
  expect((await request('/api/restaurant-test/seat-waitlist?account_id=restaurant&storeId=sibling-store')).status).toBe(400);
  expect((await request(`${snapshot}?account_id=restaurant`, { environment: 'prod' })).status).toBe(404);
});

it('本番でも「使い方」で飲食店を選んだアカウントだけが使え、選んでいないアカウントと別の統括は使えない', async () => {
  const environment = 'production';
  expect((await request(`${snapshot}?account_id=restaurant`, { environment })).status).toBe(404);
  const chosen = await request('/api/dashboard/style?account_id=restaurant', {
    environment, method: 'PUT', body: { expectedVersion: 0, style: 'restaurant', answers: { image: { mode: 'later' } } },
  });
  expect(chosen.status).toBe(200);
  expect((await request(`${snapshot}?account_id=restaurant`, { environment })).status).toBe(200);
  expect((await request(`${snapshot}?account_id=sibling`, { environment })).status).toBe(404);
  expect((await request(`${snapshot}?account_id=outside`, { environment })).status).not.toBe(200);
  expect((await request(`${snapshot}?account_id=restaurant`, { environment, featureEnabled: false })).status).toBe(404);
});

it('本番では、統括の許可があっても飲食店を選んでいないアカウントには開かない', async () => {
  const environment = 'production';
  db.raw.exec("UPDATE tenants SET feature_packs='[\"restaurant\"]'");
  expect((await request(`${snapshot}?account_id=restaurant`)).status).toBe(200);
  for (const path of [`${snapshot}?account_id=restaurant`, `${snapshot}?account_id=sibling`, '/api/restaurant-test/stores?tenant_id=tenant']) {
    expect((await request(path, { environment })).status, path).toBe(404);
  }
  const chosen = await request('/api/dashboard/style?account_id=restaurant', {
    environment, method: 'PUT', body: { expectedVersion: 0, style: 'restaurant', answers: { image: { mode: 'later' } } },
  });
  expect(chosen.status).toBe(200);
  expect((await request(`${snapshot}?account_id=restaurant`, { environment })).status).toBe(200);
  expect((await request(`${snapshot}?account_id=sibling`, { environment })).status).toBe(404);
});

it.each([['統括の許可なし', '[]'], ['統括の許可あり', '["restaurant"]']])('本番で、機能設定を保存した後に飲食店を選んでも使える（%s）', async (_, packs) => {
  const environment = 'production';
  db.raw.prepare('UPDATE tenants SET feature_packs=?').run(packs);
  db.raw.prepare(`INSERT INTO account_settings(id,line_account_id,key,value) VALUES('bundle','restaurant','feature.settings_bundle_v1',?)`)
    .run(JSON.stringify({ version: 1, data: { features: { restaurant_test: false, broadcasts: false }, sidebarOrder: null, sidebarItemOrder: null } }));
  const chosen = await request('/api/dashboard/style?account_id=restaurant', {
    environment, method: 'PUT', body: { expectedVersion: 0, style: 'restaurant', answers: { image: { mode: 'later' } } },
  });
  expect(chosen.status).toBe(200);
  expect((await request(`${snapshot}?account_id=restaurant`, { environment })).status).toBe(200);
  const saved = db.raw.prepare("SELECT value FROM account_settings WHERE key='feature.settings_bundle_v1' AND line_account_id='restaurant'").get() as { value: string };
  expect(JSON.parse(saved.value).data.features).toMatchObject({ restaurant_test: true, broadcasts: false });
  expect(db.raw.prepare("SELECT feature_packs FROM tenants WHERE id='tenant'").get()).toEqual({ feature_packs: '["restaurant"]' });
});

it('本番では、選んだアカウントを使って同じ統括の選んでいない店へ書き込めない', async () => {
  const environment = 'production';
  db.raw.exec("UPDATE tenants SET feature_packs='[\"restaurant\"]'");
  expect((await request('/api/dashboard/style?account_id=restaurant', {
    environment, method: 'PUT', body: { expectedVersion: 0, style: 'restaurant', answers: { image: { mode: 'later' } } },
  })).status).toBe(200);
  const response = await request('/api/restaurant-test/tables?account_id=restaurant', {
    environment, method: 'POST', body: { storeId: 'sibling-store', code: 'X1', label: '卓', seatType: 'table', minCapacity: 1, maxCapacity: 2 },
  });
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(db.raw.prepare("SELECT COUNT(*) n FROM rt_tables WHERE store_id='sibling-store'").get()).toEqual({ n: 0 });
});
