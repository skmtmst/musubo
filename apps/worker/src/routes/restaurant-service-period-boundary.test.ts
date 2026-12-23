import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { seedRestaurantFixture } from '../test-utils/restaurant-fixture.js';
import { restaurantTest } from './restaurant-test.js';
import { readServicePeriodBoundary } from '../services/restaurant-service-period-boundary.js';

/** 店ごとのランチ／ディナーの境目（ディナーの始まり）を手で直す。保存・読み戻し・権限・同時保存。 */
let testDb: SqliteD1;
beforeEach(() => {
  testDb = createTestD1();
  seedRestaurantFixture(testDb);
  testDb.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,liff_id)
    VALUES('account-1','管理','one','','',''),('account-2','店1','two','','','store-liff'),('account-3','店2','three','','','other-liff')`);
});
afterEach(() => testDb.raw.close());

const call = (method: string, body?: unknown, role: 'owner' | 'admin' | 'staff' = 'owner', query = 'storeId=store-ginza', viewPermissionKeys: string[] = []) => {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { id: 'env-' + role, name: '試験', role, readOnly: false, permissionKeys: [], viewPermissionKeys }); return next(); });
  app.route('/', restaurantTest);
  return app.request(`/api/restaurant-test/service-period-boundary?account_id=account-1&${query}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }, { DB: testDb.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as Env['Bindings']);
};
const put = (dinnerFromMinute: number | null, expectedRevision: number, role: 'owner' | 'admin' | 'staff' = 'owner') =>
  call('PUT', { storeId: 'store-ginza', dinnerFromMinute, expectedRevision }, role);

describe('ランチ／ディナーの境目を店ごとに手で直す', () => {
  it('保存が無い店は既定 15:00（未設定）。保存すると読み戻せて、店ごとのキーに入る。null で既定へ戻す', async () => {
    expect(await (await call('GET')).json()).toEqual({ success: true, data: { storeId: 'store-ginza', dinnerFromMinute: null, defaultDinnerFromMinute: 900, revision: 0 } });
    const saved = await put(1050, 0);
    expect(saved.status).toBe(200);
    expect(await (await call('GET')).json()).toMatchObject({ data: { dinnerFromMinute: 1050, revision: 1 } });
    expect(await readServicePeriodBoundary(testDb.db, 'store-ginza')).toEqual({ dinnerFromMinute: 1050, saved: true, revision: 1 });
    expect(testDb.raw.prepare("SELECT line_account_id,key FROM account_settings WHERE key LIKE 'restaurant.service_period_boundary:%'").all())
      .toEqual([{ line_account_id: 'account-2', key: 'restaurant.service_period_boundary:store-ginza' }]);
    expect(await readServicePeriodBoundary(testDb.db, 'store-yokohama')).toMatchObject({ saved: false, dinnerFromMinute: 900 });
    expect((await put(960, 1)).status).toBe(200);
    expect((await put(null, 2)).status).toBe(200);
    // 既定へ戻しても行は消さず版を上げる（消して作り直すと、古い版の保存が通ってしまう）。
    expect(await (await call('GET')).json()).toMatchObject({ data: { dinnerFromMinute: null, revision: 3 } });
    expect(await readServicePeriodBoundary(testDb.db, 'store-ginza')).toEqual({ dinnerFromMinute: 900, saved: false, revision: 3 });
    expect((await put(1050, 0)).status).toBe(409);
    expect((await put(1050, 3)).status).toBe(200);
  });
  it('古い版での保存は 409 で上書きしない', async () => {
    expect((await put(1050, 0)).status).toBe(200);
    const stale = await put(960, 0);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'version_conflict' });
    expect((await readServicePeriodBoundary(testDb.db, 'store-ginza')).dinnerFromMinute).toBe(1050);
    // 2回目以降の上書きも、読んだ版が古ければ止める。既定へ戻す（null）も同じ。
    expect((await put(960, 1)).status).toBe(200);
    expect((await put(1020, 1)).status).toBe(409);
    expect((await put(null, 1)).status).toBe(409);
    expect((await readServicePeriodBoundary(testDb.db, 'store-ginza'))).toMatchObject({ dinnerFromMinute: 960, revision: 2 });
  });
  it('未設定を読んだあと別の人が先に保存したら、既定へ戻す（null・版0）も 409 で上書きしない（レビュー追加1）', async () => {
    expect((await put(1050, 0)).status).toBe(200)
    const stale = await put(null, 0)
    expect(stale.status).toBe(409)
    expect(await readServicePeriodBoundary(testDb.db, 'store-ginza')).toMatchObject({ dinnerFromMinute: 1050, saved: true })
  });
  it('30分刻み・10:00〜21:00 以外は保存しない', async () => {
    for (const bad of [1045, 540, 1290, 900.5, '900']) expect((await call('PUT', { storeId: 'store-ginza', dinnerFromMinute: bad, expectedRevision: 0 })).status).toBe(400);
    expect((await call('GET')).ok).toBe(true);
    expect((await readServicePeriodBoundary(testDb.db, 'store-ginza')).saved).toBe(false);
  });
  it('在庫の閲覧鍵を持つstaffは読めるが保存できない', async () => {
    expect((await call('GET', undefined, 'staff')).status).toBe(403);
    expect((await call('GET', undefined, 'staff', 'storeId=store-ginza', ['/restaurant-test/inventory'])).status).toBe(200);
    expect((await put(1050, 0, 'staff')).status).toBe(403);
    expect((await readServicePeriodBoundary(testDb.db, 'store-ginza')).saved).toBe(false);
    expect((await put(1050, 0, 'admin')).status).toBe(200);
  });
});
