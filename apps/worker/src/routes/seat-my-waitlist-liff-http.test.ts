import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { waitlistFixture, futureSlot } from '../test-utils/waitlist-fixture.js';
import type { SqliteD1 } from '../test-utils/d1-sqlite.js';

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
  app.use('*', async (c, next) => {
    c.set('staff', { id: 'test-owner', name: '試験管理者', role: 'owner', readOnly: false, permissionKeys: [], viewPermissionKeys: [] });
    await next();
  });
  app.route('/', booking);
  env = { DB: test.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true', LIFF_URL: 'https://liff.example.test' } as Env['Bindings'];
  vi.stubGlobal('fetch', async (url: unknown) => {
    if (String(url).includes('oauth2/v2.1/verify')) return new Response(JSON.stringify({ sub: user }), { status: 200 });
    throw new Error('試験では外部送信しない');
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  test.raw.close();
});

function request(path: string, method = 'GET') {
  return app.request(
    path + (path.includes('?') ? '&' : '?') + 'liffId=test-liff',
    {
      method,
      headers: { Authorization: 'Bearer test-id-token', 'Content-Type': 'application/json' },
    },
    env,
    { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as ExecutionContext,
  );
}

describe('席の空いたら知らせる本人一覧絞り込み（active・store_id）', () => {
  it('active=1&store_id で本人の該当店舗の有効な待ちだけを返し、他人・別店舗・期限切れを混ぜない', async () => {
    test.raw
      .prepare(`INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,status) VALUES('store-2','org','二号店','S2',NULL,'active')`)
      .run();
    const future2 = new Date(Date.parse(slot) + 86_400_000).toISOString();
    const future3 = new Date(Date.parse(slot) + 2 * 86_400_000).toISOString();
    const futureExpire = new Date(Date.now() + 20 * 60_000).toISOString();
    const pastExpire = new Date(Date.now() - 60_000).toISOString();
    const pastStart = new Date(Date.now() - 60_000).toISOString();

    const insert = test.raw.prepare(
      `INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,line_uid,identity_key,status,hold_minutes,hold_expires_at)
       VALUES(?,?,?,?,?,?,?, ?,?,?)`,
    );
    insert.run('own-waiting', 'store', slot, 2, '本人', 'test-user-0', 'line:test-user-0', 'waiting', 30, null);
    insert.run('own-invited', 'store', future2, 4, '本人', 'test-user-0', 'line:test-user-0', 'invited', 30, futureExpire);
    insert.run('own-other-store', 'store-2', slot, 2, '本人', 'test-user-0', 'line:test-user-0', 'waiting', 30, null);
    insert.run('own-cancelled', 'store', future3, 2, '本人', 'test-user-0', 'line:test-user-0', 'cancelled', 30, null);
    insert.run('other-user-waiting', 'store', slot, 2, '他人', 'test-user-1', 'line:test-user-1', 'waiting', 30, null);
    insert.run('other-user-invited', 'store', future2, 2, '他人', 'test-user-1', 'line:test-user-1', 'invited', 30, futureExpire);

    const res = await request('/api/liff/booking/seat-waitlist?active=1&store_id=store');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; waitlist: Array<{ id: string; status: string; store_id: string }> };
    expect(body.success).toBe(true);
    expect(body.waitlist.map((w) => w.id).sort()).toEqual(['own-invited', 'own-waiting']);

    // 案内期限切れ・開始時刻超過になった行は整理後に active=1 から除かれる
    test.raw.prepare(`UPDATE rt_seat_waitlist SET hold_expires_at=? WHERE id='own-invited'`).run(pastExpire);
    test.raw.prepare(`UPDATE rt_seat_waitlist SET starts_at=? WHERE id='own-waiting'`).run(pastStart);
    const afterExpire = await request('/api/liff/booking/seat-waitlist?active=1&store_id=store');
    expect(afterExpire.status).toBe(200);
    expect(await afterExpire.json()).toEqual({ success: true, waitlist: [] });

    const otherById = await request('/api/liff/booking/seat-waitlist?id=other-user-waiting');
    expect(await otherById.json()).toEqual({ success: true, waitlist: [] });
    expect((await request('/api/liff/booking/seat-waitlist/other-user-waiting', 'DELETE')).status).toBe(404);
  });

  it('取り消し済みの未来行が100件以上あっても active=1 で有効な待ちを取りこぼさない', async () => {
    const baseMs = Date.parse(slot);
    const insert = test.raw.prepare(
      `INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,line_uid,identity_key,status)
       VALUES(?,'store',?,2,'本人','test-user-0','line:test-user-0',?)`,
    );
    insert.run('active-earliest', new Date(baseMs).toISOString(), 'waiting');
    for (let i = 1; i <= 105; i++) {
      insert.run(`cancelled-${i}`, new Date(baseMs + i * 3_600_000).toISOString(), 'cancelled');
    }

    const res = await request('/api/liff/booking/seat-waitlist?active=1&store_id=store');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { waitlist: Array<{ id: string }> };
    expect(body.waitlist.map((w) => w.id)).toEqual(['active-earliest']);
  });

  it('不正なクエリ値は400、別アカウントの店舗IDは404を返す', async () => {
    expect((await request('/api/liff/booking/seat-waitlist?active=0')).status).toBe(400);
    expect((await request('/api/liff/booking/seat-waitlist?active=yes')).status).toBe(400);
    expect((await request('/api/liff/booking/seat-waitlist?store_id=')).status).toBe(400);
    expect((await request('/api/liff/booking/seat-waitlist?active=1&store_id=unknown-store')).status).toBe(404);
  });

  it('同じお客さまが2つの店で待っているとき、指定した店舗の有効な待ちだけを返す', async () => {
    const future2 = new Date(Date.parse(slot) + 86_400_000).toISOString();
    const insert = test.raw.prepare(
      `INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,line_uid,identity_key,status)
       VALUES(?,?,?,?,?,'test-user-0','line:test-user-0','waiting')`,
    );

    // 1. 別LINEアカウントに紐づく系列店と本店の両方で同じお客さまが待っているケース
    test.raw
      .prepare(
        `INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,liff_id)
         VALUES('a2','二号店アカウント','ch-2','sec-2','tok-2','test-liff-2')`,
      )
      .run();
    test.raw
      .prepare(
        `INSERT INTO friends(id,line_account_id,line_user_id,display_name,is_following)
         VALUES('f0-a2','a2','musubo-scope:f0-a2:test-user-0','試験のお客さま',1)`,
      )
      .run();
    test.raw
      .prepare(`INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,status) VALUES('store-a2','org','二号店','S2','a2','active')`)
      .run();

    insert.run('wait-store-1', 'store', slot, 2, '本人');
    insert.run('wait-store-a2', 'store-a2', future2, 3, '本人');

    const resStore1 = await request('/api/liff/booking/seat-waitlist?active=1&store_id=store');
    expect(resStore1.status).toBe(200);
    expect(((await resStore1.json()) as { waitlist: Array<{ id: string }> }).waitlist.map((w) => w.id)).toEqual(['wait-store-1']);

    const resCross = await request('/api/liff/booking/seat-waitlist?active=1&store_id=store-a2');
    expect(resCross.status).toBe(404);

    const resStoreA2 = await app.request(
      '/api/liff/booking/seat-waitlist?active=1&store_id=store-a2&liffId=test-liff-2',
      { method: 'GET', headers: { Authorization: 'Bearer test-id-token', 'Content-Type': 'application/json' } },
      env,
      { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as ExecutionContext,
    );
    expect(resStoreA2.status).toBe(200);
    expect(((await resStoreA2.json()) as { waitlist: Array<{ id: string }> }).waitlist.map((w) => w.id)).toEqual(['wait-store-a2']);

    // 2. 同一アカウント配下に複数店舗がある場合でも store_id 条件そのもので対象店舗だけに絞られるケース
    test.raw.exec('DROP INDEX IF EXISTS idx_rt_stores_line_account');
    test.raw
      .prepare(`INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,status) VALUES('store-sibling','org','姉妹店','S3','a','active')`)
      .run();
    insert.run('wait-store-sibling', 'store-sibling', future2, 4, '本人');

    const onlyMain = await request('/api/liff/booking/seat-waitlist?active=1&store_id=store');
    expect(onlyMain.status).toBe(200);
    expect(((await onlyMain.json()) as { waitlist: Array<{ id: string }> }).waitlist.map((w) => w.id)).toEqual(['wait-store-1']);

    const onlySibling = await request('/api/liff/booking/seat-waitlist?active=1&store_id=store-sibling');
    expect(onlySibling.status).toBe(200);
    expect(((await onlySibling.json()) as { waitlist: Array<{ id: string }> }).waitlist.map((w) => w.id)).toEqual(['wait-store-sibling']);
  });
});
