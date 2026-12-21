import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { seedRestaurantFixture } from '../test-utils/restaurant-fixture.js';
import { styleRows } from '../services/style-booking-rows.js';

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

const { authMiddleware } = await import('../middleware/auth.js');
const { restaurantTest } = await import('./restaurant-test.js');
type Env = import('../index.js').Env;

let testDb: SqliteD1;
let env: Env['Bindings'];

function app() {
  const instance = new Hono<Env>();
  instance.use('*', authMiddleware);
  instance.route('/', restaurantTest);
  return instance;
}

function requestAs(path: string, token: string, method = 'GET', body?: unknown) {
  return app().request(
    path,
    {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );
}

beforeEach(() => {
  authMocks.getStaffByApiKey.mockReset();
  authMocks.getStaffByApiKey.mockResolvedValue(null);
  authMocks.getStaffByAdminSession.mockReset();
  authMocks.getStaffByAdminSession.mockResolvedValue(null);
  authMocks.lineAccounts = [
    { id: 'account-1', name: '統括', is_active: 1, channel_access_token: 'token-1' },
    { id: 'account-2', name: '店舗A', is_active: 1, channel_access_token: 'token-2' },
  ];
  testDb = createTestD1({ loginPolicy: 'off' });
  testDb.raw.prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = '00000000-0000-4000-8000-000000000001'`).run();
  seedRestaurantFixture(testDb);
  env = {
    DB: testDb.db,
    API_KEY: 'owner-key',
    IMAGES: {} as R2Bucket,
    RAW_MAIL: {} as R2Bucket,
    ASSETS: {} as Fetcher,
    RESTAURANT_INTAKE_DOMAIN: 'intake.example.test',
    DEPLOY_ENV: 'test',
    RESTAURANT_TEST_ENABLED: 'true',
    LINE_CHANNEL_SECRET: 'unused',
    LINE_CHANNEL_ACCESS_TOKEN: 'unused',
    LIFF_URL: 'https://example.test',
    LINE_CHANNEL_ID: 'unused',
    LINE_LOGIN_CHANNEL_ID: 'unused',
    LINE_LOGIN_CHANNEL_SECRET: 'unused',
    WORKER_URL: 'https://worker.example.test',
    LINE_CREDENTIAL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  };
});

describe('飲食店予約の入口「その他」（経路=手動・入口=その他）', () => {
  it('既存行の entry_point を NULL のまま保ち、その他での保存・読み直し・編集後も保持する', async () => {
    const existing = testDb.raw
      .prepare("SELECT source, entry_point FROM rt_reservations WHERE id = 'reservation-ginza'")
      .get() as { source: string; entry_point: string | null };
    expect(existing.entry_point).toBeNull();

    const createRes = await requestAs(
      '/api/restaurant-test/reservations/manual?account_id=account-1',
      'owner-key',
      'POST',
      {
        storeId: 'store-ginza',
        source: 'manual',
        entryPoint: 'other',
        customerName: 'その他 予約客',
        guestCount: 2,
        startsAt: '2026-10-15T09:00:00.000Z',
        endsAt: '2026-10-15T11:00:00.000Z',
      },
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; source: string; entryPoint: string | null };
    };
    expect(created.data.source).toBe('manual');
    expect(created.data.entryPoint).toBe('other');

    const dbRow = testDb.raw
      .prepare('SELECT source, entry_point FROM rt_reservations WHERE id = ?')
      .get(created.data.id) as { source: string; entry_point: string | null };
    expect(dbRow).toEqual({ source: 'manual', entry_point: 'other' });

    // 日別予約・スナップショット・盤・業種ダッシュボード行の読み直しですべて entry_point / entryPoint が返る
    const dayRes = await requestAs(
      '/api/restaurant-test/reservations/day?account_id=account-1&storeId=store-ginza&date=2026-10-15',
      'owner-key',
    );
    expect(dayRes.status).toBe(200);
    const dayBody = (await dayRes.json()) as {
      data: { reservations: Array<{ id: string; source: string; entry_point: string | null }> };
    };
    expect(dayBody.data.reservations.find((r) => r.id === created.data.id)).toMatchObject({
      source: 'manual',
      entry_point: 'other',
    });

    const boardRes = await requestAs(
      '/api/restaurant-test/board?account_id=account-1&storeId=store-ginza&from=2026-10-15T00:00:00.000Z&to=2026-10-16T00:00:00.000Z',
      'owner-key',
    );
    expect(boardRes.status).toBe(200);
    const boardBody = (await boardRes.json()) as {
      data: { entries: Array<{ id: string; source: string; entryPoint: string | null }> };
    };
    expect(boardBody.data.entries.find((e) => e.id === created.data.id)).toMatchObject({
      source: 'manual',
      entryPoint: 'other',
    });

    const dashboardRows = await styleRows(testDb.db, 'account-2', 'restaurant', ['restaurant']);
    expect(dashboardRows.find((r) => r.id === created.data.id)).toMatchObject({
      source: 'manual',
      entryPoint: 'other',
    });
    expect(dashboardRows.find((r) => r.id === 'reservation-ginza')?.entryPoint).toBeNull();

    // 予約内容の変更（PATCH）後も source=manual, entry_point=other が消えない
    const patchRes = await requestAs(
      `/api/restaurant-test/reservations/${created.data.id}?account_id=account-1`,
      'owner-key',
      'PATCH',
      { expectedVersion: 1, customerName: 'その他 変更後' },
    );
    expect(patchRes.status).toBe(200);
    const afterPatch = testDb.raw
      .prepare('SELECT customer_name, source, entry_point FROM rt_reservations WHERE id = ?')
      .get(created.data.id) as { customer_name: string; source: string; entry_point: string | null };
    expect(afterPatch).toEqual({
      customer_name: 'その他 変更後',
      source: 'manual',
      entry_point: 'other',
    });
  });

  it('閲覧のみ権限では「その他」予約の読み出しはでき、新規保存は 403 で拒否する', async () => {
    authMocks.getStaffByApiKey.mockResolvedValue({
      id: 'viewer-1',
      name: '閲覧スタッフ',
      role: 'staff',
      access_level: 'read_only',
      permission_keys: '[]',
      assigned_line_account_id: null,
      can_access_descendant_accounts: 1,
      tenant_id: '00000000-0000-4000-8000-000000000001',
    });
    testDb.raw
      .prepare(
        `INSERT INTO rt_reservations (id, store_id, source, entry_point, customer_name, guest_count, starts_at, ends_at, status)
         VALUES ('r-other-view', 'store-ginza', 'manual', 'other', '閲覧確認客', 2, '2026-10-16T09:00:00.000Z', '2026-10-16T11:00:00.000Z', 'confirmed')`,
      )
      .run();

    const readRes = await requestAs(
      '/api/restaurant-test/reservations/day?account_id=account-1&storeId=store-ginza&date=2026-10-16',
      'viewer-api-key',
    );
    expect(readRes.status).toBe(200);
    const readBody = (await readRes.json()) as {
      data: { reservations: Array<{ id: string; source: string; entry_point: string | null }> };
    };
    expect(readBody.data.reservations.find((r) => r.id === 'r-other-view')).toMatchObject({
      source: 'manual',
      entry_point: 'other',
    });

    const beforeCount = (testDb.raw.prepare('SELECT COUNT(*) AS n FROM rt_reservations').get() as { n: number }).n;
    const writeRes = await requestAs(
      '/api/restaurant-test/reservations/manual?account_id=account-1',
      'viewer-api-key',
      'POST',
      {
        storeId: 'store-ginza',
        source: 'manual',
        entryPoint: 'other',
        customerName: '作成拒否',
        guestCount: 2,
        startsAt: '2026-10-16T11:00:00.000Z',
        endsAt: '2026-10-16T13:00:00.000Z',
      },
    );
    expect(writeRes.status).toBe(403);
    const afterCount = (testDb.raw.prepare('SELECT COUNT(*) AS n FROM rt_reservations').get() as { n: number }).n;
    expect(afterCount).toBe(beforeCount);
  });

  it('不正な entryPoint や電話経路との矛盾指定は 400 で拒否し、DB 制約でも空文字を許さない', async () => {
    const beforeCount = (testDb.raw.prepare('SELECT COUNT(*) AS n FROM rt_reservations').get() as { n: number }).n;

    const badEntry = await requestAs(
      '/api/restaurant-test/reservations/manual?account_id=account-1',
      'owner-key',
      'POST',
      {
        storeId: 'store-ginza',
        source: 'manual',
        entryPoint: 'unknown_entry',
        customerName: '不正入口',
        guestCount: 2,
        startsAt: '2026-10-17T09:00:00.000Z',
        endsAt: '2026-10-17T11:00:00.000Z',
      },
    );
    expect(badEntry.status).toBe(400);

    const phoneWithOther = await requestAs(
      '/api/restaurant-test/reservations/manual?account_id=account-1',
      'owner-key',
      'POST',
      {
        storeId: 'store-ginza',
        source: 'phone',
        entryPoint: 'other',
        customerName: '電話と矛盾',
        guestCount: 2,
        startsAt: '2026-10-17T09:00:00.000Z',
        endsAt: '2026-10-17T11:00:00.000Z',
      },
    );
    expect(phoneWithOther.status).toBe(400);

    const afterCount = (testDb.raw.prepare('SELECT COUNT(*) AS n FROM rt_reservations').get() as { n: number }).n;
    expect(afterCount).toBe(beforeCount);

    expect(() =>
      testDb.raw
        .prepare(
          `INSERT INTO rt_reservations (id, store_id, source, entry_point, customer_name, guest_count, starts_at, ends_at, status)
           VALUES ('r-empty-ep', 'store-ginza', 'manual', '', '空文字不可', 2, '2026-10-17T09:00:00.000Z', '2026-10-17T11:00:00.000Z', 'confirmed')`,
        )
        .run(),
    ).toThrow();
  });
});
