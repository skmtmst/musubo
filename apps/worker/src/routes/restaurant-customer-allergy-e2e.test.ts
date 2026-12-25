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

  it('「なし」と未回答を分ける。友だち情報に品目がある時は、未回答なら赤注意、「なし」なら予約のなしを保ったまま琥珀の注意とコース重なりを返す', async () => {
    testDb.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id,display_name,is_following) VALUES('friend-three','Uthree','account-2','三人目',1)");
    testDb.raw.exec(`INSERT INTO friend_field_values(friend_id,field_id,value) VALUES('friend-two','fixed-allergy','["卵"]'),('friend-three','fixed-allergy','["卵"]')`);
    const none = await book([{ kind: 'option', value: 'なし' }], 'two');
    // 画面は未回答を空の配列で明示して送る。
    const unset = await book([], 'three', '2027-10-01T05:00:00.000Z');
    const [noneView, unsetView] = await Promise.all([none, unset].map(storeViews));
    // 「なし」と答えても友だち情報に「卵」があれば、琥珀注意（friend_caution）になり、コース重なり（卵）も見落とさない
    expect(noneView!.entry).toMatchObject({ allergyState: 'none', allergyNoticeKind: 'friend_caution', currentAllergy: 'なし', friendAllergy: '["卵"]', friendAllergyStatus: 'ready', allergenOverlap: ['卵'] });
    expect(noneView!.today).toMatchObject({ allergy: '友だち情報には 卵 の登録があります', allergenOverlap: ['卵'] });
    // 未回答で友だち情報に「卵」があれば、赤注意（danger）になる
    expect(unsetView!.entry).toMatchObject({ allergyState: 'present', allergyNoticeKind: 'danger', currentAllergy: null, allergies: [], friendAllergy: '["卵"]', friendAllergyStatus: 'ready', allergenOverlap: ['卵'] });
    expect(unsetView!.today).toMatchObject({ allergy: '卵', allergenOverlap: ['卵'] });
    // 友だち情報を予約後に更新しても、3画面の口がすべて最新の友だち情報を返す（友だち情報は書き換えない）
    testDb.raw.exec(`UPDATE friend_field_values SET value='["えび","そば"]' WHERE friend_id='friend-three' AND field_id='fixed-allergy'`);
    const updatedUnset = await storeViews(unset);
    expect(updatedUnset.entry).toMatchObject({ allergyState: 'present', allergyNoticeKind: 'danger', friendAllergy: '["えび","そば"]', allergenOverlap: ['えび'] });
    expect(updatedUnset.detail.reservation).toMatchObject({ allergyState: 'present', allergyNoticeKind: 'danger', friendAllergy: '["えび","そば"]', allergenOverlap: ['えび'] });
    expect(updatedUnset.today).toMatchObject({ allergy: 'えび、そば', allergenOverlap: ['えび'] });
  });

  it('同じ LINE UID でも別の LINE アカウントや別会社の友だち情報は読まず、100件超の予約も1回の問い合わせでまとめて読む', async () => {
    testDb.raw.exec(`
      INSERT INTO tenants(id,name) VALUES('tenant-other','別会社');
      INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('account-other-company','ch-other','他社店舗','','','tenant-other');
      INSERT INTO friends(id,line_user_id,line_account_id,display_name,is_following) VALUES
        ('friend-other-account','musubo-scope:friend-other-account:Uone','account-3','同社の別店舗アカウント',1),
        ('friend-other-company','musubo-scope:friend-other-company:Uone','account-other-company','他社アカウント',1);
      INSERT INTO friend_field_values(friend_id,field_id,value) VALUES
        ('friend-other-account','fixed-allergy','["かに"]'),
        ('friend-other-company','fixed-allergy','["くるみ"]');
    `);
    const id = await book([]);
    const isolated = await storeViews(id);
    expect(isolated.entry).toMatchObject({ allergyState: 'unset', allergyNoticeKind: 'unset', friendAllergy: null, friendAllergyStatus: 'ready', allergenOverlap: [] });

    // 120件の予約を並べても D1 の値100個制限に触れず、友だち情報の問い合わせが1回だけで返る
    const addFriend = testDb.raw.prepare("INSERT INTO friends(id,line_user_id,line_account_id,display_name,is_following) VALUES(?,?,'account-2','見本客',1)");
    const addValue = testDb.raw.prepare("INSERT INTO friend_field_values(friend_id,field_id,value) VALUES(?,'fixed-allergy','[\"そば\"]')");
    const addRes = testDb.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,status) VALUES(?,'store-ginza','line','見本客',?,2,'2027-10-01T09:00:00.000Z','2027-10-01T11:00:00.000Z','confirmed')");
    testDb.raw.transaction(() => {
      for (let i = 0; i < 120; i++) {
        const uid = `Ubulk_${i}`;
        addFriend.run(`fbulk_${i}`, uid);
        if (i % 2 === 0) addValue.run(`fbulk_${i}`);
        addRes.run(`rbulk_${i}`, uid);
      }
    })();

    let friendQueries = 0;
    const origPrepare = testDb.db.prepare.bind(testDb.db);
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (sql.includes('friend_field_values') && sql.includes('json_each')) friendQueries++;
      return origPrepare(sql);
    });
    try {
      const dayRes = await admin('/api/restaurant-test/reservations/day?account_id=account-1&storeId=store-ginza&date=2027-10-01');
      expect(dayRes.status).toBe(200);
      expect(friendQueries).toBe(1);
      const dayData = (await dayRes.json() as { data: { reservations: Array<Record<string, unknown>> } }).data.reservations;
      expect(dayData.find(r => r.id === 'rbulk_0')).toMatchObject({ allergyState: 'present', allergyNoticeKind: 'danger', friend_allergy: '["そば"]', friend_allergy_status: 'ready' });
      expect(dayData.find(r => r.id === 'rbulk_1')).toMatchObject({ allergyState: 'unset', allergyNoticeKind: 'unset', friend_allergy: null, friend_allergy_status: 'ready' });
    } finally {
      spy.mockRestore();
    }
  });

  it('友だち情報の読み取りに失敗した時は未回答やなしへ倒さず unreadable を返す', async () => {
    const id = await book([]);
    const origPrepare = testDb.db.prepare.bind(testDb.db);
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (sql.includes('friend_field_values') && sql.includes('json_each')) {
        throw new Error('friend read failed');
      }
      return origPrepare(sql);
    });
    try {
      const snapshotRes = await admin('/api/restaurant-test/snapshot?account_id=account-1&storeId=store-ginza');
      expect(snapshotRes.status).toBe(200);
      const row = (await snapshotRes.json() as { data: { reservations: Array<Record<string, unknown>> } }).data.reservations.find(r => r.id === id)!;
      expect(row).toMatchObject({ friend_allergy: null, friend_allergy_status: 'unreadable', allergyNoticeKind: 'unreadable' });
    } finally {
      spy.mockRestore();
    }
  });

  it('友だち情報が空や読めない時でも予約時の控えに品目があれば全口で注意と重なりを残し、今の友だち情報や予約のなしがある時は控えを混ぜない', async () => {
    testDb.raw.exec(`INSERT INTO friend_field_values(friend_id,field_id,value) VALUES('friend-one','fixed-allergy','["えび","くるみ"]')`);
    const id = await book([]);
    // 予約時は友だち情報から控え（dining_snapshot_json）にえび・くるみが記録される
    expect(await storeViews(id)).toMatchObject({
      entry: { allergyState: 'present', allergyNoticeKind: 'danger', allergenOverlap: ['えび'] },
      detail: { reservation: { allergyState: 'present', allergyNoticeKind: 'danger', allergenOverlap: ['えび'] } },
      today: { allergy: 'えび、くるみ', allergenOverlap: ['えび'] },
    });

    // 今の友だち情報が別の品目（卵）に更新されたら、今の友だち情報だけを使い控え（えび・くるみ）は混ぜない
    testDb.raw.exec(`UPDATE friend_field_values SET value='["卵"]' WHERE friend_id='friend-one' AND field_id='fixed-allergy'`);
    expect(await storeViews(id)).toMatchObject({
      entry: { allergyState: 'present', allergyNoticeKind: 'danger', allergenOverlap: ['卵'] },
      detail: { reservation: { allergyState: 'present', allergyNoticeKind: 'danger', allergenOverlap: ['卵'] } },
      today: { allergy: '卵', allergenOverlap: ['卵'] },
    });

    // 友だち情報のアレルギーが空になった時は、控え（えび・くるみ）で注意と重なりを残す
    testDb.raw.exec(`DELETE FROM friend_field_values WHERE friend_id='friend-one' AND field_id='fixed-allergy'`);
    const deletedViews = await storeViews(id);
    expect(deletedViews.entry).toMatchObject({ allergyState: 'present', allergyNoticeKind: 'danger', friendAllergy: null, allergenOverlap: ['えび'] });
    expect(deletedViews.detail.reservation).toMatchObject({ allergyState: 'present', allergyNoticeKind: 'danger', friendAllergy: null, allergenOverlap: ['えび'] });
    expect(deletedViews.today).toMatchObject({ allergy: 'えび、くるみ', allergenOverlap: ['えび'] });
    const diningDetails = await (await import('../services/restaurant-reservation-allergies.js')).reservationDiningDetails(testDb.db, id);
    expect(diningDetails).toMatchObject({ allergyState: 'present', allergyNoticeKind: 'danger', allergenOverlap: ['えび'] });

    // 友だち情報の読み取りに失敗した時も、控え（えび・くるみ）があれば danger と unreadable を両方保つ
    const origPrepare = testDb.db.prepare.bind(testDb.db);
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (sql.includes('friend_field_values') && sql.includes('json_each')) {
        throw new Error('friend read failed');
      }
      return origPrepare(sql);
    });
    try {
      const snapshotRes = await admin('/api/restaurant-test/snapshot?account_id=account-1&storeId=store-ginza');
      expect(snapshotRes.status).toBe(200);
      const row = (await snapshotRes.json() as { data: { reservations: Array<Record<string, unknown>> } }).data.reservations.find(r => r.id === id)!;
      expect(row).toMatchObject({
        friend_allergy: null,
        friend_allergy_status: 'unreadable',
        allergyState: 'present',
        allergyNoticeKind: 'danger',
        allergenOverlap: ['えび'],
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('お客さま向けの customerBooking は予約の答え・文字・控えの順で allergyState と重なりを返す', async () => {
    const { customerBooking } = await import('../services/restaurant-customer-booking.js');
    const baseRow = {
      id: 'cb-1',
      store_id: 'store-ginza',
      starts_at: '2027-10-01T03:00:00.000Z',
      ends_at: '2027-10-01T05:00:00.000Z',
      guest_count: 2,
      status: 'confirmed',
      customer_version: 1,
      hold_expires_at: null,
      table_id: 'table-1',
      line_uid: 'Uone',
      customer_request_id: null,
      note: null,
      customer_phone: null,
      customer_name: '見本',
      seat_type: 'table',
      course_id: 'course-1',
      course_name: '季節のコース',
    };
    const snap = (allergy: string | null) =>
      JSON.stringify({ allergy, courseAllergens: ['えび', '卵'], capturedAt: '2027-09-01T00:00:00Z' });

    // 予約未回答 × 控え（空／なし／品目）
    expect(customerBooking({ ...baseRow, allergy_note: null, allergies_json: '[]', dining_snapshot_json: snap(null) }))
      .toMatchObject({ allergyState: 'unset', allergenOverlap: [] });
    expect(customerBooking({ ...baseRow, allergy_note: null, allergies_json: '[]', dining_snapshot_json: snap('["なし"]') }))
      .toMatchObject({ allergyState: 'none', allergenOverlap: [] });
    expect(customerBooking({ ...baseRow, allergy_note: null, allergies_json: '[]', dining_snapshot_json: snap('["海老","そば"]') }))
      .toMatchObject({ allergyState: 'present', allergenOverlap: ['えび'] });

    // 予約「なし」 × 控え（空／なし／品目）
    for (const s of [null, '["なし"]', '["えび"]']) {
      expect(customerBooking({ ...baseRow, allergy_note: 'なし', allergies_json: JSON.stringify([{ kind: 'option', value: 'なし' }]), dining_snapshot_json: snap(s) }))
        .toMatchObject({ allergyState: 'none', allergenOverlap: [] });
    }

    // 予約に品目 × 控え（空／なし／別品目）
    for (const s of [null, '["なし"]', '["えび"]']) {
      expect(customerBooking({ ...baseRow, allergy_note: '卵', allergies_json: JSON.stringify([{ kind: 'option', value: '卵' }]), dining_snapshot_json: snap(s) }))
        .toMatchObject({ allergyState: 'present', allergenOverlap: ['卵'] });
    }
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
