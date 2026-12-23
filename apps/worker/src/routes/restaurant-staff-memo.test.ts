import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { seedRestaurantFixture } from '../test-utils/restaurant-fixture.js';
import { customerBooking } from '../services/restaurant-customer-booking.js';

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

describe('店内メモ', () => {
  const base = '/api/restaurant-test/reservations';
  const secret = '店だけの秘密のメモ';
  const input = { storeId: 'store-ginza', source: 'manual', customerName: '見本 予約客', guestCount: 2, startsAt: '2026-10-15T09:00:00.000Z', endsAt: '2026-10-15T11:00:00.000Z' };
  const create = (body: Record<string, unknown>) => requestAs(`${base}/manual?account_id=account-1`, 'owner-key', 'POST', { ...input, ...body });
  const stored = (id: string) => testDb.raw.prepare('SELECT note, staff_memo, customer_version FROM rt_reservations WHERE id = ?').get(id) as { note: string | null; staff_memo: string | null; customer_version: number };

  it('お客さまのご要望と分けて保存し、直す・消すができる。指定しない変更では残す', async () => {
    const res = await create({ note: 'ご要望の文', staffMemo: ` ${secret} ` });
    expect(res.status).toBe(201);
    const { data: { id } } = (await res.json()) as { data: { id: string } };
    expect(stored(id)).toMatchObject({ note: 'ご要望の文', staff_memo: secret });
    const patch = (body: Record<string, unknown>) => requestAs(`${base}/${id}?account_id=account-1`, 'owner-key', 'PATCH', { expectedVersion: stored(id).customer_version, ...body });
    expect((await patch({ customerName: '変更後' })).status).toBe(200);
    expect(stored(id).staff_memo).toBe(secret);
    expect((await patch({ staffMemo: '直したメモ' })).status).toBe(200);
    expect(stored(id)).toMatchObject({ note: 'ご要望の文', staff_memo: '直したメモ' });
    expect((await patch({ staffMemo: ' ' })).status).toBe(200);
    expect(stored(id).staff_memo).toBeNull();
  });

  it('メモだけの変更は予約の版も知らせも動かさず、同時に書いたメモは後の人を409で止める', async () => {
    const { data: { id } } = (await (await create({ staffMemo: '元のメモ' })).json()) as { data: { id: string } };
    const events = () => (testDb.raw.prepare('SELECT COUNT(*) n FROM rt_reservation_events WHERE reservation_id = ?').get(id) as { n: number }).n;
    testDb.raw.prepare("UPDATE rt_reservations SET customer_phone = '090-0000-1111' WHERE id = ?").run(id);
    const before = { version: stored(id).customer_version, events: events() };
    const same = { customerPhone: '09000001111', customerName: input.customerName, guestCount: input.guestCount, startsAt: input.startsAt, endsAt: input.endsAt };
    const patch = (body: Record<string, unknown>) => requestAs(`${base}/${id}?account_id=account-1`, 'owner-key', 'PATCH', { expectedVersion: before.version, ...same, ...body });
    expect((await patch({ staffMemo: '一人目', expectedStaffMemo: '元のメモ' })).status).toBe(200);
    expect({ version: stored(id).customer_version, events: events() }).toEqual(before);
    expect((await patch({ staffMemo: '二人目', expectedStaffMemo: '元のメモ' })).status).toBe(409);
    expect((await patch({ customerName: '変更後', staffMemo: '二人目', expectedStaffMemo: '元のメモ' })).status).toBe(409);
    expect(stored(id).staff_memo).toBe('一人目');
    expect((await patch({ staffMemo: 'あ'.repeat(501) })).status).toBe(400);
    expect((await patch({ staffMemo: '😀'.repeat(500), expectedStaffMemo: '一人目' })).status).toBe(200);
  });

  it('お客さま向けの形に入れず、予約を変えられない人にも返さない', async () => {
    const res = await create({ staffMemo: secret });
    const { data: { id } } = (await res.json()) as { data: { id: string } };
    const row = testDb.raw.prepare('SELECT *, NULL seat_type FROM rt_reservations WHERE id = ?').get(id);
    expect(JSON.stringify(customerBooking(row as Parameters<typeof customerBooking>[0]))).not.toContain(secret);
    const day = `${base}/day?account_id=account-1&storeId=store-ginza&date=2026-10-15`;
    expect(await (await requestAs(day, 'owner-key')).text()).toContain(secret);
    authMocks.getStaffByApiKey.mockResolvedValue({ id: 'viewer', name: '閲覧', role: 'staff', access_level: 'read_only', permission_keys: '["/restaurant-test/reservations"]', assigned_line_account_id: null, can_access_descendant_accounts: 1, tenant_id: '00000000-0000-4000-8000-000000000001' });
    const viewed = await requestAs(day, 'viewer-key');
    expect(viewed.status).toBe(200);
    const text = await viewed.text();
    expect(text).toContain(id);
    expect(text).not.toContain(secret);
  });

  it.each([['あ'.repeat(501)], [5]])('500文字を超える・文字でないメモは保存しない', async (staffMemo) => {
    expect((await create({ staffMemo })).status).toBe(400);
  });
});
