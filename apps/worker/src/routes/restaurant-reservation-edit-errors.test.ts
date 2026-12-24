import { seedRestaurantFixture as seedRestaurantData } from '../test-utils/restaurant-fixture.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

type MockStaff = {
  id: string;
  name: string;
  role: 'owner' | 'admin' | 'staff';
  access_level: 'full' | 'read_only';
  permission_keys: string;
  assigned_line_account_id: string | null;
  can_access_descendant_accounts: number;
  tenant_id?: string | null;
};

const authMocks = vi.hoisted(() => ({
  getPlatformSetting: async () => 'false', // Explicit Off fixture for route authorization.
  getStaffByApiKey: vi.fn(async (): Promise<MockStaff | null> => null),
  getStaffByAdminSession: vi.fn(async (): Promise<MockStaff | null> => null),
  lineAccounts: [] as Array<Record<string, unknown>>,
}));

vi.mock('@line-crm/db', async () => {
  const actual = await vi.importActual<typeof import('@line-crm/db')>('@line-crm/db');
  return {
    ...actual,
    getStaffByApiKey: authMocks.getStaffByApiKey,
    getStaffByAdminSession: authMocks.getStaffByAdminSession,
    getLineAccounts: vi.fn(async () => authMocks.lineAccounts),
    getLineAccountScopeEntries: vi.fn(async () => authMocks.lineAccounts),
  };
});

const { authMiddleware, sha256Hex } = await import('../middleware/auth.js');
const { restaurantTest } = await import('./restaurant-test.js');
const { apiContractMiddleware } = await import('../middleware/api-contract.js');
type Env = import('../index.js').Env;

const here = dirname(fileURLToPath(import.meta.url));
let testDb: SqliteD1;
let env: Env['Bindings'];

const seedRestaurantFixture = (options?: Parameters<typeof seedRestaurantData>[1]) => seedRestaurantData(testDb, options);

function app() {
  const instance = new Hono<Env>();
  instance.use('*', apiContractMiddleware);
  instance.use('*', authMiddleware);
  instance.route('/', restaurantTest);
  return instance;
}

function requestWithMethod(path: string, method: string, body?: unknown, token = 'owner-key') {
  if((method==='PUT'&&path.includes('/tables/layout')||method==='PATCH'&&path.includes('/tables/'))&&body&&typeof body==='object'&&!('expectedVersion' in body)){const table=path.match(/\/tables\/([^/?]+)/)?.[1];const floor=table?testDb.raw.prepare('SELECT f.version FROM rt_floors f JOIN rt_tables t ON t.floor_id=f.id WHERE t.id=?').get(table):testDb.raw.prepare("SELECT version FROM rt_floors WHERE store_id=?").get((body as {storeId:string}).storeId);body={...body,expectedVersion:(floor as {version:number}|undefined)?.version??1}}

  const id=path.match(/^\/api\/restaurant-test\/reservations\/([^/?]+)(?:\?|$)/)?.[1];
  if(method==='PATCH'&&id&&body&&typeof body==='object'&&!('expectedVersion' in body))body={...body,expectedVersion:((testDb.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(id)) as {customer_version:number}|undefined)?.customer_version??1};

  return app().request(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, env);
}

beforeEach(() => {
  authMocks.getStaffByApiKey.mockReset();
  authMocks.getStaffByApiKey.mockResolvedValue(null);
  authMocks.getStaffByAdminSession.mockReset();
  authMocks.getStaffByAdminSession.mockResolvedValue(null);
  authMocks.lineAccounts = [
    { id: 'account-1', name: '統括', is_active: 1, channel_access_token: 'token-1' },
    { id: 'account-2', name: '店舗A', is_active: 1, channel_access_token: 'token-2' },
    { id: 'account-3', name: '店舗B', is_active: 1, channel_access_token: 'token-3' },
    { id: 'account-4', name: '予備', is_active: 1, channel_access_token: 'token-4' },
  ];
  testDb = createTestD1({ loginPolicy: 'off' });
  testDb.raw.exec(readFileSync(join(here, '../../../../packages/db/migrations/168_restaurant_test_foundation.sql'), 'utf8'));
  testDb.raw.exec(readFileSync(join(here, '../../../../packages/db/migrations/175_restaurant_terms_agreement.sql'), 'utf8'));
  // 統括ゲート（飲食店機能パック）。このAPI群自体を検証するファイルなので
  // 既定の統括には常にパックを付けておく。ゲート自体の検証（無し→404）は
  // 別のdescribeで明示的に上書きする。
  testDb.raw.prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = '00000000-0000-4000-8000-000000000001'`).run();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    endpoint: 'https://worker.example.test/webhook',
    active: true,
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  env = {
    DB: testDb.db,
    API_KEY: 'owner-key',
    IMAGES: {} as R2Bucket,
    RAW_MAIL: {} as R2Bucket,
    ASSETS: {} as Fetcher,
    RESTAURANT_INTAKE_DOMAIN: 'intake.example.test',
    DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true',
    LINE_CHANNEL_SECRET: 'unused', LINE_CHANNEL_ACCESS_TOKEN: 'unused',
    LIFF_URL: 'https://example.test', LINE_CHANNEL_ID: 'unused',
    LINE_LOGIN_CHANNEL_ID: 'unused', LINE_LOGIN_CHANNEL_SECRET: 'unused',
    WORKER_URL: 'https://worker.example.test',
    LINE_CREDENTIAL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  };
});


afterEach(() => { vi.unstubAllGlobals(); testDb.raw.close() })
it('閉店を越える電話予約は原因と直し方を返し、予約を増やさない', async () => {
  seedRestaurantFixture();
  testDb.raw.exec("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store-ginza','{}','test'); INSERT INTO rt_google_connections(id,store_id,location_name,refresh_token_enc,status) VALUES('hours','store-ginza','accounts/111/locations/store-ginza','synthetic','connected')");
  const profile = { name:'locations/store-ginza',openStatus:'OPEN',regularHoursKnown:true,
    regularHours:Object.fromEntries(['SUNDAY','MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY'].map(day=>[day,[{open:'17:00',close:'00:00'}]])),specialHours:[] };
  testDb.raw.prepare("INSERT INTO rt_google_profiles(store_id,location_name,profile_json,fingerprint,fetched_at,updated_at) VALUES('store-ginza','accounts/111/locations/store-ginza',?,'hours',datetime('now'),datetime('now'))").run(JSON.stringify({profile}));
  const response=await requestWithMethod('/api/restaurant-test/reservations/manual?account_id=account-1','POST',{
    storeId:'store-ginza',customerName:'見本',guestCount:2,source:'phone',startsAt:'2099-06-01T14:30:00Z',endsAt:'2099-06-01T16:30:00Z',notifyLine:false,
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({error:{code:'outside_opening_hours',message:'予約の開始から終了までが営業時間内に収まっていません。開始時刻を早めるか、滞在時間を短くして、閉店までに終了する日時を選んでください。'}});
  expect(testDb.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:1});
});

it('未来の来店に必要な警告情報を台帳と詳細で同じ店舗の日付から返す', async () => {
  seedRestaurantFixture();
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-12-22T16:00:00Z'));
  try {
    testDb.raw.exec("UPDATE rt_reservations SET starts_at='2026-12-29T10:00:00Z',ends_at='2026-12-29T12:00:00Z' WHERE id='reservation-ginza'");
    const expected={code:'future_reservation',requiresConfirmation:true,reservationDate:'2026-12-29',today:'2026-12-23',timezone:'Asia/Tokyo',startsAt:'2026-12-29T10:00:00Z'};
    const detail=await requestWithMethod('/api/restaurant-test/reservations/reservation-ginza?account_id=account-1','GET');
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({data:{reservation:{attendanceWarning:expected}}});
    const board=await requestWithMethod('/api/restaurant-test/board?account_id=account-1&from=2026-12-29&to=2026-12-30','GET');
    expect(board.status).toBe(200);
    expect(await board.json()).toMatchObject({data:{entries:[{id:'reservation-ginza',attendanceWarning:expected}]}});
    testDb.raw.exec("UPDATE rt_reservations SET starts_at='2026-12-23T01:00:00Z',ends_at='2026-12-23T03:00:00Z' WHERE id='reservation-ginza'");
    const today=await requestWithMethod('/api/restaurant-test/reservations/reservation-ginza?account_id=account-1','GET');
    expect(await today.json()).toMatchObject({data:{reservation:{attendanceWarning:null}}});
  } finally {vi.useRealTimers();}
});
it('空き卓の衝突符号と理由は認証と外側の応答契約を通っても届く', async () => {
  seedRestaurantFixture()
  const response = await requestWithMethod('/api/restaurant-test/reservations/reservation-ginza?account_id=account-1', 'PATCH', { guestCount: 99, expectedVersion: 1 })
  expect(response.status).toBe(409)
  const body = await response.json() as { error: { code: string; message: string; fieldErrors: unknown[]; requestId: string } }
  expect(body.error).toMatchObject({ code: 'availability_conflict', message: '人数・休業・卓の停止を確認してください', fieldErrors: [] })
  expect(body.error.requestId).toBe(response.headers.get('X-Request-ID'))
  expect(testDb.raw.prepare("SELECT guest_count,customer_version FROM rt_reservations WHERE id='reservation-ginza'").get()).toMatchObject({ guest_count: 2, customer_version: 1 })
  expect(fetch).not.toHaveBeenCalled()
})
it('入力の失敗は実際の欄名を応答する', async () => {
  seedRestaurantFixture()
  const response = await requestWithMethod('/api/restaurant-test/reservations/reservation-ginza?account_id=account-1', 'PATCH', { tableId: 'other-store-table', expectedVersion: 1 })
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({ error: { fieldErrors: [{ field: 'tableId', message: '卓が正しくありません' }] } })
  expect(fetch).not.toHaveBeenCalled()
})

it('予約の取消理由を取消状態と同時に保存し、通常の編集では保持する', async () => {
  seedRestaurantFixture()
  const path = '/api/restaurant-test/reservations/reservation-ginza?account_id=account-1'
  const invalid = await requestWithMethod(path, 'PATCH', { status: 'cancelled', cancellationReason: '  ' })
  expect(invalid.status).toBe(400)
  expect(testDb.raw.prepare('SELECT status, cancel_reason FROM rt_reservations WHERE id=?').get('reservation-ginza')).toEqual({ status: 'confirmed', cancel_reason: null })
  const cancelled = await requestWithMethod(path, 'PATCH', { status: 'cancelled', cancellationReason: '  店舗の都合  ' })
  expect(cancelled.status).toBe(200)
  expect(testDb.raw.prepare('SELECT status, cancel_reason FROM rt_reservations WHERE id=?').get('reservation-ginza')).toEqual({ status: 'cancelled', cancel_reason: '店舗の都合' })
  const edit = await requestWithMethod(path, 'PATCH', { note: '確認済み' })
  expect(edit.status).toBe(200)
  expect(testDb.raw.prepare('SELECT cancel_reason FROM rt_reservations WHERE id=?').get('reservation-ginza')).toEqual({ cancel_reason: '店舗の都合' })
})

it('一覧と日の台帳にも来店の確かめ情報を付け、来店の印がある予約には付けない', async () => {
  seedRestaurantFixture();
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-12-22T16:00:00Z'));
  try {
    testDb.raw.exec("UPDATE rt_reservations SET status='confirmed',starts_at='2026-12-29T10:00:00Z',ends_at='2026-12-29T12:00:00Z' WHERE id='reservation-ginza'");
    const expected={code:'future_reservation',requiresConfirmation:true,reservationDate:'2026-12-29',today:'2026-12-23'};
    const warnings=async()=>{
      const snapshot=await (await requestWithMethod('/api/restaurant-test/snapshot?account_id=account-1&period=all','GET')).json() as {data:{reservations:Array<{id:string;attendanceWarning?:unknown}>}};
      const day=await (await requestWithMethod('/api/restaurant-test/reservations/day?account_id=account-1&storeId=store-ginza&date=2026-12-29','GET')).json() as {data:{reservations:Array<{id:string;attendanceWarning?:unknown}>}};
      const detail=await (await requestWithMethod('/api/restaurant-test/reservations/reservation-ginza?account_id=account-1','GET')).json() as {data:{reservation:{attendanceWarning?:unknown}}};
      const board=await (await requestWithMethod('/api/restaurant-test/board?account_id=account-1&from=2026-12-29&to=2026-12-30','GET')).json() as {data:{entries:Array<{id:string;attendanceWarning?:unknown}>}};
      return [snapshot.data.reservations.find(r=>r.id==='reservation-ginza')?.attendanceWarning,day.data.reservations.find(r=>r.id==='reservation-ginza')?.attendanceWarning,detail.data.reservation.attendanceWarning,board.data.entries.find(r=>r.id==='reservation-ginza')?.attendanceWarning];
    };
    for(const warning of await warnings())expect(warning).toMatchObject(expected);
    testDb.raw.exec("INSERT INTO rt_seat_visit_marks(id,reservation_id,store_id,kind,marked_at) VALUES('mark-1','reservation-ginza','store-ginza','visited','2026-12-22T15:00:00Z')");
    expect(await warnings()).toEqual([null,null,null,null]);
  } finally {vi.useRealTimers();}
});
