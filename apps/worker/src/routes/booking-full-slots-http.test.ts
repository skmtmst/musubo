import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import booking from './booking.js';

let database: SqliteD1;
let app: Hono<Env>;
// viの仮時計はSQLiteの「now」を変えない。両方の時計より先の枠を用意する。
const slotDay = new Date(Date.now() + 14 * 86_400_000).toISOString().split('T')[0];
const fixtureNow = new Date(Date.parse(slotDay + 'T00:00:00Z') - 11 * 86_400_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(fixtureNow);
  database = createTestD1();
  database.raw.exec(`
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id)
      VALUES('a','channel','QA','token','secret','liff-a');
    INSERT INTO booking_settings(id,line_account_id,timezone)
      VALUES('settings','a','Asia/Tokyo');
    INSERT INTO menus(id,line_account_id,name,duration_minutes,buffer_after_minutes,base_price)
      VALUES('m','a','QA',60,0,1000);
    INSERT INTO staff(id,line_account_id,name,display_name) VALUES('s','a','QA','QA');
    INSERT INTO staff_menus(staff_id,menu_id,is_offered) VALUES('s','m',1);
    INSERT INTO staff_shifts(id,staff_id,work_date,start_time,end_time)
      VALUES('shift','s','${slotDay}','10:00','14:00');
    INSERT INTO friends(id,line_user_id,display_name,line_account_id,is_following)
      VALUES('f','U-test','QA','a',1);
    INSERT INTO bookings(id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
      VALUES('b','a','f','m','s','${slotDay}T01:00:00.000Z','${slotDay}T02:00:00.000Z','${slotDay}T02:00:00.000Z','confirmed',1000,'${fixtureNow.toISOString()}');
  `);
  app = new Hono<Env>();
  app.route('/', booking);
});
afterEach(() => { database.raw.close(); vi.useRealTimers(); });

async function slots() {
  const response = await app.request(`/api/liff/booking/availability?liffId=liff-a&menu_id=m&staff_id=s&from=${slotDay}&to=${slotDay}`, {}, { DB: database.db });
  expect(response.status).toBe(200);
  const body = await response.json() as { by_staff: Array<{ slots: Array<{ start: string; remaining: number; state: string }> }> };
  return body.by_staff[0].slots;
}

test('満席も空き0の枠として返し、取消後は同じ枠の空きが戻る', async () => {
  expect(await slots()).toContainEqual(expect.objectContaining({ start: '10:00', remaining: 0, state: 'full' }));
  expect(await slots()).toContainEqual(expect.objectContaining({ start: '11:00', remaining: 1 }));
  database.raw.exec("UPDATE bookings SET status='cancelled' WHERE id='b'");
  expect(await slots()).toContainEqual(expect.objectContaining({ start: '10:00', remaining: 1, state: 'available' }));
});

test('満席の表示から実際の待ち登録へ進めるが、同じ枠の予約は確定できない', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ sub: 'U-test' })));
  try {
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer test-id-token' };
    const body = JSON.stringify({ menu_id: 'm', staff_id: 's', starts_at: slotDay + 'T01:00:00.000Z' });
    const waiting = await app.request('/api/liff/booking/waitlist?liffId=liff-a', { method: 'POST', headers, body }, { DB: database.db });
    expect(waiting.status).toBe(201);
    expect(database.raw.prepare('SELECT status,hold_minutes FROM booking_waitlist').get())
      .toEqual({ status: 'waiting', hold_minutes: 30 });
    const booking = await app.request('/api/liff/booking/requests?liffId=liff-a', { method: 'POST', headers: { ...headers, 'Idempotency-Key': 'full-slot' }, body }, { DB: database.db });
    expect(booking.status).toBe(422);
    expect(await booking.json()).toMatchObject({ code: 'slot_not_available' });
    expect(database.raw.prepare('SELECT COUNT(*) AS count FROM bookings').get()).toEqual({ count: 1 });
  } finally { vi.unstubAllGlobals(); }
});

test('臨時休業と受付締切後の枠は満席の候補として返さない', async () => {
  database.raw.exec("UPDATE menus SET cutoff_hours_before=720 WHERE id='m'");
  expect(await slots()).toEqual([]);
  database.raw.exec(`UPDATE menus SET cutoff_hours_before=NULL WHERE id='m';
    INSERT INTO booking_availability_exceptions(id,line_account_id,date_from,date_to,kind,scope_kind,reason)
      VALUES('closed','a','${slotDay}','${slotDay}','closed','store','QA休業');`);
  expect(await slots()).toEqual([]);
});


test('予約の1時間前でキャンセル待ち用の満席枠は表示を終える', async () => {
  vi.setSystemTime(new Date(slotDay + 'T00:00:00Z'));
  expect((await slots()).find(slot => slot.start === '10:00')).toBeUndefined();
});
