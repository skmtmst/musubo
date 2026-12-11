import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { seedRestaurantFixture } from '../test-utils/restaurant-fixture.js';

const accounts = [
  { id: 'account-1', name: '統括', is_active: 1, channel_access_token: 'token-1' },
  { id: 'account-2', name: '店舗A', is_active: 1, channel_access_token: 'token-2' },
];
vi.mock('@line-crm/db', async () => {
  const actual = await vi.importActual<typeof import('@line-crm/db')>('@line-crm/db');
  return { ...actual, getStaffByApiKey: vi.fn(async () => null), getStaffByAdminSession: vi.fn(async () => null),
    getLineAccounts: vi.fn(async () => accounts), getLineAccountScopeEntries: vi.fn(async () => accounts) };
});

const { authMiddleware } = await import('../middleware/auth.js');
const { restaurantTest } = await import('./restaurant-test.js');
type Env = import('../index.js').Env;
let database: SqliteD1;
let env: Env['Bindings'];
beforeEach(() => {
  database = createTestD1({ loginPolicy: 'off' });
  database.raw.prepare(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id=?`)
    .run('00000000-0000-4000-8000-000000000001');
  seedRestaurantFixture(database);
  env = { DB: database.db, API_KEY: 'owner-key', DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as Env['Bindings'];
});
afterEach(() => database.raw.close());

function request(path: string, method = 'GET', body?: unknown) {
  const app = new Hono<Env>();
  app.use('*', authMiddleware);
  app.route('/', restaurantTest);
  return app.request(path, { method, headers: { Authorization: 'Bearer owner-key', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) }, env);
}

it('Google接続後は特別営業時間を指定日の正として返し、旧時間への編集と失効時の代用を止める', async () => {
  const path = '/api/restaurant-test/opening-hours?account_id=account-1&storeId=store-ginza';
  const oldHours = Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: weekday === 0 ? [] : [{ opensAt: '17:00', closesAt: '23:00' }] }));
  expect((await request(path, 'PUT', { storeId: 'store-ginza', hours: oldHours, expectedVersion: 0 })).status).toBe(200);
  const location = 'accounts/111/locations/222';
  database.raw.prepare(`INSERT INTO rt_google_connections(id,store_id,line_account_id,location_name,refresh_token_enc,status)
    VALUES(?,?,?,?,?,?)`).run('google-1', 'store-ginza', 'account-2', location, 'encrypted', 'connected');
  const regularHours = Object.fromEntries(['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY']
    .map(day => [day, [{ open: '10:00', close: '19:00' }]]));
  database.raw.prepare(`INSERT INTO rt_google_profiles(store_id,location_name,profile_json,fingerprint,fetched_at,updated_at)
    VALUES(?,?,?,?,?,?)`).run('store-ginza', location, JSON.stringify({ profile: {
      name: 'locations/222', openStatus: 'OPEN', regularHours,
      specialHours: [{ date: '2026-11-10', closed: true, periods: [] }],
    } }), 'fingerprint', '2026-11-10T00:00:00Z', '2026-11-10T00:00:00Z');
  const weekly = (await (await request(path)).json() as any).data;
  expect(weekly.hours[2].periods).toEqual([{ opensAt: '10:00', closesAt: '19:00' }]);
  const special = (await (await request(`${path}&date=2026-11-10`)).json() as any).data;
  expect(special.hours[2].periods).toEqual([]);
  expect((await request(path, 'PUT', { storeId: 'store-ginza', hours: oldHours, expectedVersion: 1 })).status).toBe(409);
  expect((await request(`${path}&date=invalid`)).status).toBe(400);
  database.raw.prepare("UPDATE rt_google_connections SET status='expired' WHERE store_id='store-ginza'").run();
  expect((await (await request(path)).json() as any).data.hours).toBeNull();
});

const hoursPath = '/api/restaurant-test/opening-hours?account_id=account-1&storeId=store-ginza';
it('未設定と手入力の全休・営業を区別する', async () => {
  expect((await (await request(hoursPath)).json() as any).data.hoursStatus).toBe('unconfigured');
  const hours = Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [] as { opensAt: string; closesAt: string }[] }));
  await request(hoursPath, 'PUT', { storeId: 'store-ginza', hours, expectedVersion: 0 });
  expect((await (await request(hoursPath)).json() as any).data.hoursStatus).toBe('closed');
  hours[1].periods = [{ opensAt: '10:00', closesAt: '19:00' }];
  await request(hoursPath, 'PUT', { storeId: 'store-ginza', hours, expectedVersion: 1 });
  expect((await (await request(hoursPath)).json() as any).data.hoursStatus).toBe('available');
});
it.each([
  ['connected', 'OPEN', true, 'available'],
  ['connected', 'OPEN', false, 'closed'],
  ['connected', 'CLOSED_TEMPORARILY', false, 'temporarily_closed'],
  ['connected', 'CLOSED_PERMANENTLY', false, 'permanently_closed'],
  ['expired', 'OPEN', true, 'unavailable'],
  ['disconnected', 'OPEN', true, 'unavailable'],
  ['no_permission', 'OPEN', true, 'unavailable'],
  ['pending_location', 'OPEN', true, 'unavailable'],
] as const)('Google %s/%s/%s を %s と返す（予約側の設定と一致する）', async (status, openStatus, hasHours, expected) => {
  const location = 'accounts/111/locations/222';
  database.raw.prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES(?,?,'google_business')").run('store-ginza', JSON.stringify(Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [] }))));
  database.raw.prepare(`INSERT INTO rt_google_connections(id,store_id,location_name,refresh_token_enc,status) VALUES(?,?,?,?,?)`)
    .run('google-1', 'store-ginza', location, 'encrypted', status);
  const regularHours = Object.fromEntries(['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY']
    .map(day => [day, hasHours ? [{ open: '10:00', close: '19:00' }] : []]));
  database.raw.prepare(`INSERT INTO rt_google_profiles(store_id,location_name,profile_json,fingerprint,fetched_at,updated_at) VALUES(?,?,?,?,?,?)`)
    .run('store-ginza', location, JSON.stringify({ profile: { name: 'locations/222', openStatus, regularHours, regularHoursKnown: true, specialHours: [] } }), 'fp', '2026-12-11', '2026-12-11');
  const data = (await (await request(hoursPath)).json() as any).data;
  expect(data.hoursStatus).toBe(expected);
  if (expected === 'unavailable') expect(data.hours).toBeNull();
  if (expected === 'available') {
    database.raw.prepare('DELETE FROM rt_opening_hours_settings WHERE store_id=?').run('store-ginza');
    expect((await (await request(hoursPath)).json() as any).data).toMatchObject({ hours: null, hoursStatus: 'unavailable' });
  }
});
it('取得できないGoogleの写しを、以前の手入力の全休で代用しない', async () => {
  await request(hoursPath, 'PUT', { storeId: 'store-ginza', hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [] })), expectedVersion: 0 });
  database.raw.prepare(`INSERT INTO rt_google_connections(id,store_id,location_name,refresh_token_enc,status) VALUES(?,?,?,?,?)`)
    .run('google-1', 'store-ginza', 'accounts/111/locations/222', 'encrypted', 'connected');
  const data = (await (await request(hoursPath)).json() as any).data;
  expect(data.hoursStatus).toBe('unavailable');
  expect(data.hours).toBeNull();
});
