import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { waitlistFixture, futureSlot } from '../test-utils/waitlist-fixture.js';
import type { SqliteD1 } from '../test-utils/d1-sqlite.js';
import { promoteBookingWaitlist } from '../features/booking/booking-waitlist.js';
import { promoteSeatWaitlist } from '../services/restaurant-seat-waitlist.js';
import { saveInventoryAllocation } from '../services/restaurant-inventory-allocation.js';
vi.mock('../features/booking/booking-automatic-line.js', () => ({ sendAutomaticBookingLine: vi.fn(async () => true) }));
vi.mock('../services/account-access.js', () => ({ canAccessAllLineAccounts: vi.fn(async () => true) }));
vi.mock('../features/booking/booking-notifier.js', async () => ({ ...await vi.importActual<typeof import('../features/booking/booking-notifier.js')>('../features/booking/booking-notifier.js'), sendBookingNotification: vi.fn(async () => { }) }));
import booking from './booking.js';
let test: SqliteD1, slot: string, app: Hono<Env>, env: Env['Bindings'], user: string;
beforeEach(() => { test = waitlistFixture(); slot = futureSlot(); user = 'test-user-0'; app = new Hono<Env>(); app.use('*', async (c, next) => { c.set('staff', { id: 'test-owner', name: '試験管理者', role: 'owner', readOnly: false, permissionKeys: [], viewPermissionKeys: [] }); await next(); }); app.route('/', booking); env = { DB: test.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true', LIFF_URL: 'https://liff.example.test' } as Env['Bindings']; vi.stubGlobal('fetch', async (url: unknown) => { if (String(url).includes('oauth2/v2.1/verify')) return new Response(JSON.stringify({ sub: user }), { status: 200 }); throw new Error('試験では外部送信しない'); }); });
afterEach(() => { vi.unstubAllGlobals(); test.raw.close(); });
function request(path: string, method = 'GET', body?: unknown, key = 'test-idempotency', token = 'test-id-token') { return app.request(path + (path.includes('?') ? '&' : '?') + 'liffId=test-liff', { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body ? { body: JSON.stringify(body) } : {}) }, env, { waitUntil: () => { }, passThroughOnException: () => { }, props: {} } as ExecutionContext); }
function waitPerson() { test.raw.prepare(`INSERT INTO booking_waitlist(id,line_account_id,staff_id,menu_id,starts_at,friend_id,identity_key) VALUES('human','a','s','m',?,'f0','friend:f0')`).run(slot); }
function waitSeat() { test.raw.prepare(`INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,line_uid,identity_key) VALUES('seat','store',?,2,'試験の組','test-user-0','line:test-user-0')`).run(slot); }
describe('F-6 本人確認付きの案内確定', () => {
  it.each(['期限切れの仮押さえ','退店済みの予約'])('%sと重なる席の案内を確定しても、使っていない人数を在庫へ戻さない', async kind => {
    const endsAt=new Date(Date.parse(slot)+7200000).toISOString();
    test.raw.prepare(`INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,line_capacity,slot_minutes)
      VALUES('accepted-slot','store',?,8,8,30)`).run(slot);
    test.raw.prepare(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,hold_expires_at,departed_at)
      VALUES('inactive-seat','store','manual','使っていない予約',3,?,?,?,datetime('now','-10 minutes'),?)`)
      .run(slot,endsAt,kind==='期限切れの仮押さえ'?'pending':'confirmed',kind==='退店済みの予約'?new Date().toISOString():null);
    waitSeat();
    await promoteSeatWaitlist(test.db,{storeId:'store',startsAt:slot,tableId:'t'});
    const accept=()=>request('/api/liff/booking/seat-waitlist/seat/accept','POST',{});
    const response=await accept();
    expect(response.status,await response.clone().text()).toBe(201);
    expect(test.raw.prepare("SELECT reserved_count,guest_count FROM rt_inventory_occupancy WHERE id='accepted-slot'").get())
      .toEqual({reserved_count:2,guest_count:2});
    expect((await accept()).status).toBe(200);
    expect(test.raw.prepare("SELECT reserved_count FROM rt_inventory_slots WHERE id='accepted-slot'").get()).toEqual({reserved_count:2});
  });
  it('人の案内は通常の予約口で確定し、再送で増えない', async () => { waitPerson(); await promoteBookingWaitlist(test.db, { lineAccountId: 'a', staffId: 's', startsAt: slot }); const input = { menu_id: 'm', staff_id: 's', starts_at: slot, waitlist_id: 'human' }; const result = await request('/api/liff/booking/requests', 'POST', input); expect(result.status, await result.clone().text()).toBe(201); expect(test.raw.prepare("SELECT status FROM booking_waitlist WHERE id='human'").get()).toMatchObject({ status: 'converted' }); const again = await request('/api/liff/booking/requests', 'POST', input); expect(again.status).toBe(201); expect(test.raw.prepare('SELECT COUNT(*) n FROM bookings').get()).toMatchObject({ n: 1 }); });
  it('開始まで2時間を切った案内は10分押さえ、通常の受付締切を越えて確定できる',async()=>{
    // 夜に回すと90分後が営業時間の外になり案内が出ない（落ちる）。時計だけを明日の日本時間12時に止める。
    vi.useFakeTimers({toFake:['Date'],now:new Date(Math.ceil(Date.now()/86400000)*86400000+3*3600000)});
    try{
    slot=new Date(Math.ceil((Date.now()+90*60000)/900000)*900000).toISOString();waitPerson();
    await promoteBookingWaitlist(test.db,{lineAccountId:'a',staffId:'s',startsAt:slot});
    expect(test.raw.prepare("SELECT hold_minutes FROM booking_waitlist WHERE id='human'").get()).toMatchObject({hold_minutes:10});
    const result=await request('/api/liff/booking/requests','POST',{menu_id:'m',staff_id:'s',starts_at:slot,waitlist_id:'human'});
    expect(result.status,await result.clone().text()).toBe(201);
    }finally{vi.useRealTimers();}
  });
  it('別の人は人の案内を使えない', async () => { waitPerson(); await promoteBookingWaitlist(test.db, { lineAccountId: 'a', staffId: 's', startsAt: slot }); user = 'test-user-1'; const result = await request('/api/liff/booking/requests', 'POST', { menu_id: 'm', staff_id: 's', starts_at: slot, waitlist_id: 'human' }); expect(result.status).toBe(409); expect(test.raw.prepare('SELECT COUNT(*) n FROM bookings').get()).toMatchObject({ n: 0 }); });
  it('期限切れの人の案内を拒否する', async () => { waitPerson(); await promoteBookingWaitlist(test.db, { lineAccountId: 'a', staffId: 's', startsAt: slot }); test.raw.prepare("UPDATE booking_waitlist SET hold_expires_at=? WHERE id='human'").run(new Date(Date.now() - 1000).toISOString()); expect((await request('/api/liff/booking/requests', 'POST', { menu_id: 'm', staff_id: 's', starts_at: slot, waitlist_id: 'human' })).status).toBe(409); });
  it('空き枠・開始1時間前は人の待ちに登録できない', async () => { const result = await request('/api/liff/booking/waitlist', 'POST', { menu_id: 'm', staff_id: 's', starts_at: slot }); expect(result.status).toBe(409); const near = await request('/api/liff/booking/waitlist', 'POST', { menu_id: 'm', staff_id: 's', starts_at: new Date(Date.now() + 59 * 60000).toISOString() }); expect(near.status).toBe(409); });
  it.each([false,true])('移行順のトリガーでも自身の案内を予約に替える（結合卓=%s）',async joined=>{
    // 実運用では626の卓紐付けが596の待ちの予約化より後に作られ、先に動く。
    const trigger=test.raw.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='rt_reservations_linked_insert'").get() as {sql:string};
    test.raw.exec('DROP TRIGGER rt_reservations_linked_insert');test.raw.exec(trigger.sql);
    if(joined)test.raw.exec("UPDATE rt_tables SET max_capacity=2,join_group='joined' WHERE id IN ('t','large')");
    waitSeat();if(joined)test.raw.exec("UPDATE rt_seat_waitlist SET guest_count=4 WHERE id='seat'");
    expect(await promoteSeatWaitlist(test.db,{storeId:'store',startsAt:slot,tableId:'t'})).toMatchObject({promoted:true});
    const links=test.raw.prepare("SELECT table_id FROM rt_seat_waitlist_table_links WHERE waitlist_id='seat' ORDER BY table_id").all();
    expect(links).toHaveLength(joined?2:1);
    const result=await request('/api/liff/booking/seat-waitlist/seat/accept','POST',{});
    expect(result.status,await result.clone().text()).toBe(201);
    const body=await result.json() as {reservation_id:string};
    expect(test.raw.prepare('SELECT table_id FROM rt_reservation_table_links WHERE reservation_id=? ORDER BY table_id').all(body.reservation_id)).toEqual(links);
    expect(test.raw.prepare("SELECT status FROM rt_seat_waitlist WHERE id='seat'").get()).toEqual({status:'converted'});
  });
  it('予約の書き込みが断られたら自分の案内の卓も元に戻す',async()=>{
    waitSeat();await promoteSeatWaitlist(test.db,{storeId:'store',startsAt:slot,tableId:'t'});
    const before=test.raw.prepare("SELECT table_id FROM rt_seat_waitlist_table_links WHERE waitlist_id='seat'").all();
    test.raw.exec("CREATE TRIGGER reject_accept BEFORE INSERT ON rt_reservations BEGIN SELECT RAISE(ABORT,'restaurant_table_conflict'); END");
    expect((await request('/api/liff/booking/seat-waitlist/seat/accept','POST',{})).status).toBe(409);
    expect(test.raw.prepare("SELECT table_id FROM rt_seat_waitlist_table_links WHERE waitlist_id='seat'").all()).toEqual(before);
    expect(test.raw.prepare("SELECT status FROM rt_seat_waitlist WHERE id='seat'").get()).toEqual({status:'invited'});
    expect(test.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:0});
  });
  it.each([false,true])('別の人の通常予約と同時でも同じ卓へ二重予約しない（通常予約を先に呼ぶ=%s）',async regularFirst=>{
    waitSeat();await promoteSeatWaitlist(test.db,{storeId:'store',startsAt:slot,tableId:'t'});
    const offer=test.raw.prepare("SELECT starts_at,ends_at,table_id FROM rt_seat_waitlist WHERE id='seat'").get() as {starts_at:string;ends_at:string;table_id:string};
    // 普通の予約の書込口と同じ実SQLを競わせる。案内中の卓は他人へ渡せない。
    const regular=()=>test.db.prepare(`INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,table_id,status)
      VALUES('regular-other','store','line','別の組','test-user-1',2,?,?,?,'confirmed')`).bind(offer.starts_at,offer.ends_at,offer.table_id).run().then(()=>'',error=>String(error));
    const accept=()=>request('/api/liff/booking/seat-waitlist/seat/accept','POST',{});
    const operations=regularFirst?[regular(),accept()]:[accept(),regular()];
    const results=await Promise.all(operations);
    expect(String(results[regularFirst?0:1])).toContain('restaurant_table_conflict');
    expect((results[regularFirst?1:0] as Response).status).toBe(201);
    expect(await regular()).toContain('restaurant_table_conflict');
    expect(test.raw.prepare('SELECT line_uid FROM rt_reservations').all()).toEqual([{line_uid:'test-user-0'}]);
  });
  it('本人と他人が同時に案内を受け取っても本人の予約だけ作る',async()=>{
    waitSeat();await promoteSeatWaitlist(test.db,{storeId:'store',startsAt:slot,tableId:'t'});
    vi.stubGlobal('fetch',async (_url:unknown,init?:RequestInit)=>new Response(JSON.stringify({sub:String(init?.body).includes('other-token')?'test-user-1':'test-user-0'})));
    const results=await Promise.all([request('/api/liff/booking/seat-waitlist/seat/accept','POST',{},'self'),request('/api/liff/booking/seat-waitlist/seat/accept','POST',{},'other','other-token')]);
    expect(results.map(r=>r.status)).toEqual([201,404]);
    expect(test.raw.prepare('SELECT line_uid FROM rt_reservations').all()).toEqual([{line_uid:'test-user-0'}]);
  });
  it('27分残る案内を同時に二度受け取っても予約は一つ',async()=>{
    waitSeat(); await promoteSeatWaitlist(test.db,{storeId:'store',startsAt:slot,tableId:'t'});
    test.raw.prepare("UPDATE rt_seat_waitlist SET hold_expires_at=? WHERE id='seat'").run(new Date(Date.now()+27*60000).toISOString());
    const results=await Promise.all([request('/api/liff/booking/seat-waitlist/seat/accept','POST',{},'race-a'),request('/api/liff/booking/seat-waitlist/seat/accept','POST',{},'race-b')]);
    expect(results.map(r=>r.status).sort()).toEqual([200,201]);
    expect(test.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:1});
  });
  it('席の案内を本人が確定し、再送では同じ予約を返す', async () => { waitSeat(); await promoteSeatWaitlist(test.db, { storeId: 'store', startsAt: slot, tableId: 't' }); const result = await request('/api/liff/booking/seat-waitlist/seat/accept', 'POST', {}); expect(result.status, await result.clone().text()).toBe(201); const again = await request('/api/liff/booking/seat-waitlist/seat/accept', 'POST', {}); expect(again.status).toBe(200); expect(test.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toMatchObject({ n: 1 }); expect(test.raw.prepare("SELECT status FROM rt_seat_waitlist WHERE id='seat'").get()).toMatchObject({ status: 'converted' }); });
  it('卓の自動割り当てがオフの店でも、席の案内を確定でき、押さえた卓で予約が入る', async () => { const store = test.raw.prepare("SELECT line_account_id FROM rt_stores WHERE id='store'").get() as { line_account_id: string }; test.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('auto-off',?,'restaurant.table_auto_assignment:store',?)").run(store.line_account_id, JSON.stringify({ version: 1, data: { enabled: false } })); waitSeat(); expect(await promoteSeatWaitlist(test.db, { storeId: 'store', startsAt: slot, tableId: 't' })).toMatchObject({ promoted: true }); const result = await request('/api/liff/booking/seat-waitlist/seat/accept', 'POST', {}); expect(result.status, await result.clone().text()).toBe(201); expect(test.raw.prepare("SELECT table_id,status FROM rt_reservations WHERE waitlist_entry_id='seat'").get()).toEqual({ table_id: 't', status: 'confirmed' }); });
  it('2席の卓を2つつないだ案内で4人の予約を確定する', async () => {
    test.raw.exec("UPDATE rt_tables SET max_capacity=2, join_group='joined' WHERE id IN ('t','large')");
    waitSeat();
    test.raw.exec("UPDATE rt_seat_waitlist SET guest_count=4 WHERE id='seat'");
    const joinedTables = [{ table_id: 'large' }, { table_id: 't' }];
    expect(await promoteSeatWaitlist(test.db, { storeId: 'store', startsAt: slot, tableId: 't' })).toMatchObject({ promoted: true });
    expect(test.raw.prepare("SELECT table_id FROM rt_seat_waitlist_table_links WHERE waitlist_id='seat' ORDER BY table_id").all())
      .toEqual(joinedTables);
    const result = await request('/api/liff/booking/seat-waitlist/seat/accept', 'POST', {});
    expect(result.status, await result.clone().text()).toBe(201);
    const { reservation_id } = await result.json() as { reservation_id: string };
    expect(test.raw.prepare("SELECT table_id FROM rt_reservation_table_links WHERE reservation_id=? ORDER BY table_id").all(reservation_id))
      .toEqual(joinedTables);
  });
  it('LINEの基本配分を案内前とお客さまの予約確定前に確かめる', async () => {
    const hours = Array.from({length:7}, (_, weekday) => ({ weekday, periods: [{ opensAt: '00:00', closesAt: '24:00' }] }));
    test.raw.prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store',?,'owner')")
      .run(JSON.stringify(hours));
    const save = (version: number, lineCapacity: number) => saveInventoryAllocation(test.db, 'store', 'owner', version, {
      scope: 'standard', allocation: { otaCapacity: 0, lineCapacity, walkInCapacity: 0 },
    });
    const promote = () => promoteSeatWaitlist(test.db, { storeId: 'store', startsAt: slot, tableId: 't' });
    const accept = () => request('/api/liff/booking/seat-waitlist/seat/accept', 'POST', {});
    waitSeat();
    expect(await save(0, 1)).toEqual({ version: 1 });
    expect(await promote()).toEqual({ promoted: false, reason: 'unavailable' });
    expect(await save(1, 2)).toEqual({ version: 2 });
    expect(await promote()).toMatchObject({ promoted: true });
    expect(await save(2, 1)).toEqual({ version: 3 });
    expect((await accept()).status).toBe(409);
    expect(test.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toMatchObject({ n: 0 });
    expect(await save(3, 2)).toEqual({ version: 4 });
    const result = await accept();
    expect(result.status, await result.clone().text()).toBe(201);
  });
  it('基本配分がない店舗も時間帯のLINE受付上限を守る', async () => {
    const insertSlot = test.raw.prepare(`INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,line_capacity)
      VALUES('physical','store',?,8,0)`);
    const promote = () => promoteSeatWaitlist(test.db, { storeId: 'store', startsAt: slot, tableId: 't' });
    const accept = () => request('/api/liff/booking/seat-waitlist/seat/accept', 'POST', {});
    waitSeat();
    insertSlot.run(slot);
    expect(await promote()).toEqual({ promoted: false, reason: 'unavailable' });

    test.raw.exec("DELETE FROM rt_inventory_slots WHERE id='physical'");
    expect(await promote()).toMatchObject({ promoted: true });
    insertSlot.run(slot);
    expect((await accept()).status).toBe(409);

    test.raw.exec("UPDATE rt_inventory_slots SET line_capacity=2 WHERE id='physical'");
    const endsAt = new Date(Date.parse(slot) + 120 * 60_000).toISOString();
    test.raw.prepare(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status)
      VALUES('other-line','store','line','別の組',2,?,?,'large','confirmed')`).run(slot, endsAt);
    expect((await accept()).status).toBe(409);
    expect(test.raw.prepare("SELECT status FROM rt_seat_waitlist WHERE id='seat'").get()).toEqual({ status: 'invited' });

    test.raw.exec("UPDATE rt_inventory_slots SET line_capacity=4 WHERE id='physical'");
    expect((await accept()).status).toBe(201);
  });
  it('別人の席の一覧・確定・取り消しを拒否する', async () => { waitSeat(); await promoteSeatWaitlist(test.db, { storeId: 'store', startsAt: slot, tableId: 't' }); user = 'test-user-1'; const list = await request('/api/liff/booking/seat-waitlist'); expect(await list.json()).toEqual({ success: true, waitlist: [] }); expect((await request('/api/liff/booking/seat-waitlist/seat/accept', 'POST', {})).status).toBe(404); expect((await request('/api/liff/booking/seat-waitlist/seat', 'DELETE')).status).toBe(404); });
  it('席の全卓が満席なら登録でき、空いている卓があれば登録を断る', async () => { const body = { store_id: 'store', starts_at: slot, guest_count: 2 }; expect((await request('/api/liff/booking/seat-waitlist', 'POST', body)).status).toBe(409); test.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='large'"); test.raw.prepare(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES('full','store','manual','試験の組',2,?,?,'t','confirmed')`).run(slot, new Date(Date.parse(slot) + 7200000).toISOString()); const result = await request('/api/liff/booking/seat-waitlist', 'POST', body); expect(result.status, await result.clone().text()).toBe(201); });
  it('管理の口で人・席の人数を読み、店が席の待ちを取り消せる', async () => { waitPerson(); waitSeat(); const list = await app.request('/api/booking/admin/waitlist?account_id=a', {}, env); expect(list.status).toBe(200); expect(await list.json()).toMatchObject({ slots: [{ waiting: 1, invited: 0, finished: 0 }], seatSlots: [{ waiting: 1, invited: 0, finished: 0 }] }); const cancel = await app.request('/api/booking/admin/waitlist/seat?account_id=a&kind=seat', { method: 'DELETE' }, env); expect(cancel.status).toBe(200); });
});

it.each(['waitlistEnabled','showFullSlots'] as const)('%sを無効にしても既存の人・席の通知・予約化と取消を続ける',async key=>{
 test.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look','a','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',[key]:false}}));
 waitPerson();waitSeat();
 await promoteBookingWaitlist(test.db,{lineAccountId:'a',staffId:'s',startsAt:slot});
 await promoteSeatWaitlist(test.db,{storeId:'store',startsAt:slot,tableId:'t'});
 expect(test.raw.prepare("SELECT status FROM booking_waitlist WHERE id='human'").get()).toEqual({status:'invited'});
 expect(test.raw.prepare("SELECT status FROM rt_seat_waitlist WHERE id='seat'").get()).toEqual({status:'invited'});
 const person=await request('/api/liff/booking/requests','POST',{menu_id:'m',staff_id:'s',starts_at:slot,waitlist_id:'human'});
 expect(person.status,await person.clone().text()).toBe(201);
 const seat=await request('/api/liff/booking/seat-waitlist/seat/accept','POST',{});expect(seat.status,await seat.clone().text()).toBe(201);
 test.raw.prepare("INSERT INTO booking_waitlist(id,line_account_id,staff_id,menu_id,starts_at,friend_id,identity_key) VALUES('cancel-human','a','other','m',?,'f0','friend:f0')").run(slot);
 test.raw.prepare("INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,line_uid,identity_key) VALUES('cancel-seat','store',?,2,'見本','test-user-0','line:test-user-0')").run(slot);
 expect((await request('/api/liff/booking/waitlist/cancel-human','DELETE')).status).toBe(200);
 expect((await request('/api/liff/booking/seat-waitlist/cancel-seat','DELETE')).status).toBe(200);
});
