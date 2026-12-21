import { normalizeApiFailure } from '../middleware/api-contract.js';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
const auth = vi.hoisted(() => ({ verifyCallerLineUserId: vi.fn<() => Promise<string | null>>() }));
vi.mock('../services/liff-auth.js', () => auth);
import events from './events.js';
let fixture: ReturnType<typeof createTestD1>;
let app: Hono<Env>;
const token = 'test-offer-token-12345678901234567890123456789';
beforeEach(async () => {
  fixture = createTestD1();
  fixture.raw.exec(`
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, liff_id)
    VALUES ('a', 'ch-a', '試験店', 'test', 'test', 'L1'), ('b', 'ch-b', '試験別店', 'test', 'test', 'L2');
    INSERT INTO friends (id, line_user_id, line_account_id) VALUES ('f', 'Utest', 'a'), ('g', 'Uother', 'a'), ('fb', 'Utest-b', 'b');
    INSERT INTO events (id, line_account_id, name) VALUES ('e', 'a', '試験イベント');
    INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity)
    VALUES ('s', 'e', '2099-06-01T00:00:00.000Z', '2099-06-01T01:00:00.000Z', 5);
    INSERT INTO event_waitlist (id, line_account_id, event_id, slot_id, friend_id, identity_key, status, party_size, offer_expires_at, created_at, updated_at)
    VALUES ('w', 'a', 'e', 's', 'f', 'f', 'offered', 2, '2099-05-31T23:00:00.000Z', '2026-10-01', '2026-10-01');
  `);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  fixture.raw.prepare(`UPDATE event_waitlist SET offer_token_hash = ?`).run(hash);
  auth.verifyCallerLineUserId.mockResolvedValue('Utest');
  app = new Hono<Env>();
  app.route('/', events);
});
afterEach(() => fixture.raw.close());
function request(path: string, method = 'GET') {
  return app.request(`/api/liff/events/${path}${path.includes('?') ? '&' : '?'}liffId=L1`,
    { method, headers: { Authorization: 'Bearer test' } }, { DB: fixture.db } as Env['Bindings']);
}
test.each([true,false])('店の待ち設定=%sでも既存案内を本人へ返し、個人情報を含めない', async enabled => {
  fixture.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look','a','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',showFullSlots:enabled,waitlistEnabled:enabled}}));
  const res = await request(`waitlist/${token}`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ success: true, data: {
    waitlistId: 'w', eventId: 'e', slotId: 's', partySize: 2, status: 'offered',
    eventName: '試験イベント', startsAt: '2099-06-01T00:00:00.000Z', endsAt: '2099-06-01T01:00:00.000Z',
    venueName: null, expiresAt: '2099-05-31T23:00:00.000Z', remainingSeconds: expect.any(Number), canAccept: true,
  } });
});
test('未認証は401、別人と存在しない案内は404', async () => {
  auth.verifyCallerLineUserId.mockResolvedValue(null);
  expect((await request(`waitlist/${token}`)).status).toBe(401);
  auth.verifyCallerLineUserId.mockResolvedValue('Uother');
  expect((await request(`waitlist/${token}`)).status).toBe(404);
  expect((await request('waitlist/missing')).status).toBe(404);
});
test('待ち一覧と個別取得は本人の行だけを返し、案内中の順番はnull', async () => {
  const res = await request('me/waitlist');
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ items: [{ id: 'w', queue_position: null, source: 'waitlist' }] });
  expect((await request('me/waitlist/w')).status).toBe(200);
  auth.verifyCallerLineUserId.mockResolvedValue('Uother');
  expect(await (await request('me/waitlist')).json()).toEqual({ success: true, items: [] });
  expect((await request('me/waitlist/w')).status).toBe(404);
  expect((await request('me/waitlist/w/cancel', 'POST')).status).toBe(404);
});
test('取り下げは再送しても成功し、一度だけ次候補のjobを残す', async () => {
  fixture.raw.prepare("INSERT OR REPLACE INTO account_settings(id,line_account_id,key,value) VALUES('look','a','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',showFullSlots:false,waitlistEnabled:false}}));
  expect(await (await request('me/waitlist/w/cancel', 'POST')).json()).toEqual({ success: true, ok: true });
  expect(await (await request('me/waitlist/w/cancel', 'POST')).json()).toEqual({ success: true, ok: true });
  expect(fixture.raw.prepare(`SELECT status FROM event_waitlist WHERE id = 'w'`).get()).toEqual({ status: 'cancelled' });
  expect(fixture.raw.prepare(`SELECT COUNT(*) AS count FROM event_waitlist_promotion_jobs`).get()).toEqual({ count: 1 });
});
test('別店・未認証・受諾中の取り下げを拒否する', async () => {
  const foreign = await app.request('/api/liff/events/me/waitlist/w/cancel?liffId=L2',
    { method: 'POST' }, { DB: fixture.db } as Env['Bindings']);
  expect(foreign.status).toBe(404);
  auth.verifyCallerLineUserId.mockResolvedValue(null);
  expect((await request('me/waitlist')).status).toBe(401);
  expect((await request('me/waitlist/w/cancel', 'POST')).status).toBe(401);
  auth.verifyCallerLineUserId.mockResolvedValue('Utest');
  fixture.raw.exec(`UPDATE event_waitlist SET status = 'accepted' WHERE id = 'w'`);
  expect((await request('me/waitlist/w/cancel', 'POST')).status).toBe(409);
});
test('自分のイベントに予約の旧形式と順番つきの待ちを日時順で返す', async () => {
  fixture.raw.exec(`
    UPDATE event_waitlist SET status = 'waiting' WHERE id = 'w';
    INSERT INTO event_waitlist (id, line_account_id, event_id, slot_id, friend_id, identity_key, status, sort_order, created_at, updated_at)
      VALUES ('ahead', 'a', 'e', 's', 'g', 'g', 'waiting', -1, '2026-10-02', '2026-10-02');
    INSERT INTO event_slots (id, event_id, starts_at, ends_at) VALUES ('earlier', 'e', '2099-05-01T00:00:00.000Z', '2099-05-01T01:00:00.000Z');
    INSERT INTO event_bookings (id, line_account_id, event_id, slot_id, friend_id, identity_key, status, requested_at)
      VALUES ('booking', 'a', 'e', 'earlier', 'f', 'f', 'confirmed', '2026-10-01');
  `);
  const res = await request('me?tab=upcoming');
  expect(res.status).toBe(200);
  const { items } = await res.json() as { items: Record<string, unknown>[] };
  expect(items.map(row => row.id)).toEqual(['booking', 'w']);
  expect(items[0]).not.toHaveProperty('source');
  expect(items[0]).toMatchObject({ status: 'confirmed', customer_note: null, event_name: '試験イベント' });
  expect(items[1]).toMatchObject({ source: 'waitlist', queue_position: 2, party_size: 2 });
});
test('終了・取消の待ちは過去に出し、予約化済みは二重表示しない', async () => {
  fixture.raw.exec(`UPDATE event_waitlist SET status = 'cancelled' WHERE id = 'w'`);
  expect(await (await request('me?tab=upcoming')).json()).toEqual({ success: true, items: [] });
  expect(await (await request('me?tab=past')).json()).toMatchObject({ items: [{ id: 'w', status: 'cancelled', queue_position: null }] });
  fixture.raw.exec(`UPDATE event_waitlist SET status = 'expired' WHERE id = 'w'`);
  expect(await (await request('me?tab=past')).json()).toMatchObject({ items: [{ id: 'w', status: 'expired' }] });
  fixture.raw.exec(`UPDATE event_waitlist SET status = 'waiting' WHERE id = 'w';
    UPDATE event_slots SET starts_at = '2020-06-01T00:00:00.000Z' WHERE id = 's'`);
  expect(await (await request('me?tab=past')).json()).toMatchObject({ items: [{ id: 'w' }] });
  fixture.raw.exec(`UPDATE event_waitlist SET status = 'converted' WHERE id = 'w'`);
  expect(await (await request('me?tab=past')).json()).toEqual({ success: true, items: [] });
});
test('イベント編集後も待ち一覧の日時と名称は申込時のsnapshotに従う', async () => {
  fixture.raw.prepare(`UPDATE event_waitlist SET status = 'waiting', event_snapshot_json = ?`).run(JSON.stringify({
    eventName: '申込時の体験会', slotStartsAt: '2099-07-01T00:00:00.000Z', slotEndsAt: '2099-07-01T01:00:00.000Z',
    eventImageUrl: null, venueName: '申込時の会場', venueAddress: null,
  }));
  expect(await (await request('me?tab=upcoming')).json()).toMatchObject({ items: [{
    id: 'w', event_name: '申込時の体験会', slot_starts_at: '2099-07-01T00:00:00.000Z', queue_position: 1,
  }] });
});

test('券なしの承諾は用意後の再試行を案内し、席と回答期限を保持する',async()=>{
 fixture.raw.exec(`UPDATE event_waitlist SET party_size=1;
 INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,event_target_scope_json,allow_without_pass,status,created_by,created_at,idempotency_key,request_json)
 VALUES('p','a','ticket','券',0,1,30,'[]',0,'on_sale','operator','2026-01-01','pass','{}');`);
 const response=await request(`waitlist/${token}/accept`,'POST');
 expect(response.status).toBe(400);
 const body=await response.json();
 expect(body).toMatchObject({success:false,code:'pass_required',message:'回数券・月謝を用意してからもう一度承諾してください',retryable:true});
 expect(normalizeApiFailure(body,400,'test-request')).toMatchObject({retryable:true,error:{code:'pass_required',message:'回数券・月謝を用意してからもう一度承諾してください'}});
 expect(fixture.raw.prepare('SELECT status,offer_expires_at FROM event_waitlist').get()).toEqual({status:'offered',offer_expires_at:'2099-05-31T23:00:00.000Z'});
});

test('有効券があっても同じ開催回に予約済みなら券不足ではなく案内利用不可を返す',async()=>{
 fixture.raw.exec(`UPDATE event_waitlist SET party_size=1;
 INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,event_target_scope_json,allow_without_pass,status,created_by,created_at,idempotency_key,request_json)
 VALUES('p','a','ticket','券',0,5,30,'[]',0,'on_sale','operator','2026-01-01','pass','{}');
 INSERT INTO booking_entitlements(id,line_account_id,friend_id,plan_id,kind,name,remaining,valid_from,expires_at,status,created_at,updated_at)
 VALUES('ticket','a','f','p','ticket','券',5,'2026-01-01','2100-01-01','active','2026-01-01','2026-01-01');
 INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,identity_key,status,party_size,requested_at)
 VALUES('already','a','e','s','f','f','confirmed',1,'2026-12-01');`);
 const response=await request(`waitlist/${token}/accept`,'POST');
 expect(response.status).toBe(409);
 expect(await response.json()).toMatchObject({success:false,code:'waitlist_offer_unavailable'});
 expect(fixture.raw.prepare('SELECT remaining FROM booking_entitlements').get()).toEqual({remaining:5});
 expect(fixture.raw.prepare('SELECT * FROM event_booking_entitlement_uses').all()).toHaveLength(0);
});
