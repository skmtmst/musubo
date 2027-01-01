import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';

vi.mock('../services/account-access.js', () => ({ canAccessAllLineAccounts: vi.fn(async () => true) }));
const { default: booking } = await import('./booking.js');
let db: SqliteD1;
const waits: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => { waits.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
const day = '2026-10-05';
const row = (id: string, from: string, to: string, over: { staff?: string; menu?: string; status?: string } = {}) => db.raw.prepare(`INSERT INTO bookings (id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
  VALUES (?,'a','f',?,?,?,?,?,?,0,'2026-10-01T00:00:00Z')`).run(id, over.menu ?? 'm', over.staff ?? 's', `${day}T${from}:00.000Z`, `${day}T${to}:00.000Z`, `${day}T${to}:00.000Z`, over.status ?? 'confirmed');
async function visit(id: string, method: 'POST' | 'DELETE', kind?: string) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { id: 'owner', name: '店長', role: 'owner', readOnly: false } as never); await next(); });
  app.route('/', booking);
  const response = await app.request(`/api/booking/admin/bookings/${id}/visit?account_id=a`, { method, ...(kind ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind }) } : {}) }, { DB: db.db } as Env['Bindings'], ctx);
  return { status: response.status, body: await response.json() as { error?: string; status?: string } };
}
const statusOf = (id: string) => (db.raw.prepare('SELECT status FROM bookings WHERE id=?').get(id) as { status: string }).status;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${day}T05:30:00Z`) });
  db = createTestD1();
  db.raw.exec(`INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret) VALUES ('a','ch','見本','token','secret');
    INSERT INTO friends (id,line_user_id,line_account_id,display_name) VALUES ('f','U-test','a','見本');
    INSERT INTO menus (id,line_account_id,name,duration_minutes,base_price) VALUES ('m','a','カット',60,0),('n','a','カラー',60,0);
    INSERT INTO staff (id,line_account_id,name,display_name) VALUES ('s','a','見本','見本'),('t','a','見本2','見本2');`);
  row('b', '05:00', '07:00');
});
afterEach(async () => { await Promise.allSettled(waits.splice(0)); vi.useRealTimers(); db.raw.close(); });

describe('印の取り消しと、空いた時間に入った予約', () => {
  it.each(['no_show', 'visited'])('%s：別の予約が入っていれば確定へ戻さず、印も残す', async (kind) => {
    expect((await visit('b', 'POST', kind)).status).toBe(200); const marked = statusOf('b'); row('x', '06:00', '08:00');
    expect(await visit('b', 'DELETE')).toEqual({ status: 409, body: { error: 'slot_not_available' } });
    expect(statusOf('b')).toBe(marked); expect(db.raw.prepare('SELECT COUNT(*) n FROM booking_visit_marks').get()).toEqual({ n: 1 });
    db.raw.exec("UPDATE bookings SET status='cancelled' WHERE id='x'"); expect(await visit('b', 'DELETE')).toMatchObject({ status: 200, body: { status: 'confirmed' } });
  });
  it('別の担当・前後に続く予約なら戻せる', async () => {
    await visit('b', 'POST', 'no_show'); row('x', '05:00', '07:00', { staff: 't' }); row('y', '07:00', '08:00'); row('z', '04:00', '05:00');
    expect((await visit('b', 'DELETE')).status).toBe(200);
  });
  it('同じメニューは同時に受けられる数まで戻せて、別のメニューは1件でも断る', async () => {
    db.raw.exec("UPDATE menus SET concurrent_capacity=2 WHERE id='m'"); await visit('b', 'POST', 'no_show'); row('x', '06:00', '07:00'); expect((await visit('b', 'DELETE')).status).toBe(200);
    await visit('b', 'POST', 'no_show'); row('y', '06:00', '07:00'); expect((await visit('b', 'DELETE')).status).toBe(409);
    db.raw.exec("DELETE FROM bookings WHERE id IN('x','y')"); row('z', '06:00', '07:00', { menu: 'n' }); expect((await visit('b', 'DELETE')).status).toBe(409);
  });
  it('キャンセル待ちの仮押さえは1件として数える', async () => {
    // 仮押さえの期限はDBの今の時刻で決まるので、先の日付で作る。
    const mark = () => db.raw.exec("UPDATE bookings SET status='no_show' WHERE id='b'; INSERT INTO booking_visit_marks(id,booking_id,line_account_id,kind,marked_at) VALUES('k','b','a','no_show','2099-10-05T05:10:00Z')");
    const hold = (id: string) => db.raw.prepare(`INSERT INTO booking_waitlist(id,line_account_id,staff_id,menu_id,starts_at,block_ends_at,friend_id,identity_key,status,invited_at,hold_expires_at)
      VALUES(?,'a','s','m','2099-10-05T05:00:00.000Z','2099-10-05T07:00:00.000Z','f',?,'invited','2099-10-05T05:00:00Z','2099-10-06T00:00:00Z')`).run(id, id);
    db.raw.exec("UPDATE menus SET concurrent_capacity=2 WHERE id='m'; UPDATE bookings SET starts_at='2099-10-05T05:00:00.000Z',ends_at='2099-10-05T07:00:00.000Z',block_ends_at='2099-10-05T07:00:00.000Z' WHERE id='b'");
    mark(); hold('w1'); expect((await visit('b', 'DELETE')).status).toBe(200);
    mark(); hold('w2'); expect(await visit('b', 'DELETE')).toEqual({ status: 409, body: { error: 'slot_not_available' } }); expect(statusOf('b')).toBe('no_show');
  });
  it('備品は、ほかの予約と取り合う時だけ断る。使わない設定に変えただけなら戻せる', async () => {
    db.raw.exec("INSERT INTO booking_resources(id,line_account_id,name,resource_type,capacity) VALUES('r','a','個室','room',1)");
    const use = (id: string) => db.raw.prepare("INSERT OR IGNORE INTO booking_resource_consumptions(booking_id,line_account_id,resource_id,quantity,snapshot_source) VALUES(?,'a','r',1,'booking')").run(id);
    use('b'); await visit('b', 'POST', 'no_show'); row('x', '06:00', '08:00', { staff: 't' }); use('x');
    expect(await visit('b', 'DELETE')).toEqual({ status: 409, body: { error: 'slot_not_available' } });
    db.raw.exec("UPDATE bookings SET status='cancelled' WHERE id='x'; UPDATE booking_resources SET is_active=0");
    expect((await visit('b', 'DELETE')).status).toBe(200);
  });
  it('終わった時間の予約は、まちがえた印を後から直せる', async () => {
    await visit('b', 'POST', 'no_show'); row('x', '06:00', '07:00'); vi.setSystemTime(new Date(`${day}T07:00:00Z`)); expect((await visit('b', 'DELETE')).status).toBe(200);
  });
  it('遅れるの印は、予約の状態を変えていないので、いつでも消せる', async () => {
    db.raw.prepare("INSERT INTO booking_visit_marks(id,booking_id,line_account_id,kind,late_minutes,marked_at) VALUES('l','b','a','late',10,'2026-10-05T05:10:00Z')").run(); row('x', '06:00', '07:00'); expect((await visit('b', 'DELETE')).status).toBe(200);
  });
});
