/**
 * キャンセル待ちのお客さま側の口（M6 の LIFF 画面用）。
 *
 * - 自分の待ち一覧が返る（空き枠入りで開く・取り消しの確認に使う）。
 * - 招待ずみの待ちを取り消す（見送る）と、仮押さえが空いて次の人へすぐ回る。
 * - 本人確認は LIFF の id_token 検証（fetch を差し替える）。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../worker-env.js';

const access = vi.hoisted(() => ({
  canAccessAllLineAccounts: vi.fn(async (_db: unknown, _staff: unknown, ids: string[]) => (
    ids.every((id) => id === 'account-a')
  )),
}));
vi.mock('../services/account-access.js', () => access);

vi.mock('../features/booking/booking-notifier.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/booking/booking-notifier.js')>();
  return { ...actual, sendBookingNotification: vi.fn(async () => {}) };
});
vi.mock('../features/booking/booking-automatic-line.js',()=>({sendAutomaticBookingLine:vi.fn(async()=>true)}));
import { sendAutomaticBookingLine } from '../features/booking/booking-automatic-line.js';

const cardSender = vi.mocked(sendAutomaticBookingLine);

function asD1(sqlite: Database.Database): D1Database {
  const wrap = (sql: string, params: unknown[]) => ({
    first: async <T>() => (sqlite.prepare(sql).get(...params) as T | undefined) ?? null,
    all: async <T>() => {
      const stmt=sqlite.prepare(sql);
      if(stmt.reader)return {success:true,results:stmt.all(...params) as T[],meta:{}};
      const info=stmt.run(...params);
      return {success:true,results:[],meta:{changes:info.changes}};
    },
    run: async <T>() => {
      const info = sqlite.prepare(sql).run(...params);
      return { success: true, results: [], meta: { changes: info.changes } } as T;
    },
    raw: async () => [],
  });
  return {
    prepare: (sql: string) => {
      const bound = (params: unknown[]): D1PreparedStatement => ({
        bind: (...next: unknown[]) => bound(next),
        ...wrap(sql, params),
      } as unknown as D1PreparedStatement);
      return bound([]);
    },
    async batch<T>(statements: D1PreparedStatement[]) {
      const results = [];
      sqlite.exec('BEGIN');
      try {
        for (const statement of statements) results.push(await statement.all());
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
      return results as T;
    },
  } as unknown as D1Database;
}

function makeApp(db: D1Database, route: Hono<Env>) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', { id: 'owner-1', name: 'owner', role: 'owner', readOnly: false, permissionKeys: [], viewPermissionKeys: [] });
    return next();
  });
  app.route('/', route);
  const env = { DB: db, LIFF_URL: 'https://liff.line.me/test123' } as Env['Bindings'];
  return { app, env };
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };
// Keep the waitlist slot in the future so the registration tests do not expire.
const SLOT = (() => {
  const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  date.setUTCHours(5, 0, 0, 0);
  return date.toISOString();
})();
const SLOT_END = new Date(Date.parse(SLOT) + 60 * 60 * 1000).toISOString();

let sqlite: Database.Database;
let db: D1Database;
let bookingRoute: Hono<Env>;

function selfHeaders() {
  return { ...JSON_HEADERS, Authorization: 'Bearer test-id-token' };
}

function selfUrl(path: string) {
  return `${path}?liffId=liff-a-1`;
}

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'packages', 'db', 'bootstrap.sql'), 'utf8'));
  sqlite.pragma('foreign_keys = OFF');
  sqlite.prepare(`INSERT INTO line_accounts
    (id,channel_id,name,channel_access_token,channel_secret,liff_id,is_active)
    VALUES ('account-a','channel-a','A店','token','secret','liff-a-1',1)`).run();
  sqlite.prepare(`INSERT INTO friends (id, line_user_id, line_account_id, display_name, is_following)
    VALUES ('friend-a', 'U-a', 'account-a', '花子', 1),
           ('friend-b', 'U-b', 'account-a', '次郎', 1)`).run();
  sqlite.prepare(`INSERT INTO staff (id, line_account_id, name, display_name, is_active)
    VALUES ('staff-a', 'account-a', '太郎', '太郎', 1)`).run();
  sqlite.prepare(`INSERT INTO menus
    (id, line_account_id, name, duration_minutes, base_price, is_active)
    VALUES ('menu-a', 'account-a', 'カット', 60, 5000, 1)`).run();
  sqlite.exec(`INSERT INTO staff_menus(staff_id,menu_id,is_offered) VALUES('staff-a','menu-a',1);INSERT INTO booking_settings(id,line_account_id,business_hours_configured,cutoff_minutes_before,booking_window_days) VALUES('settings-a','account-a',1,0,365);`);
  for(let i=0;i<7;i++)sqlite.prepare(`INSERT INTO booking_business_hours(id,booking_settings_id,weekday,start_time,end_time,capacity) VALUES(?,'settings-a',?,'00:00','23:59',10)`).run('h'+i,i);
  sqlite.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at) VALUES('full','account-a','friend-b','staff-a','menu-a',?,?,?,'confirmed',0,?)`).run(SLOT, SLOT_END, SLOT_END, SLOT);
  for(let i=0;i<7;i++)sqlite.prepare(`INSERT INTO staff_availability_rules(id,staff_id,weekday,start_time,end_time) VALUES(?,'staff-a',?,'00:00','23:59')`).run('staff-h'+i,i);
  db = asD1(sqlite);
  ({ default: bookingRoute } = await import('./booking.js'));
  access.canAccessAllLineAccounts.mockClear();
  cardSender.mockClear();
  vi.stubGlobal('fetch', async (url: unknown) => {
    if (String(url).includes('oauth2/v2.1/verify')) {
      return new Response(JSON.stringify({ sub: 'U-a' }), { status: 200 });
    }
    throw new Error(`想定外の外部呼び出し: ${String(url)}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('待ちのお客さま側の口', () => {
  test('登録・自分の待ち一覧・取り消し', async () => {
    const { app, env } = makeApp(db, bookingRoute);
    const registered = await app.request(selfUrl('/api/liff/booking/waitlist'), {
      method: 'POST',
      headers: selfHeaders(),
      body: JSON.stringify({ staff_id: 'staff-a', menu_id: 'menu-a', starts_at: SLOT }),
    }, env);
    expect(registered.status).toBe(201);
    const id = (await registered.json() as { id: string }).id;

    // 二重登録は409。
    const duplicate = await app.request(selfUrl('/api/liff/booking/waitlist'), {
      method: 'POST',
      headers: selfHeaders(),
      body: JSON.stringify({ staff_id: 'staff-a', menu_id: 'menu-a', starts_at: SLOT }),
    }, env);
    expect(duplicate.status).toBe(409);

    const listed = await app.request(selfUrl('/api/liff/booking/waitlist'), {
      headers: selfHeaders(),
    }, env);
    expect(listed.status).toBe(200);
    const body = await listed.json() as {
      waitlist: Array<{ id: string; status: string; menu_name: string; staff_name: string }>;
    };
    expect(body.waitlist).toHaveLength(1);
    expect(body.waitlist[0]).toMatchObject({ id, status: 'waiting', menu_name: 'カット' });

    const cancelled = await app.request(selfUrl(`/api/liff/booking/waitlist/${id}`), {
      method: 'DELETE', headers: selfHeaders(),
    }, env);
    expect(cancelled.status).toBe(200);
  });

  test.each([true,false])('待ちの設定=%sでも招待ずみの見送りで次の人へすぐ回る', async enabled => {
    const { app, env } = makeApp(db, bookingRoute);
    const first = await app.request(selfUrl('/api/liff/booking/waitlist'), {
      method: 'POST',
      headers: selfHeaders(),
      body: JSON.stringify({ staff_id: 'staff-a', menu_id: 'menu-a', starts_at: SLOT }),
    }, env);
    const firstId = (await first.json() as { id: string }).id;
    // 2番目は直接入れる（本人は U-a だけ）。
    sqlite.prepare(`INSERT INTO booking_waitlist
      (id, line_account_id, staff_id, menu_id, starts_at, friend_id, identity_key)
      VALUES ('wait-b', 'account-a', 'staff-a', 'menu-a', '${SLOT}', 'friend-b', 'friend:friend-b')`).run();
    // キャンセルで空いた枠を1番目へ案内。
    sqlite.exec("DELETE FROM bookings WHERE id='full'");
    sqlite.prepare(`UPDATE booking_waitlist SET status = 'invited',
      ends_at=?,block_ends_at=?,invited_at = '2026-10-04T00:00:00.000Z',
      hold_expires_at = '2099-01-01T00:00:00.000Z' WHERE id = ?`).run(SLOT_END, SLOT_END, firstId);

    sqlite.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look','account-a','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',waitlistEnabled:enabled}}));
    const declined = await app.request(selfUrl(`/api/liff/booking/waitlist/${firstId}`), {
      method: 'DELETE', headers: selfHeaders(),
    }, env);
    expect(declined.status).toBe(200);
    // 次の人（friend-b）にカードが1通。
    expect(cardSender).toHaveBeenCalledTimes(1);
    expect(cardSender.mock.calls[0]?.[1]).toMatchObject({ to: 'U-b' });
    expect(sqlite.prepare(`SELECT status FROM booking_waitlist WHERE id = 'wait-b'`).get())
      .toMatchObject({ status: 'invited' });
  });
});

test('待ちを無効にするとLIFF登録を拒否し、再有効化で登録できる',async()=>{
 const {app,env}=makeApp(db,bookingRoute);
 const put=(waitlistEnabled:boolean)=>sqlite.prepare("INSERT OR REPLACE INTO account_settings(id,line_account_id,key,value) VALUES('look','account-a','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',primaryColor:null,backgroundColor:null,headingFont:'default',waitlistEnabled}}));
 put(false);
 expect(await(await app.request(selfUrl('/api/liff/booking/settings'),{headers:selfHeaders()},env)).json()).toMatchObject({liff_show_full_slots:true,liff_waitlist_enabled:false});
 const register=()=>app.request(selfUrl('/api/liff/booking/waitlist'),{method:'POST',headers:selfHeaders(),body:JSON.stringify({staff_id:'staff-a',menu_id:'menu-a',starts_at:SLOT})},env);
 expect((await register()).status).toBe(403);expect(sqlite.prepare('SELECT count(*) n FROM booking_waitlist').get()).toEqual({n:0});
 put(true);expect((await register()).status).toBe(201);
 put(false);expect((await register()).status).toBe(403);expect(sqlite.prepare('SELECT count(*) n FROM booking_waitlist').get()).toEqual({n:1});
});
test.each([true,false])('満席表示=%sを空き照会に適用する',async showFullSlots=>{
 sqlite.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look','account-a','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',showFullSlots}}));
 const {app,env}=makeApp(db,bookingRoute);const date=SLOT.slice(0,10);
 const response=await app.request(selfUrl(`/api/liff/booking/availability?menu_id=menu-a&staff_id=staff-a&from=${date}&to=${date}`).replace('?liffId','&liffId'),{headers:selfHeaders()},env);
 expect(response.status).toBe(200);
 const body=await response.json() as {by_staff:Array<{slots:Array<{state?:string}>}>};
 expect(body.by_staff.some(b=>b.slots.some(s=>s.state==='full'))).toBe(showFullSlots);
});
test.each(['/api/liff/booking/waitlist','/api/liff/booking/seat-waitlist'])('満席を隠すだけでも新規登録を拒否する %s',async path=>{
 sqlite.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look','account-a','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',showFullSlots:false}}));
 const {app,env}=makeApp(db,bookingRoute);
 const response=await app.request(selfUrl(path),{method:'POST',headers:selfHeaders(),body:JSON.stringify({staff_id:'staff-a',menu_id:'menu-a',starts_at:SLOT,store_id:'not-needed',guest_count:2})},{...env,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'});
 expect(response.status).toBe(403);expect(await response.json()).toMatchObject({error:'waitlist_disabled'});
});

test('別アカウントの設定オフはこの店の空き照会・待ち登録に影響しない',async()=>{
 sqlite.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id,is_active) VALUES('account-b','channel-b','B店','token','secret','liff-b',1)");
 sqlite.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look-b','account-b','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',showFullSlots:false,waitlistEnabled:false}}));
 const {app,env}=makeApp(db,bookingRoute);const date=SLOT.slice(0,10);
 const availability=await app.request(`/api/liff/booking/availability?liffId=liff-a-1&menu_id=menu-a&staff_id=staff-a&from=${date}&to=${date}`,{headers:selfHeaders()},env);
 expect(await availability.json()).toMatchObject({by_staff:expect.arrayContaining([expect.objectContaining({slots:expect.arrayContaining([expect.objectContaining({state:'full'})])})])});
 expect((await app.request(selfUrl('/api/liff/booking/waitlist'),{method:'POST',headers:selfHeaders(),body:JSON.stringify({staff_id:'staff-a',menu_id:'menu-a',starts_at:SLOT})},env)).status).toBe(201);
});

test.each([true, false])('満席表示=%sで日単位の理由も制御し、締切と休業は残す', async showFullSlots => {
  sqlite.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look-reasons','account-a','customer.look_v1',?)").run(JSON.stringify({ version: 1, data: { preset: 'line', headingFont: 'default', showFullSlots } }));
  const fullDate = SLOT.slice(0, 10);
  const closedDate = new Date(Date.parse(fullDate + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10);
  const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  const startsAt = new Date(fullDate + 'T00:00:00+09:00').toISOString();
  const endsAt = new Date(closedDate + 'T00:00:00+09:00').toISOString();
  sqlite.prepare("UPDATE bookings SET starts_at=?,ends_at=?,block_ends_at=? WHERE id='full'").run(startsAt, endsAt, endsAt);
  sqlite.exec("UPDATE menus SET cutoff_hours_before=48 WHERE id='menu-a'");
  sqlite.prepare("INSERT INTO booking_availability_exceptions(id,line_account_id,scope_kind,date_from,date_to,kind,reason) VALUES('closed-reasons','account-a','store',?,?,'closed','試験休業')").run(closedDate, closedDate);
  const { app, env } = makeApp(db, bookingRoute);
  const response = await app.request(`/api/liff/booking/availability?liffId=liff-a-1&menu_id=menu-a&staff_id=staff-a&from=${today}&to=${closedDate}`, { headers: selfHeaders() }, env);
  expect(response.status).toBe(200);
  const body = await response.json() as { by_staff: Array<{ unavailable_dates: Record<string, string> }>; closed_dates: string[] };
  expect(body.by_staff[0].unavailable_dates[today]).toBe('past_cutoff');
  expect(body.by_staff[0].unavailable_dates[closedDate]).toBe('exception_closed');
  expect(body.closed_dates).toContain(closedDate);
  if (showFullSlots) expect(body.by_staff[0].unavailable_dates[fullDate]).toBe('full');
  else expect(body.by_staff[0].unavailable_dates).not.toHaveProperty(fullDate);
});
