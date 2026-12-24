import { processBookingWaitlists } from '../services/waitlist-tick.js';
import { seedExistingRestaurantFollowup } from '../test-utils/restaurant-followup-fixture.js';
import { publishScenarioVersion } from '@line-crm/db';
import { requestRestaurantFollowupApproval } from '../services/restaurant-followup.js';
/**
 * 席の空き待ちと席の来店の印（booking-plus 6 の席対応）。
 *
 * - 席の空き待ちの登録・二重登録は409・一覧・取り消し。
 * - 予約の取り消しで卓が空いたら、人数が入る組の早い順に1組だけカードが1通。
 *   先頭の人数に合わない卓では、後ろの組を飛ばして案内しない。
 * - 「来店した」→案内済み、「遅れる」→分数だけ、「来なかった」→無断。
 *   だれがいつ付けたかが残り、取り消せる。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, test, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

const commonSender=vi.hoisted(()=>vi.fn(async(..._args:unknown[])=>({requestId:null})));
vi.mock('../services/line-proxy-send.js',()=>({pushViaHarnessProxy:commonSender}));

const authMocks = vi.hoisted(() => ({
  getPlatformSetting: async () => 'false', // Explicit Off fixture for route authorization.
  getStaffByApiKey: vi.fn(async () => null),
  getStaffByAdminSession: vi.fn(async () => null),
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

vi.mock('../features/booking/booking-automatic-line.js',()=>({sendAutomaticBookingLine:vi.fn(async()=>true)}));
import { sendAutomaticBookingLine } from '../features/booking/booking-automatic-line.js';

const cardSender = vi.mocked(sendAutomaticBookingLine);

const { authMiddleware } = await import('../middleware/auth.js');
const { restaurantTest } = await import('./restaurant-test.js');
type Env = import('../index.js').Env;

const here = dirname(fileURLToPath(import.meta.url));
let testDb: SqliteD1;
let env: Env['Bindings'];

const TENANT = '00000000-0000-4000-8000-000000000001';
const SLOT = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
const SLOT_END = new Date(Date.parse(SLOT) + 2 * 60 * 60 * 1000).toISOString();
const SLOT_DATE = SLOT.slice(0, 10);

function seedStore() {
  testDb.raw.prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = ?`).run(TENANT);
  testDb.raw.prepare(
    'INSERT INTO rt_organizations (id, account_id, tenant_id, name) VALUES (?, ?, ?, ?)',
  ).run('org-s', 'account-1', TENANT, 'S店');
  testDb.raw.prepare(
    `INSERT INTO rt_stores (id, organization_id, name, code, line_account_id, status)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run('store-s', 'org-s', 'S店', 'S', 'account-9', 'active');
  testDb.raw.prepare(
    `INSERT INTO rt_tables (id, store_id, code, label, seat_type, min_capacity, max_capacity, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('table-1', 'store-s', 'T1', 'テーブル1', 'table', 1, 2, 1);
  testDb.raw.prepare(
    `INSERT INTO rt_tables (id, store_id, code, label, seat_type, min_capacity, max_capacity, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('table-2', 'store-s', 'T2', 'テーブル2', 'table', 2, 6, 1);
  testDb.raw.prepare(
    `INSERT INTO line_accounts (id, name, channel_id, channel_secret, channel_access_token)
     VALUES (?, ?, ?, ?, ?)`,
  ).run('account-9', 'S店', 'channel-s', 'secret-s', 'token-s');
  seedExistingRestaurantFollowup(testDb,'store-s');
}

function seedReservation(id: string, status = 'confirmed', tableId: string | null = 'table-1') {
  testDb.raw.prepare(
    `INSERT INTO rt_reservations
      (id, store_id, source, customer_name, guest_count, starts_at, ends_at, table_id, status)
     VALUES (?, 'store-s', 'manual', '予約客', 2, ?, ?, ?, ?)`,
  ).run(id, SLOT, SLOT_END, tableId, status);
}

function app() {
  const instance = new Hono<Env>();
  instance.use('*', authMiddleware);
  instance.route('/', restaurantTest);
  return instance;
}

function post(path: string, body: unknown) {
  return app().request(`${path}?account_id=account-1`, {
    method: 'POST',
    headers: { Authorization: 'Bearer owner-key', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, env);
}

function get(path: string) {
  const separator = path.includes('?') ? '&' : '?';
  return app().request(`${path}${separator}account_id=account-1`, {
    headers: { Authorization: 'Bearer owner-key' },
  }, env);
}

function patch(path: string, body: unknown) {
  const id=path.match(/^\/api\/restaurant-test\/reservations\/([^/?]+)(?:\?|$)/)?.[1];
  if(id&&body&&typeof body==='object'&&!('expectedVersion' in body))body={...body,expectedVersion:((testDb.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(id)) as {customer_version:number}|undefined)?.customer_version??1};

  return app().request(`${path}?account_id=account-1`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner-key', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, env);
}

function del(path: string) {
  return app().request(`${path}${path.includes('?')?'&':'?'}account_id=account-1`, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer owner-key' },
  }, env);
}

describe('卓の停止と予約移動の一括確認', () => {
  function fixture() {
    if (!testDb.raw.prepare("PRAGMA table_info(rt_reservations)").all().some((row) => (row as {name:string}).name === 'confirmation_revision')) {
      testDb.raw.exec('ALTER TABLE rt_reservations ADD COLUMN confirmation_revision INTEGER NOT NULL DEFAULT 1');
    }
    seedReservation('stop-r1');
    testDb.raw.prepare("UPDATE rt_reservations SET starts_at='2099-01-01T10:00:00Z', ends_at='2099-01-01T11:00:00Z' WHERE id='stop-r1'").run();
    seedReservation('stop-r2');
    testDb.raw.prepare("UPDATE rt_reservations SET starts_at='2099-01-01T12:00:00Z', ends_at='2099-01-01T13:00:00Z' WHERE id='stop-r2'").run();
    return { storeId: 'store-s', expectedTableRevision: 1, reservations: [
      { id: 'stop-r1', expectedRevision: 1, targetTableId: null as string | null },
      { id: 'stop-r2', expectedRevision: 1, targetTableId: null as string | null },
    ] };
  }
  function state() {
    return { table: testDb.raw.prepare("SELECT is_active, confirmation_revision FROM rt_tables WHERE id='table-1'").get(),
      reservations: testDb.raw.prepare("SELECT id,table_id,confirmation_revision FROM rt_reservations WHERE id LIKE 'stop-r%' ORDER BY id").all() };
  }
  it('古い卓の版では予約も卓も変更せず409を返す', async () => {
    const body = fixture(); const before = state(); body.expectedTableRevision = 2;
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(409); expect(state()).toEqual(before);
  });
  it('同じ件数でも確認した卓とは別の予約が混じれば409を返す', async () => {
    const body = fixture(); seedReservation('stop-r3', 'confirmed', 'table-2');
    testDb.raw.prepare("UPDATE rt_reservations SET starts_at='2099-01-01T14:00:00Z', ends_at='2099-01-01T15:00:00Z' WHERE id='stop-r3'").run();
    body.reservations[1].id = 'stop-r3'; const before = state();
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(409); expect(state()).toEqual(before);
  });
  it('古い予約の版では何も変更せず409を返す', async () => {
    const body = fixture(); const before = state(); body.reservations[1].expectedRevision = 2;
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(409); expect(state()).toEqual(before);
  });
  it('途中の更新が失敗するとすべて巻き戻る', async () => {
    const body = fixture(); const before = state();
    testDb.raw.exec("CREATE TRIGGER reject_second_stop BEFORE UPDATE ON rt_reservations WHEN OLD.id='stop-r2' BEGIN SELECT RAISE(ABORT, 'CHECK constraint failed: fixture'); END");
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(409); expect(state()).toEqual(before);
  });
  it.each(['closure_conflict', 'customer_table_conflict'])('%s は理由付き409で全更新を戻す', async (code) => {
    const body = fixture(); const before = state();
    testDb.raw.exec(`CREATE TRIGGER reject_conflict BEFORE UPDATE ON rt_reservations WHEN OLD.id='stop-r2' BEGIN SELECT RAISE(ABORT, '${code}'); END`);
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code, reason: expect.any(String) });
    expect(state()).toEqual(before);
  });
  it('同じ確認の二重実行は一度だけ成功する', async () => {
    const body = fixture();
    const responses = await Promise.all([post('/api/restaurant-test/tables/table-1/stop', body), post('/api/restaurant-test/tables/table-1/stop', body)]);
    expect(responses.map(r => r.status).sort()).toEqual([200,409]);
    expect(state().table).toEqual({ is_active: 0, confirmation_revision: 2 });
  });
  it('確認した予約を入る卓へ移して停止する', async () => {
    const body = fixture(); body.reservations[0].targetTableId = 'table-2';
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(200);
    expect(state().reservations).toEqual([{ id: 'stop-r1', table_id: 'table-2', confirmation_revision: 2 }, { id: 'stop-r2', table_id: null, confirmation_revision: 2 }]);
  });
  it('止める卓を連結席として使う予約があれば、何も変えずに付け替えを頼む409を返す', async () => {
    const body = fixture();
    testDb.raw.exec("UPDATE rt_tables SET join_group='g1' WHERE id='table-1'; INSERT INTO rt_tables (id, store_id, code, label, seat_type, min_capacity, max_capacity, is_active, join_group) VALUES ('table-3','store-s','T3','テーブル3','table',1,2,1,'g1')");
    testDb.raw.prepare(`INSERT INTO rt_reservations (id, store_id, source, customer_name, guest_count, starts_at, ends_at, table_id, status)
      VALUES ('stop-l1','store-s','manual','予約客',4,'2099-01-02T10:00:00Z','2099-01-02T11:00:00Z','table-3','confirmed')`).run();
    expect(testDb.raw.prepare("SELECT table_id FROM rt_reservation_table_links WHERE reservation_id='stop-l1' ORDER BY table_id").all()).toEqual([{ table_id: 'table-1' }, { table_id: 'table-3' }]);
    const before = state();
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'linked_seat_review', reservationIds: ['stop-l1'], reason: expect.any(String) });
    expect(state()).toEqual(before);
  });
  it('止める卓が連結席の主卓なら、移した先に合わせて連結のリンクも付け替わり、止めた卓へのリンクは残らない', async () => {
    const body = fixture();
    testDb.raw.exec("UPDATE rt_tables SET join_group='g1' WHERE id='table-1'; INSERT INTO rt_tables (id, store_id, code, label, seat_type, min_capacity, max_capacity, is_active, join_group) VALUES ('table-3','store-s','T3','テーブル3','table',1,2,1,'g1')");
    testDb.raw.prepare(`INSERT INTO rt_reservations (id, store_id, source, customer_name, guest_count, starts_at, ends_at, table_id, status)
      VALUES ('stop-r3','store-s','manual','予約客',4,'2099-01-02T10:00:00Z','2099-01-02T11:00:00Z','table-1','confirmed')`).run();
    const links = () => testDb.raw.prepare("SELECT table_id FROM rt_reservation_table_links WHERE reservation_id='stop-r3' ORDER BY table_id").all();
    expect(links()).toEqual([{ table_id: 'table-1' }, { table_id: 'table-3' }]);
    body.reservations.push({ id: 'stop-r3', expectedRevision: 1, targetTableId: 'table-2' });
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(200);
    expect(links()).toEqual([{ table_id: 'table-2' }]);
    expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_reservation_table_links WHERE table_id='table-1'").get()).toEqual({ n: 0 });
  });
  it.each([[-20 * 60_000, '確認してから時間がたった'], [5 * 60_000, '未来の時刻']])('確認の時刻がサーバー時刻とずれる（%s ms・%s）と、何も変えずに409を返す', async (offset) => {
    const body = { ...fixture(), asOf: new Date(Date.now() + offset).toISOString() }; const before = state();
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'stale_confirmation', reason: expect.any(String) });
    expect(state()).toEqual(before);
  });
  it('確認の時刻ちょうどに終わる予約は止める対象に入らない', async () => {
    const asOf = new Date(Date.now() - 1000).toISOString();
    const body = { ...fixture(), asOf };
    testDb.raw.prepare(`INSERT INTO rt_reservations (id, store_id, source, customer_name, guest_count, starts_at, ends_at, table_id, status)
      VALUES ('stop-b1','store-s','manual','予約客',2,?,?,'table-1','confirmed')`).run(new Date(Date.parse(asOf) - 3600_000).toISOString(), asOf);
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(200);
    expect(state().table).toEqual({ is_active: 0, confirmation_revision: 2 });
  });
  it('確認の時刻の1秒あとに終わる予約は止める対象に入り、確認に無ければ409を返す', async () => {
    const asOf = new Date(Date.now() - 1000).toISOString();
    const body = { ...fixture(), asOf };
    testDb.raw.prepare(`INSERT INTO rt_reservations (id, store_id, source, customer_name, guest_count, starts_at, ends_at, table_id, status)
      VALUES ('stop-b2','store-s','manual','予約客',2,?,?,'table-1','confirmed')`).run(new Date(Date.parse(asOf) - 3600_000).toISOString(), new Date(Date.parse(asOf) + 1000).toISOString());
    const before = state();
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(409); expect(state()).toEqual(before);
  });
  it('移す先の卓に本物の臨時休業があれば、何も変えずに理由付き409を返す', async () => {
    const body = fixture(); body.reservations[0].targetTableId = 'table-2';
    testDb.raw.prepare("INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,start_time,end_time,kind,table_ids_json,periods_json) VALUES('stop-closure','store-s','2099-01-01','2099-01-01',0,'18:30','19:30','other',?,?)")
      .run('["table-2"]', '[{"startsAt":"2099-01-01T09:30:00Z","endsAt":"2099-01-01T10:30:00Z"}]');
    const before = state();
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'closure_conflict', reason: expect.any(String) });
    expect(state()).toEqual(before);
  });
  it('移す先の卓に重なる本物の予約があれば、何も変えずに理由付き409を返す', async () => {
    const body = fixture(); body.reservations[0].targetTableId = 'table-2';
    seedReservation('stop-o1', 'confirmed', 'table-2');
    testDb.raw.prepare("UPDATE rt_reservations SET starts_at='2099-01-01T10:30:00Z', ends_at='2099-01-01T11:30:00Z' WHERE id='stop-o1'").run();
    const before = state();
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'move_target_conflict', reason: expect.any(String) });
    expect(state()).toEqual(before);
  });
  it('卓を移して止めても予約の数は変わらず、席の数だけ止めた卓の分が減る', async () => {
    const body = fixture(); body.reservations[0].targetTableId = 'table-2';
    testDb.raw.exec("INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity) VALUES('stop-slot','store-s','2099-01-01T10:00:00Z',8)");
    const slot = () => testDb.raw.prepare("SELECT reserved_count,total_capacity FROM rt_inventory_slots WHERE id='stop-slot'").get() as { reserved_count: number; total_capacity: number };
    const before = slot();
    const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(200);
    // 予約は消えずに移っただけなので、予約の数はそのまま。席の数は残る卓（テーブル2の6席）だけになる。
    expect(slot()).toEqual({ reserved_count: before.reserved_count, total_capacity: 6 });
  });
  it('確認後に予約が追加されるとすべて保ったまま409になる', async () => {
    const body = fixture(); seedReservation('stop-r3');
    testDb.raw.prepare("UPDATE rt_reservations SET starts_at='2099-01-01T14:00:00Z', ends_at='2099-01-01T15:00:00Z' WHERE id='stop-r3'").run();
    const before = state(); const response = await post('/api/restaurant-test/tables/table-1/stop', body);
    expect(response.status).toBe(409); expect(state()).toEqual(before);
  });
});

beforeEach(() => {
  authMocks.getStaffByApiKey.mockReset();
  authMocks.getStaffByApiKey.mockResolvedValue(null);
  authMocks.getStaffByAdminSession.mockReset();
  authMocks.getStaffByAdminSession.mockResolvedValue(null);
  authMocks.lineAccounts = [
    { id: 'account-1', name: '統括', is_active: 1, channel_access_token: 'token-1' },
    { id: 'account-9', name: 'S店', is_active: 1, channel_access_token: 'token-s' },
  ];
  testDb = createTestD1({ loginPolicy: 'off' });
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
    LIFF_URL: 'https://liff.line.me/test123', LINE_CHANNEL_ID: 'unused',
    LINE_LOGIN_CHANNEL_ID: 'unused', LINE_LOGIN_CHANNEL_SECRET: 'unused',
    WORKER_URL: 'https://worker.example.test',
    LINE_CREDENTIAL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  };
  cardSender.mockClear();commonSender.mockClear();
  seedStore();
});

async function approveFollowup(){
 await publishScenarioVersion(testDb.db,'restaurant-followup:store-s',{staffId:'owner',idempotencyKey:crypto.randomUUID()});
 const t=testDb.raw.prepare("SELECT template_version FROM rt_store_followup_templates WHERE store_id='store-s'").get() as {template_version:number};
 const a=await requestRestaurantFollowupApproval(testDb.db,'store-s',t.template_version,'owner');expect(a).not.toBeNull();
 testDb.raw.prepare("UPDATE rt_approval_requests SET status='approved' WHERE id=?").run(a!.id);
}

describe('席の空き待ち', () => {
  test('古い確認では取消も次の組への通知もしない', async () => {
    const created = await post('/api/restaurant-test/seat-waitlist', { storeId: 'store-s', startsAt: SLOT, guestCount: 2, customerName: '試験', lineUid: 'U-seat-a' });
    const id = (await created.json() as { data: { id: string } }).data.id;
    await post('/api/restaurant-test/seat-waitlist', { storeId: 'store-s', startsAt: SLOT, guestCount: 2, customerName: '次の組', lineUid: 'U-next' });
    testDb.raw.prepare("UPDATE rt_seat_waitlist SET status='invited',table_id='table-1',hold_expires_at=?,confirmation_revision=confirmation_revision+1 WHERE id=?").run(SLOT, id);
    const response = await del(`/api/restaurant-test/seat-waitlist/${id}?expectedConfirmationRevision=1`);
    expect(response.status).toBe(409);
    expect(testDb.raw.prepare('SELECT status FROM rt_seat_waitlist WHERE id=?').get(id)).toEqual({ status: 'invited' });
    expect(testDb.raw.prepare("SELECT status FROM rt_seat_waitlist WHERE line_uid='U-next'").get()).toEqual({ status: 'waiting' });
    expect(cardSender).not.toHaveBeenCalled();
    expect(commonSender).not.toHaveBeenCalled();
  });
  test('見回りだけでは確認した版が変わらず取消できる', async () => {
    const created = await post('/api/restaurant-test/seat-waitlist', { storeId: 'store-s', startsAt: SLOT, guestCount: 2, customerName: '試験', lineUid: 'U-seat-a' });
    const id = (await created.json() as { data: { id: string } }).data.id;
    testDb.raw.exec("UPDATE rt_tables SET is_active=0 WHERE store_id='store-s'");
    await processBookingWaitlists(env, undefined, 'store-s');
    expect((await del(`/api/restaurant-test/seat-waitlist/${id}?expectedConfirmationRevision=1`)).status).toBe(200);
  });
  test('読み取り後に版が変われば取消と送信をしない', async () => {
    const created = await post('/api/restaurant-test/seat-waitlist', { storeId: 'store-s', startsAt: SLOT, guestCount: 2, customerName: '試験', lineUid: 'U-seat-a' });
    const id = (await created.json() as { data: { id: string } }).data.id;
    const original = testDb.db.prepare.bind(testDb.db);
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql) => {
      if (sql.includes("status = 'cancelled'") && sql.includes('UPDATE rt_seat_waitlist')) {
        testDb.raw.prepare('UPDATE rt_seat_waitlist SET confirmation_revision=confirmation_revision+1 WHERE id=?').run(id);
      }
      return original(sql);
    });
    try {
      expect((await del(`/api/restaurant-test/seat-waitlist/${id}?expectedConfirmationRevision=1`)).status).toBe(409);
      expect(testDb.raw.prepare('SELECT status FROM rt_seat_waitlist WHERE id=?').get(id)).toEqual({ status: 'waiting' });
      expect(cardSender).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });
  test('一致する確認は一度だけ取り消せる', async () => {
    const created = await post('/api/restaurant-test/seat-waitlist', { storeId: 'store-s', startsAt: SLOT, guestCount: 2, customerName: '試験', lineUid: 'U-seat-a' });
    const id = (await created.json() as { data: { id: string } }).data.id;
    expect((await del(`/api/restaurant-test/seat-waitlist/${id}?expectedConfirmationRevision=1`)).status).toBe(200);
    expect((await del(`/api/restaurant-test/seat-waitlist/${id}?expectedConfirmationRevision=1`)).status).toBe(409);
    expect(testDb.raw.prepare('SELECT status,confirmation_revision FROM rt_seat_waitlist WHERE id=?').get(id)).toEqual({ status: 'cancelled', confirmation_revision: 2 });
  });
  test('登録・二重登録は409・一覧・取り消し', async () => {
    const body = {
      storeId: 'store-s', startsAt: SLOT, guestCount: 2,
      customerName: '山本', lineUid: 'U-seat-a',
    };
    const first = await post('/api/restaurant-test/seat-waitlist', body);
    expect(first.status).toBe(201);
    const id = (await first.json() as { success: boolean; data: { id: string } }).data.id;

    const duplicate = await post('/api/restaurant-test/seat-waitlist', body);
    expect(duplicate.status).toBe(409);

    const listed = await get(`/api/restaurant-test/seat-waitlist?storeId=store-s&startsAt=${encodeURIComponent(SLOT)}`);
    expect(listed.status).toBe(200);
    const listedBody = await listed.json() as {
      success: boolean; data: { waitlist: Array<{ id: string; status: string }> };
    };
    expect(listedBody.data.waitlist).toHaveLength(1);
    expect(listedBody.data.waitlist[0]).toMatchObject({ id, status: 'waiting' });

    const cancelled = await del(`/api/restaurant-test/seat-waitlist/${id}`);
    expect(cancelled.status).toBe(200);
  });

  test.each([true,false])('待ち設定=%sでも取り消しで空いた卓に入る組だけカードが1通', async enabled => {
    seedReservation('res-full');
    testDb.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='table-2'");
    // 2名の組（テーブル1に入る）と6名の組（テーブル1に入らない）。
    await post('/api/restaurant-test/seat-waitlist', {
      storeId: 'store-s', startsAt: SLOT, guestCount: 2,
      customerName: '入る組', lineUid: 'U-fit',
    });
    await post('/api/restaurant-test/seat-waitlist', {
      storeId: 'store-s', startsAt: SLOT, guestCount: 6,
      customerName: '入らない組', lineUid: 'U-unfit',
    });

    testDb.raw.exec(`INSERT INTO friends(id,line_account_id,line_user_id,display_name,is_following) VALUES('friend-fit','account-9','U-fit','試験の組',1)`);
    await approveFollowup();
    testDb.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look','account-9','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',waitlistEnabled:enabled}}));
    const cancelled = await patch('/api/restaurant-test/reservations/res-full', { status: 'cancelled' });
    expect(cancelled.status).toBe(200);

    expect(cardSender).not.toHaveBeenCalled();expect(commonSender).toHaveBeenCalledTimes(1);
    expect(commonSender.mock.calls[0]?.[2]).toBe('U-fit');
    const card = JSON.stringify(commonSender.mock.calls[0]?.[3]);
    expect(card).toContain('この時間で予約する');
    expect(card).toContain('今回は見送る');
    expect(card).toContain('seat_waitlist=');
    const rows = testDb.raw.prepare(
      `SELECT customer_name, status, table_id FROM rt_seat_waitlist ORDER BY created_at`).all() as Array<{
      customer_name: string; status: string; table_id: string | null;
    }>;
    expect(rows[0]).toMatchObject({ customer_name: '入る組', status: 'invited', table_id: 'table-1' });
    expect(rows[1]).toMatchObject({ customer_name: '入らない組', status: 'waiting' });
  });
});

describe('取り消しで空いた席の繰り上げ（実機 THE SHED の再現）', () => {
  const START = (() => { const d = new Date(Date.now() + 6 * 86_400_000); d.setUTCHours(10, 0, 0, 0); return d.toISOString(); })();
  const END = new Date(Date.parse(START) + 120 * 60_000).toISOString();
  async function seedFullSlotWithLineWaiter() {
    testDb.raw.exec("UPDATE rt_tables SET is_active=0");
    for (const id of ['t5a', 't5b']) testDb.raw.prepare(`INSERT INTO rt_tables (id,store_id,code,label,seat_type,min_capacity,max_capacity,is_active) VALUES (?,'store-s',?,?,'table',3,5,1)`).run(id, id, id);
    for (const [id, table] of [['qa-a', 't5a'], ['qa-b', 't5b']]) testDb.raw.prepare(`INSERT INTO rt_reservations (id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES (?,'store-s','manual','店で入れた組',5,?,?,?,'confirmed')`).run(id, START, END, table);
    testDb.raw.exec(`INSERT INTO friends(id,line_account_id,line_user_id,display_name,is_following) VALUES('friend-w','account-9','U-w','待つ客',1)`);
    const { insertSeatWaitlistEntry } = await import('./restaurant-test-definition.js');
    expect(await insertSeatWaitlistEntry(testDb.db, { storeId: 'store-s', startsAt: START, endsAt: END, guestCount: 5, customerName: '待つ客', customerPhone: null, lineUid: 'U-w' })).toMatchObject({ ok: true });
  }
  const waiter = () => testDb.raw.prepare('SELECT status,table_id,notified_at IS NOT NULL notified FROM rt_seat_waitlist').get();

  test('卓の自動割り当てがオフの店でも、取り消しで空いた卓を先頭の組に仮押さえして知らせる', async () => {
    await seedFullSlotWithLineWaiter();
    await approveFollowup();
    testDb.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('auto','account-9','restaurant.table_auto_assignment:store-s',?)").run(JSON.stringify({ version: 1, data: { enabled: false } }));
    expect((await patch('/api/restaurant-test/reservations/qa-a', { status: 'cancelled' })).status).toBe(200);
    expect(waiter()).toMatchObject({ status: 'invited', table_id: 't5a', notified: 1 });
    expect(commonSender).toHaveBeenCalledTimes(1);
    expect(commonSender.mock.calls[0]?.[2]).toBe('U-w');
  });

  // REVIEW-WAITLIST 要修正3（migration 834）。仮押さえ中の待ちがいても、空き卓があれば卓未定の予約を通す。
  test('卓の自動割り当てがオフの店で仮押さえ中の待ちがいても、空き卓があれば未配席の予約を受け付ける', async () => {
    await seedFullSlotWithLineWaiter();
    testDb.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('auto','account-9','restaurant.table_auto_assignment:store-s',?)").run(JSON.stringify({ version: 1, data: { enabled: false } }));
    expect((await patch('/api/restaurant-test/reservations/qa-a', { status: 'cancelled' })).status).toBe(200);
    expect(waiter()).toMatchObject({ status: 'invited', table_id: 't5a' });
    // 仮押さえの後で卓が1つ空く（店が卓を足した）。オフの店は新しい予約を未配席で入れる。
    testDb.raw.exec(`INSERT INTO rt_tables (id,store_id,code,label,seat_type,min_capacity,max_capacity,is_active) VALUES ('t2','store-s','t2','t2','table',1,2,1)`);
    expect(() => testDb.raw.prepare(`INSERT INTO rt_reservations (id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES ('walk','store-s','manual','空き卓の組',2,?,?,NULL,'confirmed')`).run(START, END)).not.toThrow();
  });

  test('自動配席オフの店で仮押さえ中でも、管理画面の手入力は結合卓で入る組を卓未定で受け付け、その2卓を使い切ったあとの組は断る', async () => {
    await seedFullSlotWithLineWaiter();
    testDb.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('auto','account-9','restaurant.table_auto_assignment:store-s',?)").run(JSON.stringify({ version: 1, data: { enabled: false } }));
    expect((await patch('/api/restaurant-test/reservations/qa-a', { status: 'cancelled' })).status).toBe(200);
    expect(waiter()).toMatchObject({ status: 'invited', table_id: 't5a' });
    for (const id of ['j1', 'j2']) testDb.raw.prepare(`INSERT INTO rt_tables (id,store_id,code,label,seat_type,min_capacity,max_capacity,is_active,join_group) VALUES (?,'store-s',?,?,'table',1,4,1,'g')`).run(id, id, id);
    testDb.raw.prepare("INSERT OR REPLACE INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store-s',?,'test')").run(JSON.stringify(Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '11:00', closesAt: '23:30' }] }))));
    const six = await post('/api/restaurant-test/reservations/manual', { storeId: 'store-s', customerName: '6名の組', guestCount: 6, startsAt: START, endsAt: END, source: 'phone' });
    expect(six.status, await six.clone().text()).toBe(201);
    expect((await six.json() as { data: { tableId: string | null } }).data.tableId).toBeNull();
    const pair = await post('/api/restaurant-test/reservations/manual', { storeId: 'store-s', customerName: '2名の組', guestCount: 2, startsAt: START, endsAt: END, source: 'phone' });
    expect(pair.status).toBe(409);
    expect(waiter()).toMatchObject({ status: 'invited', table_id: 't5a' });
  });

  test('管理画面の手入力も、書く直前に関係する変更で止まったら1回だけ読み直し、2回とも止まったら満席と断定しない文で断る', async () => {
    testDb.raw.exec("UPDATE rt_tables SET is_active=0");
    for (const id of ['m1', 'm2', 'm3']) testDb.raw.prepare(`INSERT INTO rt_tables (id,store_id,code,label,seat_type,min_capacity,max_capacity,is_active) VALUES (?,'store-s',?,?,'table',1,4,1)`).run(id, id, id);
    testDb.raw.prepare("INSERT OR REPLACE INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store-s',?,'test')").run(JSON.stringify(Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '11:00', closesAt: '23:30' }] }))));
    const prepare = testDb.db.prepare.bind(testDb.db);
    let inserted = 0, limit = 1;
    const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
      if (inserted < limit && sql.includes('(id, store_id, source, entry_point, external_id')) {
        inserted++;
        testDb.raw.prepare("INSERT INTO rt_reservations (id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES (?,'store-s','manual','割り込み',2,?,?,NULL,'confirmed')").run(`cut-in-${inserted}`, START, END);
      }
      return prepare(sql);
    });
    try {
      const once = await post('/api/restaurant-test/reservations/manual', { storeId: 'store-s', customerName: '1回目', guestCount: 2, startsAt: START, endsAt: END, source: 'phone' });
      expect(once.status, await once.clone().text()).toBe(201);
      expect(inserted).toBe(1);
      inserted = 0; limit = 2;
      testDb.raw.exec("DELETE FROM rt_reservations WHERE customer_name IN ('1回目','割り込み')");
      const twice = await post('/api/restaurant-test/reservations/manual', { storeId: 'store-s', customerName: '2回目', guestCount: 2, startsAt: START, endsAt: END, source: 'phone' });
      expect(inserted).toBe(2);
      expect(twice.status).toBe(409);
      expect(await twice.json()).toMatchObject({ code: 'availability_changed', error: 'お店の受付の内容が変わりました。もう一度お選びください' });
      expect(testDb.raw.prepare("SELECT count(*) n FROM rt_reservations WHERE customer_name='2回目'").get()).toEqual({ n: 0 });
    } finally { spy.mockRestore(); }
  });

  test('LINE来店フォローが承認前（作成待ち）の店でも、繰り上げた組へ決まった案内が1通届き、あとで承認しても2通にしない', async () => {
    await seedFullSlotWithLineWaiter();
    expect((await patch('/api/restaurant-test/reservations/qa-a', { status: 'cancelled' })).status).toBe(200);
    expect(waiter()).toMatchObject({ status: 'invited', table_id: 't5a', notified: 1 });
    expect(cardSender).toHaveBeenCalledTimes(1);
    expect(cardSender.mock.calls[0]?.[1]).toMatchObject({ to: 'U-w', accountId: 'account-9', featureId: 'restaurant_test' });
    expect(commonSender).not.toHaveBeenCalled();
    // 承認されて送信中に切り替わっても、2件目の取り消し・見回りで同じ招待を重ねて送らない。
    await approveFollowup();
    expect((await patch('/api/restaurant-test/reservations/qa-b', { status: 'cancelled' })).status).toBe(200);
    await processBookingWaitlists(env, 'account-9', 'store-s');
    expect(cardSender).toHaveBeenCalledTimes(1);
    expect(commonSender).not.toHaveBeenCalled();
  });

  test('見回りで決まった案内を送ったあとに承認され、残っていた出来事からフォローの仕事が作られても、フォローは重ねて送らない', async () => {
    await seedFullSlotWithLineWaiter();
    expect((await patch('/api/restaurant-test/reservations/qa-a', { status: 'cancelled' })).status).toBe(200);
    expect(cardSender).toHaveBeenCalledTimes(1);
    expect(waiter()).toMatchObject({ status: 'invited', notified: 1 });
    // 毎分の見回り・LIFF の見送りは出来事の処理を呼ばない。招待の出来事がフォロー未処理のまま残った形にする。
    testDb.raw.exec("UPDATE rt_reservation_event_receipts SET status='pending',lease_until=NULL,next_attempt_at=NULL WHERE consumer_key='followup' AND event_id IN (SELECT id FROM rt_reservation_events WHERE event_type='restaurant.waitlist.invited')");
    await approveFollowup();
    const { processRestaurantEvents } = await import('../services/restaurant-events.js');
    const { processScenarioSourceJobs } = await import('../features/scenarios/scenario-source-jobs.js');
    await processRestaurantEvents(env, 'store-s');
    await processScenarioSourceJobs(env);
    expect(commonSender).not.toHaveBeenCalled();
    expect(cardSender).toHaveBeenCalledTimes(1);
  });

  test('旧型のフォローの仕事があとの時刻に予定されている間は、見回りは決まった案内を送らずフォローに任せる', async () => {
    await seedFullSlotWithLineWaiter();
    testDb.raw.exec("UPDATE rt_store_followup_step_bindings SET offset_minutes=10 WHERE store_id='store-s' AND trigger='waitlist_invited'");
    await approveFollowup();
    expect((await patch('/api/restaurant-test/reservations/qa-a', { status: 'cancelled' })).status).toBe(200);
    expect(testDb.raw.prepare("SELECT status FROM scenario_source_jobs WHERE source_kind='restaurant_waitlist'").all()).toEqual([{ status: 'pending' }]);
    await processBookingWaitlists(env, 'account-9', 'store-s');
    expect(cardSender).not.toHaveBeenCalled();
    expect(commonSender).not.toHaveBeenCalled();
  });

  test('来店フォローは承認済みでも「キャンセル待ちの案内」の行がオフなら、決まった案内を1通送る', async () => {
    await seedFullSlotWithLineWaiter();
    // 行を変えると承認が外れる（DB の仕組み）ので、行をオフにしてから承認する。
    testDb.raw.exec("UPDATE rt_store_followup_step_bindings SET enabled=0 WHERE store_id='store-s' AND trigger='waitlist_invited'");
    await approveFollowup();
    expect(testDb.raw.prepare("SELECT sending_status FROM rt_store_followup_templates WHERE store_id='store-s'").get()).toEqual({ sending_status: 'active' });
    expect((await patch('/api/restaurant-test/reservations/qa-a', { status: 'cancelled' })).status).toBe(200);
    expect(waiter()).toMatchObject({ status: 'invited', notified: 1 });
    expect(cardSender).toHaveBeenCalledTimes(1);
    expect(commonSender).not.toHaveBeenCalled();
  });

  test('来店フォローを承認したあと店が止めた場合も、決まった案内を1通送る', async () => {
    await seedFullSlotWithLineWaiter();
    await approveFollowup();
    testDb.raw.exec("UPDATE rt_store_followup_templates SET sending_status='stopped' WHERE store_id='store-s'");
    expect((await patch('/api/restaurant-test/reservations/qa-a', { status: 'cancelled' })).status).toBe(200);
    expect(waiter()).toMatchObject({ status: 'invited', notified: 1 });
    expect(cardSender).toHaveBeenCalledTimes(1);
    expect(commonSender).not.toHaveBeenCalled();
  });

  test('LINE来店フォローが送信中なら、フォローの1通だけで決まった案内は重ねない', async () => {
    await seedFullSlotWithLineWaiter();
    await approveFollowup();
    expect((await patch('/api/restaurant-test/reservations/qa-a', { status: 'cancelled' })).status).toBe(200);
    expect(waiter()).toMatchObject({ status: 'invited', table_id: 't5a' });
    expect(commonSender).toHaveBeenCalledTimes(1);
    expect(cardSender).not.toHaveBeenCalled();
    // 2件目の取り消し・見回りでも増やさない。
    expect((await patch('/api/restaurant-test/reservations/qa-b', { status: 'cancelled' })).status).toBe(200);
    await processBookingWaitlists(env, 'account-9', 'store-s');
    expect(commonSender).toHaveBeenCalledTimes(1);
    expect(cardSender).not.toHaveBeenCalled();
  });
});

describe('席の来店の印', () => {
  test('来店→来店済み・遅れる→分数だけ・取り消せる', async () => {
    seedReservation('res-1');
    const visited = await post('/api/restaurant-test/reservations/res-1/visit', { kind: 'visited',expectedVersion:1,requestId:'arrive' });
    expect(visited.status).toBe(200);
    const visitedBody = await visited.json() as {
      success: boolean; data: { status: string; visit_mark: { kind: string; marked_at: string } };
    };
    expect(visitedBody.data.status).toBe('visited');
    expect(visitedBody.data.visit_mark.kind).toBe('visited');

    const undone = await del('/api/restaurant-test/reservations/res-1/visit?expectedVersion=2&requestId=undo');
    expect(undone.status).toBe(200);
    expect(await undone.json()).toMatchObject({ success: true, data: { status: 'confirmed' } });

    const late = await post('/api/restaurant-test/reservations/res-1/visit', {
      kind: 'late', lateMinutes: 10,expectedVersion:3,requestId:'late',
    });
    expect(late.status).toBe(200);
    const lateBody = await late.json() as {
      success: boolean; data: { status: string; visit_mark: { late_minutes: number } };
    };
    expect(lateBody.data.status).toBe('confirmed');
    expect(lateBody.data.visit_mark).toMatchObject({ late_minutes: 10 });

    const noMinutes = await post('/api/restaurant-test/reservations/res-1/visit', { kind: 'late' });
    expect(noMinutes.status).toBe(400);
  });
});


describe('飲食2の共通受付と権限',()=>{
 test('担当者も来店・退店でき、退店後の案内を再送しても1通だけ',async()=>{
  authMocks.getStaffByApiKey.mockResolvedValue({id:'staff-1',name:'担当',role:'staff',permission_keys:'["/restaurant-test/reservations"]',tenant_id:TENANT,is_active:1} as never);
  seedReservation('res-depart');
  testDb.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='table-2'");
  testDb.raw.exec("INSERT INTO friends(id,line_account_id,line_user_id,display_name,is_following) VALUES('friend-w','account-9','U-w','試験客',1)");
  await post('/api/restaurant-test/seat-waitlist',{storeId:'store-s',startsAt:SLOT,guestCount:2,customerName:'待つ組',lineUid:'U-w'});
  expect((await post('/api/restaurant-test/reservations/res-depart/attendance',{action:'visited',expectedVersion:1,requestId:'arrive'})).status).toBe(200);
  await approveFollowup();
  const depart=()=>post('/api/restaurant-test/reservations/res-depart/attendance',{action:'depart',expectedVersion:2,requestId:'depart'});
  expect((await depart()).status).toBe(200);expect((await depart()).status).toBe(200);
  expect(cardSender).not.toHaveBeenCalled();expect(commonSender).toHaveBeenCalledTimes(1);
  expect(testDb.raw.prepare('SELECT status,table_id FROM rt_seat_waitlist').get()).toMatchObject({status:'invited',table_id:'table-1'});
  expect((await get(`/api/restaurant-test/rotation?storeId=store-s&date=${SLOT_DATE}`)).status).toBe(200);
 });
 test('閲覧のみは更新できず、別組織の予約と集計は読めない',async()=>{
  seedReservation('res-own');
  authMocks.getStaffByApiKey.mockResolvedValue({id:'viewer-1',name:'閲覧',role:'staff',access_level:'read_only',tenant_id:TENANT,is_active:1} as never);
  expect((await post('/api/restaurant-test/reservations/res-own/attendance',{action:'visited',expectedVersion:1,requestId:'forbidden'})).status).toBe(403);
  authMocks.getStaffByApiKey.mockResolvedValue(null);
  testDb.raw.exec("INSERT INTO rt_organizations(id,account_id,name) VALUES('other-o','other-account','別組織');INSERT INTO rt_stores(id,organization_id,name,code) VALUES('other-s','other-o','別店','X')");
  testDb.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES('other-r','other-s','phone','架空客',1,?,?,'confirmed')").run(SLOT, SLOT_END);
  expect((await post('/api/restaurant-test/reservations/other-r/attendance',{action:'visited',expectedVersion:1,requestId:'other'})).status).toBe(404);
  expect((await get(`/api/restaurant-test/rotation?storeId=other-s&date=${SLOT_DATE}`)).status).toBe(404);
  expect(testDb.raw.prepare("SELECT customer_version FROM rt_reservations WHERE id='other-r'").get()).toEqual({customer_version:1});
 });
});

it.each([false,true])('飲食店: 待ちの登録設定=%s',async enabled=>{
 testDb.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look','account-9','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',primaryColor:null,backgroundColor:null,headingFont:'default',waitlistEnabled:enabled}}));
 const response=await post('/api/restaurant-test/seat-waitlist',{storeId:'store-s',startsAt:SLOT,guestCount:2,customerName:'待つ人',lineUid:'U-new'});
 expect(response.status).toBe(enabled?201:403);
 expect(testDb.raw.prepare('SELECT count(*) n FROM rt_seat_waitlist').get()).toEqual({n:enabled?1:0});
});
