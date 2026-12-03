import { registerRestaurantMenuConfirmationTests } from '../test-utils/restaurant-menu-confirmation.js';
import { seedRestaurantFixture as seedRestaurantData } from '../test-utils/restaurant-fixture.js';
import { publishScenarioVersion } from '@line-crm/db';
import { checkRestaurantMenuMedia, checkRestaurantMenuPrice } from '../test-utils/restaurant-menu-media.js';
import { seedNoticeFriend } from '../test-utils/restaurant-test-fixture-helpers.js';
import { requestRestaurantFollowupApproval } from '../services/restaurant-followup.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
const { scenarios } = await import('./scenarios.js');
type Env = import('../index.js').Env;

const here = dirname(fileURLToPath(import.meta.url));
let testDb: SqliteD1;
let env: Env['Bindings'];

const seedRestaurantFixture = (options?: Parameters<typeof seedRestaurantData>[1]) => seedRestaurantData(testDb, options);

function app() {
  const instance = new Hono<Env>();
  instance.use('*', authMiddleware);
  instance.route('/', restaurantTest);
  return instance;
}

function request(path: string, body?: unknown) {
  return requestAs(path, 'owner-key', body);
}

function requestAs(path: string, token: string, body?: unknown) {
  return app().request(path, body === undefined ? {
    headers: { Authorization: `Bearer ${token}` },
  } : {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, env);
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

async function createAdminSession(token = 'restaurant-session'): Promise<string> {
  authMocks.getStaffByAdminSession.mockResolvedValue({
    id: 'owner-session', name: 'Owner', role: 'owner', access_level: 'full',
    permission_keys: '[]', assigned_line_account_id: null,
    can_access_descendant_accounts: 1,
  });
  testDb.raw.prepare(
    'INSERT INTO admin_sessions (token_hash, staff_id, expires_at) VALUES (?, ?, ?)',
  ).run(await sha256Hex(token), 'owner-session', '2099-01-01T00:00:00.000Z');
  return `${ADMIN_SESSION_PREFIX}${token}`;
}

const ADMIN_SESSION_PREFIX = 'lh_session:';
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

describe('外部予約の匿名化保護', () => {
  it.each(['restaurant_board', 'reszaiko'])('%s の同期は匿名化済み予約の個人情報を復元しない', async (provider) => {
    seedRestaurantFixture();
    const store = testDb.raw.prepare("SELECT id FROM rt_stores WHERE code = 'GINZA'").get() as { id: string };
    const reservation = { externalId: 'SYNC-PRIVACY', customerName: '元 太郎', customerPhone: '09012345678',
      lineUid: 'U-original', allergyNote: 'えび', note: '個人メモ', guestCount: 2,
      startsAt: '2026-09-11T10:00:00.000Z', endsAt: '2026-09-11T12:00:00.000Z',
      sourceUpdatedAt: '2026-09-10T00:00:00.000Z' };
    const send = (eventId: string, data: typeof reservation & { status?: string }) => request('/api/restaurant-test/inbound/reservations?account_id=account-1', { storeId: store.id, provider, eventId, reservation: data });
    expect((await send('privacy-first', reservation)).status).toBe(201);
    testDb.raw.prepare("UPDATE rt_reservations SET customer_name='削除済みのお客さま', customer_phone=NULL, line_uid=NULL, allergy_note=NULL, note=NULL WHERE store_id=? AND source=? AND external_id=?").run(store.id, provider, reservation.externalId);
    const newer = { ...reservation, customerName: '再登録 太郎', customerPhone: '08012345678', lineUid: 'U-new', allergyNote: '卵', note: '再登録メモ', guestCount: 4, startsAt: '2026-09-12T10:00:00.000Z', endsAt: '2026-09-12T12:00:00.000Z', status: 'cancelled', sourceUpdatedAt: '2026-09-11T00:00:00.000Z' };
    expect((await send('privacy-second', newer)).status).toBe(201);
    const row = testDb.raw.prepare('SELECT customer_name,customer_phone,line_uid,allergy_note,note,guest_count,starts_at,status FROM rt_reservations WHERE store_id=? AND source=? AND external_id=?').get(store.id, provider, reservation.externalId);
    expect(row).toMatchObject({ customer_name: '削除済みのお客さま', customer_phone: null, line_uid: null, allergy_note: null, note: null, guest_count: 4, starts_at: newer.startsAt, status: 'cancelled' });
    expect(testDb.raw.prepare('SELECT payload_json FROM rt_sync_events WHERE store_id=? AND provider=? AND external_event_id=?').get(store.id, provider, 'privacy-second')).toEqual({ payload_json: '{}' });
  });

  it.each(['restaurant_board', 'reszaiko'])('%s の同期は店が匿名化予約の名前を変えても個人情報を戻さない', async provider => {
    seedRestaurantFixture();
    const store = testDb.raw.prepare("SELECT id FROM rt_stores WHERE code = 'GINZA'").get() as { id: string };
    const reservation = { externalId: 'SYNC-EDIT', customerName: '元 太郎', customerPhone: '09012345678', lineUid: 'U-original', allergyNote: 'えび', note: '秘密', guestCount: 2, startsAt: '2026-09-11T10:00:00.000Z', endsAt: '2026-09-11T12:00:00.000Z', sourceUpdatedAt: '2026-09-10T00:00:00.000Z' };
    const send = (eventId: string, data: typeof reservation) => request('/api/restaurant-test/inbound/reservations?account_id=account-1', { storeId: store.id, provider, eventId, reservation: data });
    expect((await send('edit-first', reservation)).status).toBe(201);
    testDb.raw.prepare("UPDATE rt_reservations SET customer_anonymized=1, customer_name='削除済みのお客さま', customer_phone=NULL, line_uid=NULL, allergy_note=NULL, note=NULL WHERE store_id=? AND source=? AND external_id=?").run(store.id, provider, reservation.externalId);
    const row = testDb.raw.prepare('SELECT id FROM rt_reservations WHERE store_id=? AND source=? AND external_id=?').get(store.id, provider, reservation.externalId) as { id: string };
    expect((await requestWithMethod(`/api/restaurant-test/reservations/${row.id}?account_id=account-1`, 'PATCH', { customerName: '店舗が編集した名前', allergyNote: '店舗が聞き直したアレルギー', note: '店舗のメモ' })).status).toBe(200);
    expect((await send('edit-second', { ...reservation, customerName: '戻してはいけない名前', guestCount: 4, sourceUpdatedAt: '2026-09-11T00:00:00.000Z' })).status).toBe(201);
    expect(testDb.raw.prepare('SELECT customer_name,customer_phone,line_uid,allergy_note,note,guest_count,customer_anonymized FROM rt_reservations WHERE id=?').get(row.id)).toEqual({ customer_name: '店舗が編集した名前', customer_phone: null, line_uid: null, allergy_note: '店舗が聞き直したアレルギー', note: '店舗のメモ', guest_count: 4, customer_anonymized: 1 });
  });

  it('匿名化していない予約は外部同期で個人情報も更新する', async () => {
    seedRestaurantFixture();
    const store = testDb.raw.prepare("SELECT id FROM rt_stores WHERE code = 'GINZA'").get() as { id: string };
    const reservation = { externalId: 'SYNC-NORMAL', customerName: '元 太郎', customerPhone: '09012345678', lineUid: 'U-original', allergyNote: 'えび', note: '元メモ', guestCount: 2, startsAt: '2026-09-11T10:00:00.000Z', endsAt: '2026-09-11T12:00:00.000Z', sourceUpdatedAt: '2026-09-10T00:00:00.000Z' };
    const send = (eventId: string, data: typeof reservation) => request('/api/restaurant-test/inbound/reservations?account_id=account-1', { storeId: store.id, provider: 'restaurant_board', eventId, reservation: data });
    expect((await send('normal-first', reservation)).status).toBe(201);
    const newer = { ...reservation, customerName: '変更 花子', customerPhone: '08012345678', lineUid: 'U-new', allergyNote: '卵', note: '新メモ', guestCount: 3, sourceUpdatedAt: '2026-09-11T00:00:00.000Z' };
    expect((await send('normal-second', newer)).status).toBe(201);
    expect(testDb.raw.prepare('SELECT customer_name,customer_phone,line_uid,allergy_note,note,guest_count FROM rt_reservations WHERE store_id=? AND source=? AND external_id=?').get(store.id, 'restaurant_board', reservation.externalId)).toMatchObject({ customer_name: newer.customerName, customer_phone: newer.customerPhone, line_uid: newer.lineUid, allergy_note: newer.allergyNote, note: newer.note, guest_count: 3 });
  });

  it.each([
    { initialName: '削除済みのお客さま', marker: 0, expected: 1 },
    { initialName: '店が変更した名前', marker: 1, expected: 1 },
    { initialName: '通常の予約', marker: 0, expected: 0 },
  ])('店が予約名を編集すると旧形式の印も保護する: $initialName', async ({ initialName, marker, expected }) => {
    seedRestaurantFixture();
    testDb.raw.prepare("UPDATE rt_reservations SET customer_name=?,customer_anonymized=? WHERE id='reservation-ginza'").run(initialName, marker);
    const response = await requestWithMethod('/api/restaurant-test/reservations/reservation-ginza?account_id=account-1', 'PATCH', { customerName: '店が再編集' });
    expect(response.status).toBe(200);
    expect(testDb.raw.prepare("SELECT customer_name,customer_anonymized FROM rt_reservations WHERE id='reservation-ginza'").get()).toEqual({ customer_name: '店が再編集', customer_anonymized: expected });
  });

});
