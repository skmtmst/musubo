import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { waitlistFixture, futureSlot } from '../test-utils/waitlist-fixture.js';
import type { SqliteD1 } from '../test-utils/d1-sqlite.js';
import { promoteSeatWaitlist } from '../services/restaurant-seat-waitlist.js';
import { processBookingWaitlists } from '../services/waitlist-tick.js';

// お客さまが自分の「空いたら知らせる」を外す画面（#my-waitlist）と、繰り上げ（834 の列車）の組み合わせ。
vi.mock('../features/booking/booking-automatic-line.js', () => ({ sendAutomaticBookingLine: vi.fn(async () => true) }));
vi.mock('../services/account-access.js', () => ({ canAccessAllLineAccounts: vi.fn(async () => true) }));
vi.mock('../features/booking/booking-notifier.js', async () => ({
  ...(await vi.importActual<typeof import('../features/booking/booking-notifier.js')>('../features/booking/booking-notifier.js')),
  sendBookingNotification: vi.fn(async () => {}),
}));
import booking from './booking.js';

let test: SqliteD1;
let slot: string;
let app: Hono<Env>;
let env: Env['Bindings'];
let user: string;
beforeEach(() => {
  test = waitlistFixture();
  slot = futureSlot();
  user = 'test-user-0';
  app = new Hono<Env>();
  app.route('/', booking);
  env = { DB: test.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true', LIFF_URL: 'https://liff.example.test' } as Env['Bindings'];
  vi.stubGlobal('fetch', async (url: unknown) => {
    if (String(url).includes('oauth2/v2.1/verify')) return new Response(JSON.stringify({ sub: user }), { status: 200 });
    throw new Error('試験では外部送信しない');
  });
  // 卓は1つ（t：1〜2名）だけにして、空きが1卓の取り合いになる形にする。
  test.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='large'");
  const insert = test.raw.prepare(`INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,line_uid,identity_key,status,created_at)
    VALUES(?,'store',?,2,?,?,?,'waiting',?)`);
  insert.run('a', slot, '先の客', 'test-user-0', 'line:test-user-0', '2026-01-01T00:00:00Z');
  insert.run('b', slot, '次の客', 'test-user-1', 'line:test-user-1', '2026-01-01T00:01:00Z');
});
afterEach(() => { vi.unstubAllGlobals(); test.raw.close(); });

function request(path: string, method = 'GET', key?: string) {
  return app.request(path + (path.includes('?') ? '&' : '?') + 'liffId=test-liff', {
    method, headers: { Authorization: `Bearer test-id-token-${user}`, 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    ...(method === 'POST' ? { body: '{}' } : {}),
  }, env, { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as ExecutionContext);
}
const row = (id: string) => test.raw.prepare('SELECT status,table_id FROM rt_seat_waitlist WHERE id=?').get(id) as { status: string; table_id: string | null };
async function inviteFirst() {
  expect(await promoteSeatWaitlist(test.db, { storeId: 'store', startsAt: slot, tableId: 't' }, undefined, '', env)).toMatchObject({ promoted: true });
  expect(row('a')).toEqual({ status: 'invited', table_id: 't' });
  expect(row('b')?.status ?? 'none').not.toBe('invited');
}

// 「外す」の後は、予約の書き込みのたびに走る後処理（毎分の見回りと同じ processBookingWaitlists）が、その場で次の人を繰り上げる。
describe('お客さまが外す × 繰り上げ', () => {
  it('繰り上げの案内が来た直後に外すと、仮押さえが放れて、その卓は次の人へすぐ回る', async () => {
    await inviteFirst();
    expect((await request('/api/liff/booking/seat-waitlist/a', 'DELETE')).status).toBe(200);
    expect(row('a').status).toBe('cancelled');
    expect(row('b')).toEqual({ status: 'invited', table_id: 't' });
  });

  it('外したら仮押さえは必ず放れる（次の人がいなくても、その卓に予約が入れられる）', async () => {
    test.raw.exec("DELETE FROM rt_seat_waitlist WHERE id='b'");
    await inviteFirst();
    const insert = () => test.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES('walk','store','manual','店頭',2,?,?,'t','confirmed')")
      .run(slot, new Date(Date.parse(slot) + 120 * 60_000).toISOString());
    expect(insert).toThrow('restaurant_table_conflict');
    expect((await request('/api/liff/booking/seat-waitlist/a', 'DELETE')).status).toBe(200);
    expect(insert).not.toThrow();
  });

  it('外した登録は、そのあと卓が空いても見回りでも、もう一度繰り上がらない', async () => {
    await inviteFirst();
    expect((await request('/api/liff/booking/seat-waitlist/a', 'DELETE')).status).toBe(200);
    // 次の人も外して卓が空く。見回りと繰り上げを何度回しても、外した a は戻らない。
    user = 'test-user-1';
    expect((await request('/api/liff/booking/seat-waitlist/b', 'DELETE')).status).toBe(200);
    await processBookingWaitlists(env, 'a', 'store');
    expect(await promoteSeatWaitlist(test.db, { storeId: 'store', startsAt: slot, tableId: 't' }, undefined, '', env)).toMatchObject({ promoted: false, reason: 'empty' });
    expect(row('a').status).toBe('cancelled');
    expect(row('b').status).toBe('cancelled');
  });

  it('仮押さえの期限が切れた直後に予約しようとしても入らず、卓は次の人へ回る', async () => {
    await inviteFirst();
    test.raw.exec("UPDATE rt_seat_waitlist SET hold_expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 seconds') WHERE id='a'");
    const accepted = await request('/api/liff/booking/seat-waitlist/a/accept', 'POST', 'expired-accept');
    expect(accepted.status).toBe(409);
    expect(await accepted.json()).toMatchObject({ error: 'offer_expired' });
    expect(test.raw.prepare('SELECT count(*) n FROM rt_reservations').get()).toEqual({ n: 0 });
    await processBookingWaitlists(env, 'a', 'store');
    expect(row('a').status).toBe('finished');
    expect(row('b')).toEqual({ status: 'invited', table_id: 't' });
  });

  it('外したあとに古い案内から予約しようとしても入らない', async () => {
    await inviteFirst();
    expect((await request('/api/liff/booking/seat-waitlist/a', 'DELETE')).status).toBe(200);
    const accepted = await request('/api/liff/booking/seat-waitlist/a/accept', 'POST', 'after-cancel');
    expect(accepted.status).toBe(409);
    expect(test.raw.prepare("SELECT count(*) n FROM rt_reservations WHERE waitlist_entry_id='a'").get()).toEqual({ n: 0 });
  });
});
