import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { restaurantTest } from './restaurant-test.js';
import { styles } from './styles.js';

const calls = vi.hoisted(() => ({
  process: vi.fn(async () => undefined),
  promote: vi.fn(async () => ({ promoted: false, reason: 'empty' as const })),
}));
vi.mock('../services/waitlist-tick.js', async original => ({
  ...await original<typeof import('../services/waitlist-tick.js')>(),
  processBookingWaitlists: calls.process,
}));
vi.mock('../services/restaurant-seat-waitlist.js', async original => ({
  ...await original<typeof import('../services/restaurant-seat-waitlist.js')>(),
  promoteSeatWaitlist: calls.promote,
}));

let fixture: SqliteD1;
beforeEach(() => {
  fixture = createTestD1({ foreignKeys: true });
  fixture.raw.exec(`INSERT INTO tenants(id,name) VALUES('tenant','統括');
    INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope) VALUES('owner','管理者','owner','fixture','tenant','all');
    INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('account','tenant','channel','店','','');
    INSERT INTO rt_organizations(id,account_id,tenant_id,name) VALUES('org','tenant','tenant','組織');
    INSERT INTO rt_stores(id,organization_id,line_account_id,name,code) VALUES('store','org','account','店','S');
    INSERT INTO rt_tables(id,store_id,code,label,seat_type,min_capacity,max_capacity) VALUES('table','store','T','卓','table',1,4);
    INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,table_id)
      VALUES('reservation','store','phone','客',2,'2027-01-01T01:00:00Z','2027-01-01T02:00:00Z','confirmed','table');
    INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,identity_key)
      VALUES('waiting','store','2027-01-01T01:00:00Z','2027-01-01T02:00:00Z',2,'待ちの見本','waiting');`);
  calls.process.mockClear(); calls.promote.mockClear();
});
afterEach(() => { fixture.raw.close(); vi.unstubAllGlobals(); });

function app() {
  const result = new Hono<Env>();
  result.use('*', async (c, next) => {
    c.set('staff', { id:'owner', name:'管理者', role:'owner', readOnly:false, tenantId:'tenant' });
    await next();
  });
  result.use('/api/restaurant-test/*', featureEnforcementMiddleware);
  result.route('/', styles);
  result.route('/', restaurantTest);
  return result;
}
function request(path: string, method: string, body: unknown) {
  return app().request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    { DB: fixture.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as Env['Bindings']);
}
async function select(style: string, expectedVersion: number) {
  return request('/api/dashboard/style?account_id=account', 'PUT', { style, expectedVersion, answers: { image: { mode:'later' } } });
}
async function cancel() {
  return request('/api/restaurant-test/reservations/reservation?account_id=account', 'PATCH', { expectedVersion:1, status:'cancelled' });
}

it('別スタイルへの変更後は、取消してもキャンセル待ちの繰り上げを実行しない', async () => {
  expect((await select('restaurant', 0)).status).toBe(200);
  expect((await select('standard', 1)).status).toBe(200);
  expect((await cancel()).status).toBe(200);
  expect.soft(calls.process).not.toHaveBeenCalled();
  expect.soft(calls.promote).not.toHaveBeenCalled();
  expect(fixture.raw.prepare("SELECT status FROM rt_reservations WHERE id='reservation'").get()).toEqual({status:'cancelled'});
});

it('飲食店では、取消後のキャンセル待ち処理を引き続き実行する', async () => {
  expect((await select('restaurant', 0)).status).toBe(200);
  expect((await cancel()).status).toBe(200);
  expect(calls.promote).toHaveBeenCalledTimes(1);
  expect(calls.process).toHaveBeenCalledTimes(1);
});

it('別スタイルへの変更後は、既存予約の変更でも待機者を繰り上げない', async () => {
  expect((await select('restaurant', 0)).status).toBe(200);
  expect((await select('standard', 1)).status).toBe(200);
  const response = await request('/api/restaurant-test/reservations/reservation?account_id=account', 'PATCH', { expectedVersion:1, note:'修正' });
  expect(response.status).toBe(200);
  expect(calls.process).not.toHaveBeenCalled();
  expect(calls.promote).not.toHaveBeenCalled();
});

it('別スタイルでも既存予約1件を除く空き照会は許可し、新規用の照会は許可しない', async () => {
  expect((await select('restaurant',0)).status).toBe(200);
  expect((await select('standard',1)).status).toBe(200);
  const path='/api/restaurant-test/availability?account_id=account&storeId=store&startsAt=2027-01-01T01:00:00Z&endsAt=2027-01-01T02:00:00Z&guestCount=2';
  const read=(suffix:string) => app().request(path+suffix,{}, {DB:fixture.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings']);
  expect((await read('')).status).toBe(404);
  expect((await read('&excludeReservationId=')).status).toBe(404);
  expect((await read('&excludeReservationId=missing')).status).toBe(404);
  const response=await read('&excludeReservationId=reservation');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({data:{tables:[expect.objectContaining({id:'table'})]}});
  expect(calls.process).not.toHaveBeenCalled();
});


it('待機者がいない取消は、空の共通キュー掃討を実行しない',async()=>{
  fixture.raw.exec('DELETE FROM rt_seat_waitlist');
  expect((await select('restaurant',0)).status).toBe(200);
  expect((await cancel()).status).toBe(200);
  expect(calls.promote).toHaveBeenCalledTimes(1);
  expect(calls.process).not.toHaveBeenCalled();
});
