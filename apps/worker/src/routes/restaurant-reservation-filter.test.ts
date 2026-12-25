import { seedRestaurantFixture as seedRestaurantData } from '../test-utils/restaurant-fixture.js';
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
  account_scope?: 'all' | 'accounts';
  permission_keys: string;
  view_permission_keys?: string | null;
  assigned_line_account_id: string | null;
  can_access_descendant_accounts: number;
  tenant_id?: string | null;
  tenant_status?: 'active' | 'suspended' | 'archived';
};

const authMocks = vi.hoisted(() => ({
  getPlatformSetting: async () => 'false',
  getStaffByApiKey: vi.fn(async (_db: unknown, _key: string): Promise<MockStaff | null> => null),
  getStaffByAdminSession: vi.fn(async (_db: unknown, _hash: string): Promise<MockStaff | null> => null),
  lineAccounts: [] as Array<Record<string, unknown>>,
}));

vi.mock('@line-crm/db', async () => {
  const actual = await vi.importActual<typeof import('@line-crm/db')>('@line-crm/db');
  return {
    ...actual,
    getStaffByApiKey: authMocks.getStaffByApiKey,
    getStaffByAdminSession: authMocks.getStaffByAdminSession,
    getLineAccounts: vi.fn(async () => authMocks.lineAccounts),
    getLineAccountScopeEntries: vi.fn(async (_db: unknown, tenantId?: string | null) =>
      tenantId ? authMocks.lineAccounts.filter((a) => (a.tenant_id ?? '00000000-0000-4000-8000-000000000001') === tenantId) : authMocks.lineAccounts,
    ),
  };
});

const { authMiddleware, sha256Hex } = await import('../middleware/auth.js');
const { restaurantTest } = await import('./restaurant-test.js');
const { getTodaySeatReservations } = await import('./booking/today-data.js');
type Env = import('../index.js').Env;

const DEFAULT_TENANT = '00000000-0000-4000-8000-000000000001';
const OTHER_TENANT = '00000000-0000-4000-8000-000000000099';

const here = dirname(fileURLToPath(import.meta.url));
let testDb: SqliteD1;
let env: Env['Bindings'];

function app() {
  const instance = new Hono<Env>();
  instance.use('*', authMiddleware);
  instance.route('/', restaurantTest);
  return instance;
}

function request(path: string, options: { token?: string; method?: string; body?: unknown } = {}) {
  const token = options.token ?? 'owner-key';
  return app().request(path, {
    method: options.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  }, env);
}

beforeEach(() => {
  authMocks.getStaffByApiKey.mockReset().mockResolvedValue(null);
  authMocks.getStaffByAdminSession.mockReset().mockResolvedValue(null);
  authMocks.lineAccounts = [
    { id: 'account-1', tenant_id: DEFAULT_TENANT, name: '統括', is_active: 1, channel_access_token: 'token-1' },
    { id: 'account-2', tenant_id: DEFAULT_TENANT, name: '店舗A', is_active: 1, channel_access_token: 'token-2' },
    { id: 'account-3', tenant_id: DEFAULT_TENANT, name: '店舗B', is_active: 1, channel_access_token: 'token-3' },
  ];
  testDb = createTestD1({ loginPolicy: 'off' });
  testDb.raw.exec(readFileSync(join(here, '../../../../packages/db/migrations/168_restaurant_test_foundation.sql'), 'utf8'));
  testDb.raw.exec(readFileSync(join(here, '../../../../packages/db/migrations/175_restaurant_terms_agreement.sql'), 'utf8'));
  testDb.raw.prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = ?`).run(DEFAULT_TENANT);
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
  seedRestaurantData(testDb);
});

/**
 * 同じ名前・同じ電話番号の予約を、
 * (1) 自店舗（account-2）
 * (2) 同じ統括の別店舗・別LINEアカウント（account-3）
 * (3) 同じ統括のLINEアカウント未紐付け別店舗
 * (4) 別の統括・別テナント・別LINEアカウントの店舗（account-other-tenant）
 * の4箇所に用意する。
 */
function seedIdenticalCustomerAcrossBoundaries() {
  const stores = testDb.raw.prepare('SELECT id, organization_id, line_account_id FROM rt_stores ORDER BY code').all() as Array<{
    id: string;
    organization_id: string;
    line_account_id: string | null;
  }>;
  const storeOwn = stores.find((s) => s.line_account_id === 'account-2')!;
  const storeOtherAccount = stores.find((s) => s.line_account_id === 'account-3')!;
  const storeUnlinkedId = 'store-unlinked-same-org';
  testDb.raw.prepare(
    `INSERT INTO rt_stores (id, organization_id, name, code, line_account_id, status)
     VALUES (?, ?, '同統括・未連携店', 'UNLINK-99', NULL, 'active')`,
  ).run(storeUnlinkedId, storeOwn.organization_id);

  // 別の統括（別テナント・別組織・別LINEアカウント・別店舗）を作成
  testDb.raw.prepare(
    `INSERT INTO tenants (id, name, feature_packs) VALUES (?, '別統括テナント', '["restaurant"]')`,
  ).run(OTHER_TENANT);
  testDb.raw.prepare(
    `INSERT INTO line_accounts (id, tenant_id, channel_id, name, channel_access_token, channel_secret, is_active)
     VALUES ('account-other-tenant', ?, 'ch-other', '別統括LINE', 'tok-other', 'sec-other', 1)`,
  ).run(OTHER_TENANT);
  authMocks.lineAccounts.push({
    id: 'account-other-tenant',
    tenant_id: OTHER_TENANT,
    name: '別統括LINE',
    is_active: 1,
    channel_access_token: 'tok-other',
  });
  testDb.raw.prepare(
    `INSERT INTO rt_organizations (id, account_id, tenant_id, name, status)
     VALUES ('org-other-tenant', 'account-other-tenant', ?, '別統括フード社', 'active')`,
  ).run(OTHER_TENANT);
  testDb.raw.prepare(
    `INSERT INTO rt_stores (id, organization_id, name, code, line_account_id, status)
     VALUES ('store-other-tenant', 'org-other-tenant', '別統括 銀座店', 'OTHER-01', 'account-other-tenant', 'active')`,
  ).run();

  testDb.raw.prepare('DELETE FROM rt_reservations').run();
  const insert = testDb.raw.prepare(`INSERT INTO rt_reservations
    (id, store_id, source, customer_name, customer_phone, guest_count, starts_at, ends_at, status, sync_direction)
    VALUES (?, ?, 'phone', ?, ?, 2, ?, ?, 'confirmed', 'inbound_only')`);

  // 全く同じ名前・同じ電話番号のお客さまを4店舗すべてに入れる
  insert.run('r-own', storeOwn.id, '山田 太郎', '090-1234-5678', '2026-10-15T09:00:00.000Z', '2026-10-15T11:00:00.000Z');
  insert.run('r-other-store-account', storeOtherAccount.id, '山田 太郎', '090-1234-5678', '2026-10-15T09:30:00.000Z', '2026-10-15T11:30:00.000Z');
  insert.run('r-other-store-unlinked', storeUnlinkedId, '山田 太郎', '090-1234-5678', '2026-10-15T10:00:00.000Z', '2026-10-15T12:00:00.000Z');
  insert.run('r-other-tenant', 'store-other-tenant', '山田 太郎', '090-1234-5678', '2026-10-15T10:30:00.000Z', '2026-10-15T12:30:00.000Z');
  // 自店舗の別のお客さま（検索で絞られる対照用）
  insert.run('r-own-different', storeOwn.id, '佐藤 花子', '080-9876-5432', '2026-10-15T11:00:00.000Z', '2026-10-15T13:00:00.000Z');

  return { storeOwn, storeOtherAccount };
}

describe('予約台帳の名前・電話番号検索フィルタ', () => {
  it('名前と表記ゆれ電話番号で予約一覧と総件数を絞り込み、区切り記号のみや長すぎる検索語を安全に扱う', async () => {
    const stores = testDb.raw.prepare('SELECT id, line_account_id FROM rt_stores ORDER BY code').all() as Array<{ id: string; line_account_id: string | null }>;
    const storeA = stores.find((s) => s.line_account_id === 'account-2') ?? stores[0];
    testDb.raw.prepare('DELETE FROM rt_reservations').run();

    const insert = testDb.raw.prepare(`INSERT INTO rt_reservations
      (id, store_id, source, customer_name, customer_phone, guest_count, starts_at, ends_at, status, sync_direction)
      VALUES (?, ?, 'phone', ?, ?, 2, ?, ?, 'confirmed', 'inbound_only')`);
    insert.run('r-yamada', storeA.id, '山田 太郎', '090-1234-5678', '2026-10-15T09:00:00.000Z', '2026-10-15T11:00:00.000Z');
    insert.run('r-sato', storeA.id, '佐藤 花子', '08098765432', '2026-10-15T10:00:00.000Z', '2026-10-15T12:00:00.000Z');

    const accountParam = encodeURIComponent(storeA.line_account_id ?? 'account-2');

    // 名前（空白なしでも一致）
    const byName = await request(`/api/restaurant-test/snapshot?account_id=${accountParam}&reservationSearch=${encodeURIComponent('山田太郎')}`);
    expect(byName.status).toBe(200);
    const byNameJson = await byName.json() as { data: { reservations: Array<{ id: string }>; reservationTotal: number } };
    expect(byNameJson.data.reservationTotal).toBe(1);
    expect(byNameJson.data.reservations.map((r) => r.id)).toEqual(['r-yamada']);

    // 全角数字・括弧入りの電話番号でハイフン無し保存値に一致
    const byFullWidthPhone = await request(`/api/restaurant-test/snapshot?account_id=${accountParam}&reservationSearch=${encodeURIComponent('０８０（９８７６）５４３２')}`);
    expect(byFullWidthPhone.status).toBe(200);
    const byPhoneJson = await byFullWidthPhone.json() as { data: { reservations: Array<{ id: string }>; reservationTotal: number } };
    expect(byPhoneJson.data.reservationTotal).toBe(1);
    expect(byPhoneJson.data.reservations.map((r) => r.id)).toEqual(['r-sato']);

    // 区切り記号だけの入力で電話番号の空文字一致（全件ヒット）を起こさない
    const byDashes = await request(`/api/restaurant-test/snapshot?account_id=${accountParam}&reservationSearch=${encodeURIComponent('---')}`);
    expect(byDashes.status).toBe(200);
    const byDashesJson = await byDashes.json() as { data: { reservations: Array<{ id: string }>; reservationTotal: number } };
    expect(byDashesJson.data.reservationTotal).toBe(0);
    expect(byDashesJson.data.reservations).toEqual([]);

    // 100文字を超える検索語は400で拒否する
    const tooLong = await request(`/api/restaurant-test/snapshot?account_id=${accountParam}&reservationSearch=${'あ'.repeat(101)}`);
    expect(tooLong.status).toBe(400);
  });

  it('予約サイトの「+09:00」の日時が混ざっても、一覧・今日の予約は本当の時刻の順に全部出る', async () => {
    const store = testDb.raw.prepare("SELECT id, line_account_id FROM rt_stores WHERE line_account_id='account-2' LIMIT 1").get() as { id: string; line_account_id: string };
    testDb.raw.prepare('DELETE FROM rt_reservations').run();
    const insert = testDb.raw.prepare(`INSERT INTO rt_reservations
      (id, store_id, source, customer_name, customer_phone, guest_count, starts_at, ends_at, status, sync_direction)
      VALUES (?, ?, 'phone', '見本', NULL, 2, ?, ?, 'confirmed', 'inbound_only')`);
    insert.run('r-20', store.id, '2026-12-28T11:00:00.000Z', '2026-12-28T13:00:00.000Z');
    insert.run('r-11', store.id, '2026-12-28T11:00:00+09:00', '2026-12-28T13:00:00+09:00');
    insert.run('r-21', store.id, '2026-12-28T21:00:00+09:00', '2026-12-28T23:00:00+09:00');
    insert.run('r-19', store.id, '2026-12-28T10:00:00.000Z', '2026-12-28T12:00:00.000Z');
    const expected = ['r-11', 'r-19', 'r-20', 'r-21'];

    const list = await request('/api/restaurant-test/snapshot?account_id=account-2');
    expect((await list.json() as { data: { reservations: Array<{ id: string }> } }).data.reservations.map((r) => r.id)).toEqual(expected);
    const today = await getTodaySeatReservations(testDb.db, 'account-2', '2026-12-27T15:00:00.000Z', '2026-12-28T15:00:00.000Z', null);
    expect(today.map((r) => r.id)).toEqual(expected);
  });

  it('同じ名前・同じ電話番号の予約が別店舗・別LINEアカウント・別統括にあっても自店舗の予約だけを返し他店分を出さない', async () => {
    seedIdenticalCustomerAcrossBoundaries();

    // 1. 名前検索（snapshot）：4店舗に同姓同名の「山田 太郎」がいても account-2（自店舗）の r-own 1件しか出ない
    const snapByName = await request(`/api/restaurant-test/snapshot?account_id=account-2&reservationSearch=${encodeURIComponent('山田 太郎')}`);
    expect(snapByName.status).toBe(200);
    const snapByNameJson = await snapByName.json() as { data: { reservations: Array<{ id: string }>; reservationTotal: number } };
    expect(snapByNameJson.data.reservationTotal).toBe(1);
    expect(snapByNameJson.data.reservations.map((r) => r.id)).toEqual(['r-own']);

    // 2. 電話番号検索（snapshot）：4店舗に同じ「090-1234-5678」がいても account-2（自店舗）の r-own 1件しか出ない
    const snapByPhone = await request(`/api/restaurant-test/snapshot?account_id=account-2&reservationSearch=${encodeURIComponent('090-1234-5678')}`);
    expect(snapByPhone.status).toBe(200);
    const snapByPhoneJson = await snapByPhone.json() as { data: { reservations: Array<{ id: string }>; reservationTotal: number } };
    expect(snapByPhoneJson.data.reservationTotal).toBe(1);
    expect(snapByPhoneJson.data.reservations.map((r) => r.id)).toEqual(['r-own']);

    // 3. 盤・印刷用API（board?q=...）：同じく自店舗の r-own 1件しか出ない
    const boardByPhone = await request(`/api/restaurant-test/board?account_id=account-2&from=2026-10-01&to=2026-10-31&q=${encodeURIComponent('09012345678')}`);
    expect(boardByPhone.status).toBe(200);
    const boardJson = await boardByPhone.json() as { data: { entries: Array<{ id: string }>; total: number } };
    expect(boardJson.data.total).toBe(1);
    expect(boardJson.data.entries.map((e) => e.id)).toEqual(['r-own']);

    // 4. 統括全体指定（tenant_id=DEFAULT_TENANT）で検索した場合も、別統括（OTHER_TENANT）の r-other-tenant は絶対に出ない
    const tenantWide = await request(`/api/restaurant-test/snapshot?tenant_id=${encodeURIComponent(DEFAULT_TENANT)}&reservationSearch=${encodeURIComponent('090-1234-5678')}`);
    expect(tenantWide.status).toBe(200);
    const tenantWideJson = await tenantWide.json() as { data: { reservations: Array<{ id: string }>; reservationTotal: number } };
    expect(tenantWideJson.data.reservations.map((r) => r.id)).not.toContain('r-other-tenant');
    expect(tenantWideJson.data.reservations.map((r) => r.id).sort()).toEqual(['r-other-store-account', 'r-other-store-unlinked', 'r-own']);

    // 5. 別統括の tenant_id や別統括の account_id を指定して検索しようとすると 403 で拒否される
    const crossTenant = await request(`/api/restaurant-test/snapshot?tenant_id=${encodeURIComponent(OTHER_TENANT)}&reservationSearch=${encodeURIComponent('山田')}`);
    expect(crossTenant.status).toBe(403);
    const crossTenantAccount = await request(`/api/restaurant-test/snapshot?account_id=account-other-tenant&reservationSearch=${encodeURIComponent('山田')}`);
    expect(crossTenantAccount.status).toBe(403);
  });

  it('閲覧のみの担当者は担当店舗の名前・電話番号検索を実行して予約を見られるが、担当外店舗の検索と予約の変更は403で断られる', async () => {
    const { storeOwn } = seedIdenticalCustomerAcrossBoundaries();

    // 閲覧のみ（access_level: 'read_only'）かつ account-2 のみに割り当てられた担当者セッションを用意
    testDb.raw.prepare(
      `INSERT INTO staff_members (id, name, role, api_key, access_level, account_scope, assigned_line_account_id, tenant_id)
       VALUES ('viewer-staff-1', '閲覧担当者', 'staff', 'viewer-api-key', 'read_only', 'accounts', 'account-2', ?)`,
    ).run(DEFAULT_TENANT);
    testDb.raw.prepare(
      `INSERT INTO staff_account_scopes (staff_id, line_account_id, created_at) VALUES ('viewer-staff-1', 'account-2', '2026-10-15T00:00:00Z')`,
    ).run();
    const rawSession = 'viewer-session-token';
    const tokenHash = await sha256Hex(rawSession);
    testDb.raw.prepare(
      `INSERT INTO admin_sessions (token_hash, staff_id, expires_at, selected_restaurant_store_id)
       VALUES (?, 'viewer-staff-1', '2099-01-01T00:00:00Z', ?)`,
    ).run(tokenHash, storeOwn.id);

    authMocks.getStaffByAdminSession.mockImplementation(async (_db: unknown, hash: string) => {
      if (hash !== tokenHash) return null;
      return {
        id: 'viewer-staff-1',
        name: '閲覧担当者',
        role: 'staff',
        access_level: 'read_only',
        account_scope: 'accounts',
        permission_keys: '[]',
        view_permission_keys: '[]',
        assigned_line_account_id: 'account-2',
        can_access_descendant_accounts: 0,
        tenant_id: DEFAULT_TENANT,
        tenant_status: 'active',
      };
    });
    const viewerBearer = `lh_session:${rawSession}`;

    // 1. 担当する自店舗（account-2）の名前検索・電話番号検索は 200 で閲覧でき、別店舗・別統括の同名同電話番号は混ざらない
    const readByName = await request(`/api/restaurant-test/snapshot?account_id=account-2&reservationSearch=${encodeURIComponent('山田')}`, {
      token: viewerBearer,
    });
    expect(readByName.status).toBe(200);
    const readByNameJson = await readByName.json() as { data: { reservations: Array<{ id: string }>; reservationTotal: number } };
    expect(readByNameJson.data.reservationTotal).toBe(1);
    expect(readByNameJson.data.reservations.map((r) => r.id)).toEqual(['r-own']);

    const readByPhone = await request(`/api/restaurant-test/snapshot?account_id=account-2&reservationSearch=${encodeURIComponent('０９０－１２３４－５６７８')}`, {
      token: viewerBearer,
    });
    expect(readByPhone.status).toBe(200);
    const readByPhoneJson = await readByPhone.json() as { data: { reservations: Array<{ id: string }>; reservationTotal: number } };
    expect(readByPhoneJson.data.reservationTotal).toBe(1);
    expect(readByPhoneJson.data.reservations.map((r) => r.id)).toEqual(['r-own']);

    // 2. 同じ統括内でも担当外の別LINEアカウント（account-3）や、別統括（OTHER_TENANT）を検索しようとすると 403 で断られる
    const forbiddenSibling = await request(`/api/restaurant-test/snapshot?account_id=account-3&reservationSearch=${encodeURIComponent('山田')}`, {
      token: viewerBearer,
    });
    expect(forbiddenSibling.status).toBe(403);

    const forbiddenOtherTenant = await request(`/api/restaurant-test/snapshot?tenant_id=${encodeURIComponent(OTHER_TENANT)}&reservationSearch=${encodeURIComponent('山田')}`, {
      token: viewerBearer,
    });
    expect(forbiddenOtherTenant.status).toBe(403);

    // 3. 閲覧のみの担当者が変更系API（予約変更・来店記録・新規作成）を呼ぶと 403 で断られる
    const patchRes = await request('/api/restaurant-test/reservations/r-own?account_id=account-2', {
      token: viewerBearer,
      method: 'PATCH',
      body: { status: 'cancelled', expectedVersion: 1 },
    });
    expect(patchRes.status).toBe(403);

    const attendanceRes = await request('/api/restaurant-test/reservations/r-own/attendance?account_id=account-2', {
      token: viewerBearer,
      method: 'POST',
      body: { action: 'visited', expectedVersion: 1, requestId: 'req-viewer-1' },
    });
    expect(attendanceRes.status).toBe(403);

    const createRes = await request('/api/restaurant-test/reservations/manual?account_id=account-2', {
      token: viewerBearer,
      method: 'POST',
      body: { storeId: storeOwn.id, customerName: '新規', guestCount: 2, startsAt: '2026-10-16T09:00:00Z', endsAt: '2026-10-16T11:00:00Z', source: 'phone' },
    });
    expect(createRes.status).toBe(403);
  });
});
