import { type RestaurantCustomerAvailability, type RestaurantCustomerBooking } from '@line-crm/shared';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

/**
 * 本人の席予約の一覧に、サーバーの今の時刻で決めた holdState（held／expired）を足す。
 * - 境目は空きの数えと同じ式（restaurant-seat-capacity.ts の liveHoldSql）。expired の仮押さえは空きにも戻っている
 * - status・holdExpiresAt はそのまま。pending 以外には付けない
 * - id を付けると本人のその店の1件だけ。他人の予約・無い ID は同じ空の返事
 */
vi.mock('../features/booking/booking-automatic-line.js', () => ({ sendAutomaticBookingLine: vi.fn(async () => true) }));
vi.mock('../services/waitlist-tick.js', () => ({ processBookingWaitlists: vi.fn() }));
vi.mock('@line-crm/db', async (o) => ({ ...(await o<Record<string, unknown>>()), isAccountFeatureEnabled: vi.fn(async () => true) }));
const { restaurantCustomerBooking } = await import('./restaurant-customer-booking.js');
const { resetVerifiedTokensForTest } = await import('./restaurant-customer-identity.js');

let db: SqliteD1;
const start = '2027-10-01T03:00:00.000Z';
function app() {
  const a = new Hono<Env>();
  a.use('*', async (c, next) => {
    c.env = { DB: db.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as Env['Bindings'];
    await next();
  });
  a.route('/', restaurantCustomerBooking);
  return a;
}
const request = (path: string, body?: unknown, token = 'one') =>
  app().request(path + (path.includes('?') ? '&' : '?') + 'liffId=liff1', {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
async function hold(token = 'one', requestId = `request_${token}`) {
  const r = await request('/api/liff/restaurant/holds', { storeId: 'store', startsAt: start, guestCount: 2, requestId }, token);
  expect(r.status).toBe(201);
  return ((await r.json()) as { data: RestaurantCustomerBooking }).data;
}
async function mine(query = '', token = 'one') {
  const r = await request(`/api/liff/restaurant/reservations?storeId=store${query}`, undefined, token);
  return { status: r.status, text: await r.clone().text(), data: ((await r.json()) as { data: RestaurantCustomerBooking[] }).data };
}
async function remainingTables() {
  const r = await request('/api/liff/restaurant/availability?storeId=store&date=2027-10-01&guestCount=2');
  return ((await r.json()) as { data: RestaurantCustomerAvailability }).data.slots.find((s) => s.startsAt === start)!.remainingTables;
}
const expire = (id: string, at: string) => db.raw.prepare('UPDATE rt_reservations SET hold_expires_at=? WHERE id=?').run(at, id);

beforeEach(() => {
  vi.clearAllMocks();
  resetVerifiedTokensForTest();
  db = createTestD1();
  db.raw.exec(`
 INSERT INTO tenants(id,name) VALUES('t1','1'),('t2','2');
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id,tenant_id) VALUES('a1','1','1','','','login1','liff1','t1'),('a2','2','2','','','login2','liff2','t2');
 INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('f1','Uone','a1','本人'),('f2','Utwo','a1','二人目');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a1','店');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','店','s','a1');
 INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('table1','store','1','卓1','table',4),('table2','store','2','卓2','table',4);
 INSERT INTO booking_settings(id,line_account_id,booking_window_days,cutoff_minutes_before,cancel_deadline_minutes_before) VALUES('bs','a1',365,0,0);
 `);
  db.raw
    .prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store',?,'staff')")
    .run(JSON.stringify(Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '12:00', closesAt: '16:00' }] }))));
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    const b = new URLSearchParams(String(init?.body));
    return new Response(JSON.stringify({ sub: 'U' + b.get('id_token'), aud: b.get('client_id'), exp: Date.now() / 1000 + 3600 }), { status: 200 });
  }));
});
afterEach(() => {
  db.raw.close();
  vi.unstubAllGlobals();
});

describe('holdState', () => {
  it('期限内の仮押さえは held で席を押さえ、期限を過ぎたら expired で席が空く（status・holdExpiresAt はそのまま）', async () => {
    const h = await hold();
    let [row] = (await mine()).data;
    expect(row).toMatchObject({ id: h.id, status: 'pending', holdExpiresAt: h.holdExpiresAt, holdState: 'held' });
    expect(await remainingTables()).toBe(1);
    const past = new Date(Date.now() - 1000).toISOString();
    expire(h.id, past);
    [row] = (await mine()).data;
    expect(row).toMatchObject({ id: h.id, status: 'pending', holdExpiresAt: past, holdState: 'expired' });
    expect(await remainingTables()).toBe(2);
  });

  it('期限の時刻を持たない仮押さえは席を押さえている側（held）', async () => {
    const h = await hold();
    db.raw.prepare('UPDATE rt_reservations SET hold_expires_at=NULL WHERE id=?').run(h.id);
    expect((await mine()).data[0]).toMatchObject({ status: 'pending', holdExpiresAt: null, holdState: 'held' });
    expect(await remainingTables()).toBe(1);
  });

  it('確定・取り消しの予約には付けない', async () => {
    const h = await hold();
    await request(`/api/liff/restaurant/reservations/${h.id}/confirm`, { expectedVersion: 1, customerName: '本人' });
    let [row] = (await mine()).data;
    expect(row.status).toBe('confirmed');
    expect(row).not.toHaveProperty('holdState');
    await request(`/api/liff/restaurant/reservations/${h.id}/cancel`, { expectedVersion: 2 });
    [row] = (await mine()).data;
    expect(row.status).toBe('cancelled');
    expect(row).not.toHaveProperty('holdState');
  });
});

describe('id で1件だけ読む', () => {
  it('本人のその店の1件だけを holdState つきで返す', async () => {
    const h = await hold();
    const res = await mine(`&id=${h.id}`);
    expect(res.status).toBe(200);
    expect(res.data).toEqual([expect.objectContaining({ id: h.id, holdState: 'held' })]);
    expire(h.id, new Date(Date.now() - 1000).toISOString());
    expect((await mine(`&id=${h.id}`)).data[0].holdState).toBe('expired');
  });

  it('他人の予約の ID と、無い ID は同じ空の返事', async () => {
    const other = await hold('two');
    const theirs = await mine(`&id=${other.id}`);
    const missing = await mine('&id=no-such-id');
    expect(theirs.status).toBe(200);
    expect(theirs.data).toEqual([]);
    expect(theirs.status).toBe(missing.status);
    expect(theirs.text).toBe(missing.text);
    // 本人は自分の予約を読める（対照）
    expect((await mine(`&id=${other.id}`, 'two')).data).toHaveLength(1);
  });

  it('同じ本人でも、別の店の予約はこの店の ID 読みで返さない', async () => {
    db.raw.exec("INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store2','org','二号店','s2','a2')");
    db.raw.exec("INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,status,hold_expires_at) VALUES('elsewhere','store2','line','本人','Uone',2,'2027-10-01T03:00:00.000Z','2027-10-01T04:30:00.000Z','pending','2999-01-01T00:00:00.000Z')");
    const res = await mine('&id=elsewhere');
    expect(res.status).toBe(200);
    expect(res.data).toEqual([]);
    expect(res.text).toBe((await mine('&id=no-such-id')).text);
  });

  it('一覧の100件に載らない仮押さえも読める', async () => {
    const h = await hold();
    const insert = db.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,status) VALUES(?,'store','line','本人','Uone',2,?,?,'cancelled')");
    for (let i = 0; i < 100; i += 1) {
      const at = new Date(Date.parse('2028-01-01T03:00:00Z') + i * 86400000);
      insert.run(`later-${i}`, at.toISOString(), new Date(at.getTime() + 5400000).toISOString());
    }
    expect((await mine()).data.some((row) => row.id === h.id)).toBe(false);
    expect((await mine(`&id=${h.id}`)).data).toEqual([expect.objectContaining({ id: h.id, holdState: 'held' })]);
  });
});

it('初期空き検索の人数省略は2名でも、人数なしの予約は作らず、確定には選んだ3名を使う', async () => {
  db.raw.exec("INSERT INTO rt_reservation_links(store_id,token) VALUES('store','entry')");
  const initial = await request('/api/liff/restaurant/link/entry?initial=1&date=2027-10-01');
  expect(initial.status).toBe(200);
  const data = await initial.json() as { data: { initial: { availability: Array<{guestCount:number}|null> } } };
  expect(data.data.initial.availability.some(day => day?.guestCount === 2)).toBe(true);
  const missing = await request('/api/liff/restaurant/holds', {storeId:'store',startsAt:start,requestId:'missing_party'});
  expect(missing.status).toBe(400);
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toMatchObject({n:0});
  const held = await request('/api/liff/restaurant/holds', {storeId:'store',startsAt:start,guestCount:3,requestId:'explicit_party'});
  expect(held.status).toBe(201);
  const booking = (await held.json() as {data:RestaurantCustomerBooking}).data;
  const confirmed = await request(`/api/liff/restaurant/reservations/${booking.id}/confirm`, {expectedVersion:booking.version,customerName:'本人'});
  expect(confirmed.status).toBe(200);
  expect((await confirmed.json() as {data:RestaurantCustomerBooking}).data).toMatchObject({guestCount:3,status:'confirmed'});
});
