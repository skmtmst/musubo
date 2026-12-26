import { seedRestaurantFixture } from '../test-utils/restaurant-fixture.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

/**
 * お客さまが LIFF でアレルギーを選んで予約する → お店の画面（予約台帳・予約の詳細・今日の予約）に
 * 同じ中身で出て、コースのアレルゲンとの重なりが見つかる。実際の DB（sqlite）で端から端まで通す。
 * 友だち情報のアレルギー欄は、予約の確定で書き換えない。
 */
const authMocks = vi.hoisted(() => ({
  getStaffByApiKey: vi.fn(async (): Promise<null> => null),
  getStaffByAdminSession: vi.fn(async (): Promise<null> => null),
  lineAccounts: [] as Array<Record<string, unknown>>,
}));
vi.mock('@line-crm/db', async () => {
  const actual = await vi.importActual<typeof import('@line-crm/db')>('@line-crm/db');
  return {
    ...actual,
    isAccountFeatureEnabled: vi.fn(async () => true),
    getStaffByApiKey: authMocks.getStaffByApiKey,
    getStaffByAdminSession: authMocks.getStaffByAdminSession,
    getLineAccounts: vi.fn(async () => authMocks.lineAccounts),
    getLineAccountScopeEntries: vi.fn(async () => authMocks.lineAccounts),
  };
});
vi.mock('../features/booking/booking-automatic-line.js', () => ({ sendAutomaticBookingLine: vi.fn(async () => true) }));
vi.mock('../services/waitlist-tick.js', () => ({ processBookingWaitlists: vi.fn() }));

const { authMiddleware } = await import('../middleware/auth.js');
const { restaurantTest } = await import('./restaurant-test.js');
const { restaurantCustomerBooking } = await import('./restaurant-customer-booking.js');
const { resetVerifiedTokensForTest } = await import('./restaurant-customer-identity.js');
const { styleRows } = await import('../services/style-booking-rows.js');
const { styleDashboardSidebar } = await import('../services/style-dashboard-sidebar.js');
const { saveVersionedAccountSetting } = await import('@line-crm/db');
type Env = import('../index.js').Env;

const here = dirname(fileURLToPath(import.meta.url));
const TENANT = '00000000-0000-4000-8000-000000000001';
const START = '2027-10-01T03:00:00.000Z';
let testDb: SqliteD1;
let env: Env['Bindings'];

const admin = (path: string) => {
  const app = new Hono<Env>();
  app.use('*', authMiddleware);
  app.route('/', restaurantTest);
  return app.request(path, { headers: { Authorization: 'Bearer owner-key' } }, env);
};
const customer = (path: string, body?: unknown, token = 'one') => {
  const app = new Hono<Env>();
  app.route('/', restaurantCustomerBooking);
  return app.request(`${path}${path.includes('?') ? '&' : '?'}liffId=liff-ginza`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, env);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-09-20T00:00:00Z'));
  resetVerifiedTokensForTest();
  authMocks.lineAccounts = [
    { id: 'account-1', name: '統括', is_active: 1, channel_access_token: 'token-1' },
    { id: 'account-2', name: '店舗A', is_active: 1, channel_access_token: 'token-2' },
    { id: 'account-3', name: '店舗B', is_active: 1, channel_access_token: 'token-3' },
  ];
  testDb = createTestD1({ loginPolicy: 'off' });
  testDb.raw.exec(readFileSync(join(here, '../../../../packages/db/migrations/168_restaurant_test_foundation.sql'), 'utf8'));
  testDb.raw.exec(readFileSync(join(here, '../../../../packages/db/migrations/175_restaurant_terms_agreement.sql'), 'utf8'));
  seedRestaurantFixture(testDb);
  testDb.raw.prepare("INSERT OR IGNORE INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('account-2','ch-2','店舗A','','',?)").run(TENANT);
  testDb.raw.exec(`
    UPDATE line_accounts SET liff_id='liff-ginza', login_channel_id='login-ginza', is_active=1 WHERE id='account-2';
    INSERT INTO friends(id,line_user_id,line_account_id,display_name,is_following) VALUES('friend-one','Uone','account-2','本人',1),('friend-two','Utwo','account-2','二人目',1);
    INSERT INTO rt_menu_items(id,store_id,kind,name,price,duration_minutes,allergens_json,status) VALUES('course-sea','store-ginza','course','海のコース',8800,120,'["えび","卵"]','active');
    INSERT INTO rt_tables(id,store_id,code,label,seat_type,min_capacity,max_capacity) VALUES('table-ginza-2','store-ginza','T-02','テーブル2','table',1,4);
    INSERT OR REPLACE INTO booking_settings(id,line_account_id,booking_window_days,cutoff_minutes_before,cancel_deadline_minutes_before) VALUES('bs-ginza','account-2',365,0,0);
  `);
  testDb.raw.prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store-ginza',?,'staff')")
    .run(JSON.stringify(Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '11:00', closesAt: '22:00' }] }))));
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    const b = new URLSearchParams(String(init?.body));
    return new Response(JSON.stringify({ sub: 'U' + b.get('id_token'), aud: b.get('client_id'), exp: Date.now() / 1000 + 3600 }), { status: 200 });
  }));
  env = {
    DB: testDb.db, API_KEY: 'owner-key', IMAGES: {} as R2Bucket, RAW_MAIL: {} as R2Bucket, ASSETS: {} as Fetcher,
    RESTAURANT_INTAKE_DOMAIN: 'intake.example.test', DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true',
    LINE_CHANNEL_SECRET: 'unused', LINE_CHANNEL_ACCESS_TOKEN: 'unused', LIFF_URL: 'https://example.test', LINE_CHANNEL_ID: 'unused',
    LINE_LOGIN_CHANNEL_ID: 'unused', LINE_LOGIN_CHANNEL_SECRET: 'unused', WORKER_URL: 'https://worker.example.test',
    LINE_CREDENTIAL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  } as Env['Bindings'];
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); testDb.raw.close(); });

/** お客さまの画面と同じ順で：仮押さえ → 確定（選んだアレルギーを送る）。 */
async function book(allergies: unknown, token = 'one', startsAt = START, requestId = `req_${token}_allergy`) {
  const held = await customer('/api/liff/restaurant/holds', { storeId: 'store-ginza', startsAt, guestCount: 2, courseId: 'course-sea', requestId }, token);
  expect(held.status).toBe(201);
  const h = (await held.json() as { data: { id: string; version: number } }).data;
  const confirmed = await customer(`/api/liff/restaurant/reservations/${h.id}/confirm`, { expectedVersion: h.version, ...(allergies === undefined ? {} : { allergies }) }, token);
  expect(confirmed.status).toBe(200);
  return h.id;
}
async function storeViews(id: string) {
  const from = encodeURIComponent('2027-09-30T15:00:00.000Z'), to = encodeURIComponent('2027-10-01T15:00:00.000Z');
  const board = await admin(`/api/restaurant-test/board?account_id=account-1&storeId=store-ginza&from=${from}&to=${to}`);
  expect(board.status).toBe(200);
  const entry = (await board.json() as { data: { items: Array<Record<string, unknown>> } }).data.items.find(item => item.id === id)!;
  const detailResponse = await admin(`/api/restaurant-test/reservations/${id}?account_id=account-1`);
  expect(detailResponse.status).toBe(200);
  const detail = (await detailResponse.json() as { data: { reservation: Record<string, unknown>; courseAllergens: string[] } }).data;
  const rows = await styleRows(testDb.db, 'account-2', 'restaurant', ['restaurant']);
  const sidebar = await styleDashboardSidebar(testDb.db, 'account-2', 'restaurant', rows, 'Asia/Tokyo', Date.parse(START) - 3600_000, {});
  const today = sidebar.attention.find(item => item.id === id) ?? null;
  return { entry, detail, today };
}

describe('お客さまが選んだアレルギーがお店の画面に届く（実DB）', () => {
  it('候補で選ぶ → 予約台帳・予約の詳細・今日の予約に同じ中身で出て、コースとの重なりが見つかる', async () => {
    const link = await customer('/api/liff/restaurant/link/' + (testDb.raw.prepare("INSERT INTO rt_reservation_links(store_id,token) VALUES('store-ginza','tok-ginza') RETURNING token").get() as { token: string }).token);
    expect(link.status).toBe(200);
    expect((await link.json() as { data: { allergyOptions: string[] } }).data.allergyOptions).toContain('えび');
    const id = await book([{ kind: 'option', value: 'えび' }, { kind: 'other', value: 'キウイ' }]);
    const { entry, detail, today } = await storeViews(id);
    expect(entry).toMatchObject({ allergyState: 'present', currentAllergy: 'えび、その他：キウイ', allergenOverlap: ['えび'], allergies: [{ kind: 'option', value: 'えび' }, { kind: 'other', value: 'キウイ' }] });
    expect(detail.courseAllergens).toEqual(['えび', '卵']);
    expect(detail.reservation).toMatchObject({ allergyState: 'present', allergenOverlap: ['えび'] });
    expect(today).toMatchObject({ allergy: expect.stringContaining('えび'), allergenOverlap: ['えび'] });
    // 友だち情報のアレルギー欄は書き換えない
    expect(testDb.raw.prepare("SELECT COUNT(*) n FROM friend_field_values WHERE friend_id='friend-one' AND field_id='fixed-allergy'").get()).toEqual({ n: 0 });
  });

  it('候補が変わって「そのほか」でもう一度送った時も、候補で選んだ時と同じに重なりが見つかる', async () => {
    const asOption = await book([{ kind: 'option', value: 'えび' }], 'one');
    const asOther = await book([{ kind: 'other', value: 'えび' }], 'two', '2027-10-01T05:00:00.000Z');
    const asVariant = await (async () => {
      testDb.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id,display_name,is_following) VALUES('friend-three','Uthree','account-2','三人目',1)");
      return book([{ kind: 'other', value: '海老' }], 'three', '2027-10-01T07:00:00.000Z');
    })();
    const views = await Promise.all([asOption, asOther, asVariant].map(storeViews));
    for (const { entry, detail, today } of views) {
      expect(entry.allergyState).toBe('present');
      expect(entry.allergenOverlap).toEqual(['えび']);
      expect(detail.reservation.allergenOverlap).toEqual(['えび']);
      expect(today?.allergenOverlap).toEqual(['えび']);
    }
    expect(views[1]!.entry.currentAllergy).toBe('その他：えび');
  });

  it('「なし」と未回答を分ける。未回答は友だち情報の値に戻って注意を出し、「なし」は戻らない', async () => {
    testDb.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id,display_name,is_following) VALUES('friend-three','Uthree','account-2','三人目',1)");
    testDb.raw.exec(`INSERT INTO friend_field_values(friend_id,field_id,value) VALUES('friend-two','fixed-allergy','["卵"]'),('friend-three','fixed-allergy','["卵"]')`);
    const none = await book([{ kind: 'option', value: 'なし' }], 'two');
    // 画面は未回答を空の配列で明示して送る（古い画面の省略と区別する）。
    const unset = await book([], 'three', '2027-10-01T05:00:00.000Z');
    const [noneView, unsetView] = await Promise.all([none, unset].map(storeViews));
    // 「なし」と答えた時は、写した友だち情報（卵）を予約の答えで置き換える（写しの元の値は履歴に残る）
    expect(noneView!.entry).toMatchObject({ allergyState: 'none', currentAllergy: 'なし', allergenOverlap: [] });
    expect(noneView!.entry.dining).toMatchObject({ allergy: 'なし', original: { allergy: '["卵"]' } });
    expect(noneView!.today).toBeNull();
    // 未回答の時だけ、予約の時に写した友だち情報の値で注意を出す（今の決まり。予約の答えとしては「なし」と見せない）
    expect(unsetView!.entry).toMatchObject({ allergyState: 'present', currentAllergy: null, allergies: [], allergenOverlap: ['卵'] });
    expect((unsetView!.entry.dining as { allergy: string }).allergy).toBe('卵');
    expect(unsetView!.today).toMatchObject({ allergy: '卵', allergenOverlap: ['卵'] });
  });

  it('お店の候補を変えた後でも、前に選んだ候補はそのまま重なりの照合に使われる', async () => {
    const id = await book([{ kind: 'option', value: 'えび' }]);
    await saveVersionedAccountSetting(testDb.db, { accountId: 'account-2', key: 'friend.allergy_options_v1', data: ['卵'], expectedVersion: 0 });
    const { entry } = await storeViews(id);
    expect(entry).toMatchObject({ allergyState: 'present', allergenOverlap: ['えび'] });
  });

  it('前に「なし」と品目が両方入った記録は書き換えず、3つの画面とも「えび あり」として注意と重なりを出す', async () => {
    const id = await book([{ kind: 'option', value: 'えび' }]);
    testDb.raw.prepare('UPDATE rt_reservations SET allergies_json=?, allergy_note=? WHERE id=?').run(JSON.stringify([{ kind: 'option', value: 'なし' }, { kind: 'option', value: 'えび' }]), 'なし、えび', id);
    const { entry, detail, today } = await storeViews(id);
    expect(entry).toMatchObject({ allergyState: 'present', allergenOverlap: ['えび'] });
    expect(detail.reservation).toMatchObject({ allergyState: 'present', allergenOverlap: ['えび'] });
    expect(today).toMatchObject({ allergy: 'えび', allergenOverlap: ['えび'] });
    expect(testDb.raw.prepare('SELECT allergies_json FROM rt_reservations WHERE id=?').get(id)).toEqual({ allergies_json: JSON.stringify([{ kind: 'option', value: 'なし' }, { kind: 'option', value: 'えび' }]) });
  });
});
