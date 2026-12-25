import * as database from '@line-crm/db';
import { LineClient } from '@line-crm/line-sdk';
import { readFollowupEngineSnapshot } from '../services/restaurant-followup-engine-approval.js';
import { startAutomationRun, processAutomationRun } from '../features/automations/automation-engine.js';
import { createAutomationActionExecutors } from '../features/automations/automation-action-executors.js';
import { seedExistingRestaurantFollowup } from '../test-utils/restaurant-followup-fixture.js';
import { publishScenarioVersion } from '@line-crm/db';
import { requestRestaurantFollowupApproval } from '../services/restaurant-followup.js';
import { processScenarioSourceJobs } from '../features/scenarios/scenario-source-jobs/index.js';
import { logger } from '@line-crm/shared/server';
import { type RestaurantCustomerAvailability,type RestaurantCustomerBooking,defaultRestaurantReservationForm } from '@line-crm/shared';
import { saveRestaurantReservationForm } from '../services/restaurant-reservation-form.js';
import * as reservationForms from '../services/restaurant-reservation-form.js';
import { saveTableAutomation } from '../services/restaurant-table-automation.js';
import { saveInventoryAllocation } from '../services/restaurant-inventory-allocation.js';
import { Hono } from 'hono';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
const mocks = vi.hoisted(() => ({
  send: vi.fn(async (_env: unknown, _input: unknown) => true),
  followupSend: vi.fn(async () => ({})),
}));
vi.mock('../features/booking/booking-automatic-line.js', () => ({
  sendAutomaticBookingLine: mocks.send,
}));
vi.mock('../services/waitlist-tick.js', () => ({
  processBookingWaitlists: vi.fn(),
}));
vi.mock('../services/allergy-options.js', async (o) => {
  const actual = await o<typeof import('../services/allergy-options.js')>();
  return { ...actual, accountAllergyOptions: vi.fn(actual.accountAllergyOptions) };
});
vi.mock('@line-crm/db', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  isAccountFeatureEnabled: vi.fn(async () => true),
}));
import * as allergyOptions from '../services/allergy-options.js';
import { restaurantCustomerBooking } from './restaurant-customer-booking.js';import { resetVerifiedTokensForTest } from './restaurant-customer-identity.js';
import {
  customerAvailability,
  processRestaurantCustomerNotices,
} from '../services/restaurant-customer-booking.js';
let db: SqliteD1;
async function read(r: Response) {
  return (await r.json()) as {
    data: import('@line-crm/shared').RestaurantCustomerBooking;
  };
}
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
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const hold = (requestId = 'request_123', token = 'one') =>
  request(
    '/api/liff/restaurant/holds',
    { storeId: 'store', startsAt: start, guestCount: 2, requestId },
    token,
  );

describe('未配席で受け付ける自動配席オフ',()=>{
  it('卓を決めずに確保・確定し、同じ時間の次の組を空席以上に受け付けない',async()=>{
    db.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='table2'");
    await saveTableAutomation(db.db,'a1','store',{enabled:false,expectedVersion:0});
    const first=await hold('manual_seating');
    expect(first.status).toBe(201);
    const booking=(await read(first)).data;
    expect(db.raw.prepare('SELECT table_id FROM rt_reservations WHERE id=?').get(booking.id)).toEqual({table_id:null});
    const confirmed=await request(`/api/liff/restaurant/reservations/${booking.id}/confirm`,{expectedVersion:booking.version});
    expect(confirmed.status).toBe(200);
    expect(db.raw.prepare('SELECT table_id,status FROM rt_reservations WHERE id=?').get(booking.id)).toEqual({table_id:null,status:'confirmed'});
    expect((await hold('second_party','two')).status).toBe(409);
    await saveTableAutomation(db.db,'a1','store',{enabled:true,expectedVersion:1});
    expect((await hold('after_enable','two')).status).toBe(409);
  });
  it('オフに切り替えても既存予約の卓は変えず、未配席の同時受付も一組だけにする',async()=>{
    const assigned=(await read(await hold('assigned'))).data;
    const before=db.raw.prepare('SELECT table_id FROM rt_reservations WHERE id=?').get(assigned.id);
    await saveTableAutomation(db.db,'a1','store',{enabled:false,expectedVersion:0});
    expect(db.raw.prepare('SELECT table_id FROM rt_reservations WHERE id=?').get(assigned.id)).toEqual(before);
    const results=await Promise.all([hold('off_party_one','two'),hold('off_party_two','two')]);
    expect(results.map(r=>r.status).sort()).toEqual([201,409]);
    const unassigned=db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations WHERE table_id IS NULL').get();
    expect(unassigned).toEqual({n:1});
  });
});
beforeEach(() => {
  vi.clearAllMocks();resetVerifiedTokensForTest();
  db = createTestD1();
  db.raw.exec(`
 INSERT INTO tenants(id,name) VALUES('t1','1'),('t2','2');
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id,tenant_id) VALUES('a1','1','1','','','login1','liff1','t1'),('a2','2','2','','','login2','liff2','t2');
 INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('f1','Uone','a1','本人'),('f2','Utwo','a1','二人目');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a1','店');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','店','s','a1');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('other','org','他店','o','a2');
 INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('table1','store','1','卓1','table',4),('table2','store','2','卓2','table',4);
 INSERT INTO rt_media(id,code,name,sender_addresses,parser_key) VALUES('media','hotpepper','媒体','[]','hp');
 INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('store','media',1);
 INSERT INTO booking_settings(id,line_account_id,booking_window_days,cutoff_minutes_before,cancel_deadline_minutes_before) VALUES('bs','a1',365,0,0);
 `);
  db.raw
    .prepare(
      "INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store',?,'staff')",
    )
    .run(
      JSON.stringify(
        Array.from({ length: 7 }, (_, weekday) => ({
          weekday,
          periods: [{ opensAt: '12:00', closesAt: '16:00' }],
        })),
      ),
    );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      const b = new URLSearchParams(String(init?.body));
      return new Response(
        JSON.stringify({
          sub: 'U' + b.get('id_token'),
          aud: b.get('client_id'),
          exp: Date.now() / 1000 + 3600,
        }),
        { status: 200 },
      );
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.raw.close();
  vi.unstubAllGlobals();
});
it('確認専用の初期口は本人の予約と締切を返し、週の空きは後で取得する',async()=>{
 db.raw.exec("INSERT INTO rt_reservation_links(store_id,token) VALUES('store','mine-link'),('other','foreign-link'); UPDATE booking_settings SET cancel_deadline_minutes_before=120 WHERE line_account_id='a1'");
 const booking=(await read(await hold('mine_only_booking'))).data;
 expect((await request(`/api/liff/restaurant/reservations/${booking.id}/confirm`,{expectedVersion:booking.version})).status).toBe(200);
 const second=await hold('mine_only_other','two');expect(second.status).toBe(201);
 const statements=vi.spyOn(db.db,'prepare');
 const full=await request('/api/liff/restaurant/link/mine-link?initial=1&mine=1&guestCount=2');
 expect(full.status).toBe(200);
 const fullStatements=statements.mock.calls.length;statements.mockClear();
 const link=await request('/api/liff/restaurant/link/mine-link?initial=1&mine=1&mineOnly=1&guestCount=2');
 const mineStatements=statements.mock.calls.length;
 expect(mineStatements).toBeLessThan(fullStatements/2);
 expect(mineStatements).toBeLessThanOrEqual(20);
 console.log('restaurant initial SQL preparation count',{full:fullStatements,mineOnly:mineStatements});
 expect(link.status).toBe(200);
 expect(link.headers.get('Cache-Control')).toBe('private, no-store');
 const {data}=await link.json() as {data:{initial:{mineOnly:boolean;dates:string[];availability:unknown[];cancelDeadlineMinutesBefore:number;bookings:Array<{id:string}>}}};
 expect(data.initial).toMatchObject({mineOnly:true,dates:[],availability:[],cancelDeadlineMinutesBefore:120});
 expect(data.initial.bookings.map(b=>b.id)).toEqual([booking.id]);
 expect((await request('/api/liff/restaurant/link/foreign-link?initial=1&mine=1&mineOnly=1')).status).toBe(404);
 db.raw.exec("UPDATE friends SET is_following=0 WHERE id='f1'");
 expect((await request('/api/liff/restaurant/link/mine-link?initial=1&mine=1&mineOnly=1')).status).toBe(403);
});

describe('飲食店の本人予約', () => {
  it('本人の席予約で複数選択を保存し、確定時の追加も保持する', async () => {
    const allergies=[{kind:'option',value:'卵'},{kind:'other',value:'キウイ'}];
    const input={storeId:'store',startsAt:start,guestCount:2,requestId:'allergy_input_1',allergies};
    const held=await request('/api/liff/restaurant/holds',input);
    expect(held.status).toBe(201);
    const booking=(await read(held)).data;
    expect(booking.allergies).toEqual(allergies);
    expect((await request('/api/liff/restaurant/holds',input)).status).toBe(200);
    expect((await request('/api/liff/restaurant/holds',{...input,allergies:[{kind:'option',value:'乳'}]})).status).toBe(409);
    const confirmBody={expectedVersion:booking.version,allergies:[{kind:'other',value:'ごま'}]};
    const confirmed=await request(`/api/liff/restaurant/reservations/${booking.id}/confirm`,confirmBody);
    expect(confirmed.status).toBe(200);
    expect((await read(confirmed)).data.allergies).toEqual([...allergies,{kind:'other',value:'ごま'}]);
    // 確定済みへの送り直しは、送った答えとお店に入っている答えを比べる。同じなら200、違えば上書きせず前の内容を返す。
    expect((await request(`/api/liff/restaurant/reservations/${booking.id}/confirm`,{expectedVersion:booking.version,allergies:[...allergies,{kind:'other',value:'ごま'}]})).status).toBe(200);
    const differ=await request(`/api/liff/restaurant/reservations/${booking.id}/confirm`,confirmBody);
    expect(differ.status).toBe(409);
    expect(await differ.json()).toMatchObject({error:'request_conflict',savedAllergies:[...allergies,{kind:'other',value:'ごま'}]});
  });
  it('本人の席予約で候補外を候補として送れない', async () => {
    const response=await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,requestId:'allergy_input_2',allergies:[{kind:'option',value:'未知'}]});
    expect(response.status).toBe(400);
  });
  it('仮押さえ→確定→変更→取消。通知と媒体の知らせを一度だけ作る', async () => {
    const h = await hold();
    expect(h.status).toBe(201);
    const { data } = await read(h);
    expect(data.status).toBe('pending');
    expect((await hold()).status).toBe(200);
    const confirm = await request(
      `/api/liff/restaurant/reservations/${data.id}/confirm`,
      { expectedVersion: 1 },
    );
    expect(confirm.status).toBe(200);
    const confirmed = (await read(confirm)).data;
    expect(confirmed.version).toBe(2);
    expect(
      db.raw.prepare('SELECT COUNT(*) n FROM rt_reservation_close_tasks').get(),
    ).toEqual({ n: 1 });
    await request(`/api/liff/restaurant/reservations/${data.id}/confirm`, {
      expectedVersion: 1,
    });
    expect(mocks.send).toHaveBeenCalledTimes(1); // 未承認なら標準確認だけ
    const change = await request(
      `/api/liff/restaurant/reservations/${data.id}/reschedule`,
      { expectedVersion: 2, startsAt: '2027-10-01T04:00:00Z', guestCount: 2 },
    );
    expect(change.status).toBe(200);
    const cancelled = await request(
      `/api/liff/restaurant/reservations/${data.id}/cancel`,
      { expectedVersion: 3 },
    );
    expect(cancelled.status).toBe(200);
    expect(db.raw.prepare('SELECT status FROM rt_reservations').get()).toEqual({
      status: 'cancelled',
    });
    expect(
      db.raw
        .prepare('SELECT DISTINCT status FROM rt_reservation_close_tasks')
        .all(),
    ).toEqual([{ status: 'reopen' }]);
    expect(mocks.send.mock.calls[0]?.[1]).toMatchObject({
      featureId: 'restaurant_test',
      to: 'Uone',
    });
  });
  it('空席を読んだ後に卓が消えた場合は競合として返す', async () => {
    const prepare = db.db.prepare.bind(db.db)
    const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql) => {
      if (sql.includes('INSERT INTO rt_reservations(id,store_id,source')) {
        db.raw.exec("DELETE FROM rt_tables WHERE id IN ('table1','table2')")
      }
      return prepare(sql)
    })
    try {
      expect((await hold()).status).toBe(409)
      expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:0})
    } finally { spy.mockRestore() }
  })
  it('同じ本人の同時予約、同じ卓の同時確保をDBで拒否する', async () => {
    const [a, b] = await Promise.all([
      hold('request_one'),
      hold('request_two'),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    // 均等方式の同点は乱数で選ばれる。本人重複の対照は実際に空いている卓へ入れる。
    const occupied=(db.raw.prepare("SELECT table_id FROM rt_reservations WHERE store_id='store'").get() as {table_id:string}).table_id;
    const vacant=occupied==='table1'?'table2':'table1';
    expect(() =>
      db.raw.exec(
        `INSERT INTO rt_reservations(id,store_id,source,external_id,customer_name,line_uid,guest_count,starts_at,ends_at,table_id,status,customer_request_id) VALUES('duplicate','store','line','unique','本人','Uone',2,'${start}','2027-10-01T05:00:00Z','${vacant}','confirmed','request_direct')`,
      ),
    ).toThrow('customer_duplicate_booking');
    db.raw.prepare('UPDATE rt_tables SET is_active=0 WHERE id=?').run(vacant);
    const other = await hold('request_three', 'two');
    expect(other.status).toBe(409);
    expect(() =>
      db.raw.exec(
        `INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,table_id,status) VALUES('external','store','manual','外部','other',2,'${start}','2027-10-01T05:00:00Z','${occupied}','confirmed')`,
      ),
    ).toThrow(/(?:customer|restaurant)_table_conflict/);
  });
  it('未認証・対象外店舗・他人の予約・期限・版を拒否する', async () => {
    expect(
      (
        await app().request(
          '/api/liff/restaurant/availability?liffId=liff1&storeId=store&date=2027-10-01&guestCount=2',
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await request(
          '/api/liff/restaurant/availability?storeId=other&date=2027-10-01&guestCount=2',
        )
      ).status,
    ).toBe(404);
    const { data } = await read(await hold());
    expect(
      (
        await request(
          `/api/liff/restaurant/reservations/${data.id}/confirm`,
          { expectedVersion: 1 },
          'two',
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(`/api/liff/restaurant/reservations/${data.id}/confirm`, {
          expectedVersion: 2,
        })
      ).status,
    ).toBe(409);
    db.raw
      .prepare(
        "UPDATE rt_reservations SET hold_expires_at='2000-01-01' WHERE id=?",
      )
      .run(data.id);
    expect(
      (
        await request(`/api/liff/restaurant/reservations/${data.id}/confirm`, {
          expectedVersion: 1,
        })
      ).status,
    ).toBe(409);
  });
  it('営業時間外・臨時休業・貸切・席待ちの仮押さえ・LINE枠0を反映する', async () => {
    const store = {
      id: 'store',
      name: '店',
      timezone: 'Asia/Tokyo',
      line_account_id: 'a1',
      tenant_id: 't1',
    };
    expect(
      (await customerAvailability(db.db, store, '2027-10-01', 2))!.data
        .slots[0]!.available,
    ).toBe(true);
    expect(
      (
        await request('/api/liff/restaurant/holds', {
          storeId: 'store',
          startsAt: '2027-10-01T01:00:00Z',
          guestCount: 2,
          requestId: 'request_wrong',
        })
      ).status,
    ).toBe(409);
    db.raw
      .prepare(
        `INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,kind,table_ids_json,periods_json) VALUES('c','store','2027-10-01','2027-10-01',1,'private_event','[]',?)`,
      )
      .run(
        JSON.stringify([
          { startsAt: '2027-09-30T15:00:00Z', endsAt: '2027-10-01T15:00:00Z' },
        ]),
      );
    expect((await hold()).status).toBe(409);
    db.raw.exec(
      "UPDATE rt_closures SET archived_at=datetime('now'); INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,line_capacity) VALUES('slot','store','2027-10-01T03:00:00Z',8,0)",
    );
    expect((await hold()).status).toBe(409);
  });
  it('席待ちの招待は空席として返さず、期限切れで戻す', async () => {
    db.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='table2'");
    db.raw
      .prepare(
        "INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,line_uid,identity_key,status,table_id,hold_expires_at) VALUES('waiting','store',?,'2027-10-01T05:00:00Z',2,'待つ人','Uwait','wait','invited','table1',datetime('now','+30 minutes'))",
      )
      .run(start);
    expect((await hold()).status).toBe(409);
    db.raw.exec("UPDATE rt_seat_waitlist SET hold_expires_at='2000-01-01'");
    expect((await hold()).status).toBe(201);
  });
  it('締切後の変更・取消、偽のaudと期限切れの本人トークンを拒否する', async () => {
    const { data } = await read(await hold());
    await request(`/api/liff/restaurant/reservations/${data.id}/confirm`, {
      expectedVersion: 1,
    });
    db.raw.exec(
      "UPDATE booking_settings SET cancel_deadline_minutes_before=43200; UPDATE rt_reservations SET starts_at=datetime('now','+1 day'),ends_at=datetime('now','+1 day','+120 minutes')",
    );
    expect(
      (
        await request(`/api/liff/restaurant/reservations/${data.id}/cancel`, {
          expectedVersion: 3,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(
          `/api/liff/restaurant/reservations/${data.id}/reschedule`,
          { expectedVersion: 3, startsAt: start, guestCount: 2 },
        )
      ).status,
    ).toBe(403);
    resetVerifiedTokensForTest();vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({ sub: 'Uone', aud: 'wrong', exp: Date.now() / 1000 + 60 }),
    );
    expect((await hold()).status).toBe(401);
    resetVerifiedTokensForTest();vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({ sub: 'Uone', aud: 'login1', exp: 1 }),
    );
    expect((await hold()).status).toBe(401);
  });
  it('通知失敗で予約を戻さず、同じ鍵で再試行する', async () => {
    const { data } = await read(await hold());
    expect(
      (
        await request(`/api/liff/restaurant/reservations/${data.id}/confirm`, {
          expectedVersion: 1,
        })
      ).status,
    ).toBe(200);
    expect(db.raw.prepare('SELECT status FROM rt_reservations').get()).toEqual({
      status: 'confirmed',
    });
    mocks.send.mockRejectedValueOnce(new Error('mock failure'));
    expect((await request(`/api/liff/restaurant/reservations/${data.id}/reschedule`,{expectedVersion:2,startsAt:'2027-10-01T04:00:00Z',guestCount:2})).status).toBe(200);
    db.raw.exec('UPDATE rt_customer_notice_outbox SET lease_until=NULL');
    expect(
      await processRestaurantCustomerNotices({ DB: db.db } as Env['Bindings']),
    ).toBe(1);
    expect(mocks.send.mock.calls[1]?.[1]).toEqual(
      mocks.send.mock.calls[2]?.[1],
    );
  });
});

it('停止したアカウントは本人確認と予約へ進めない', async () => {
  db.raw.exec("UPDATE line_accounts SET is_active=0 WHERE id='a1'");
  expect((await hold()).status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();
});

it('電話と200文字の要望を仮押さえ・確定・履歴・台帳用の予約に残す',async()=>{
  const details={note:'🍽'.repeat(200),customerPhone:'090-0000-5678'};
  const input={storeId:'store',startsAt:start,guestCount:2,requestId:'request_details',...details};
  const h=await request('/api/liff/restaurant/holds',input);
  expect(h.status).toBe(201);
  const {data}=await read(h);
  expect(data).toMatchObject({...details,customerPhone:'09000005678',seatType:'table'});
  expect((await request('/api/liff/restaurant/holds',input)).status).toBe(200);
  expect((await request('/api/liff/restaurant/holds',{...input,note:'違う'})).status).toBe(409);
  const confirmed=await request(`/api/liff/restaurant/reservations/${data.id}/confirm`,{expectedVersion:1,note:'窓際を希望',customerPhone:'0300005678'});
  expect(confirmed.status).toBe(200);
  expect((await read(confirmed)).data).toMatchObject({status:'confirmed',note:'窓際を希望',customerPhone:'0300005678',seatType:'table'});
  expect(db.raw.prepare('SELECT note,customer_phone FROM rt_reservations WHERE id=?').get(data.id)).toEqual({note:'窓際を希望',customer_phone:'0300005678'});
  const history=await (await request('/api/liff/restaurant/reservations?storeId=store')).json() as {data:RestaurantCustomerBooking[]};
  expect(history.data[0]).toMatchObject({note:'窓際を希望',customerPhone:'0300005678',seatType:'table'});
  expect((await request(`/api/liff/restaurant/reservations/${data.id}/confirm`,{expectedVersion:1,note:'再送で違う内容'})).status).toBe(409);
});
it('任意欄の省略で維持し、空欄で消す。201文字・型違い・不正電話は保存しない',async()=>{
  for (const details of [{note:'あ'.repeat(201)},{note:123},{customerPhone:{}},{customerPhone:'x'.repeat(51)},{customerPhone:'abc'},{customerPhone:'1234567890'},{customerPhone:'090123456'},{customerPhone:'090123456789'},{customerPhone:'+819012345678'}]) {
    expect((await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,requestId:'request_bad',...details})).status).toBe(400);
  }
  const {data}=await read(await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,requestId:'request_optional',note:'希望',customerPhone:'090-0000-5678'}));
  expect((await request(`/api/liff/restaurant/reservations/${data.id}/confirm`,{expectedVersion:1,note:'あ'.repeat(201)})).status).toBe(400);
  expect((await request(`/api/liff/restaurant/reservations/${data.id}/confirm`,{expectedVersion:1,customerPhone:4})).status).toBe(400);
  expect((await read(await request(`/api/liff/restaurant/reservations/${data.id}/confirm`,{expectedVersion:1}))).data).toMatchObject({note:'希望',customerPhone:'09000005678'});
  await request(`/api/liff/restaurant/reservations/${data.id}/cancel`,{expectedVersion:2});
  const {data:other}=await read(await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,requestId:'request_empty',note:'希望',customerPhone:'090-0000-5678'}));
  expect((await read(await request(`/api/liff/restaurant/reservations/${other.id}/confirm`,{expectedVersion:1,note:' ',customerPhone:null}))).data).toMatchObject({note:null,customerPhone:null});
});
it('空きは卓の種類と設定した店だけの遅刻案内を返す',async()=>{
  db.raw.exec("UPDATE rt_tables SET seat_type='counter' WHERE id='table2'");
  const path='/api/liff/restaurant/availability?storeId=store&date=2027-10-01&guestCount=2';
  let data=(await (await request(path)).json() as {data:RestaurantCustomerAvailability}).data;
  expect(data.slots[0].seatTypes.sort()).toEqual(['counter','table']);
  expect(data).not.toHaveProperty('lateArrivalPolicy');
  expect(data).not.toHaveProperty('unavailableReason');
  db.raw.exec("UPDATE rt_opening_hours_settings SET late_cancel_after_minutes=15,late_arrival_message='15分で取り消す場合があります'");
  data=(await (await request(path)).json() as {data:RestaurantCustomerAvailability}).data;
  expect(data.lateArrivalPolicy).toEqual({cancelAfterMinutes:15,message:'15分で取り消す場合があります'});
  db.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='table1'");
  const {data:h}=await read(await hold());
  expect((await read(await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:1}))).data.seatType).toBe('counter');
});
it.each(['temporary_closed','private_event'])('全卓の%sを空きなしの理由として返し、部分閉鎖は店全体の休業にしない',async(kind)=>{
  db.raw.prepare("INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,kind,table_ids_json,periods_json,memo) VALUES('closure','store','2027-10-01','2027-10-01',1,?,'[]',?,'内部メモ')").run(kind,JSON.stringify([{startsAt:'2027-09-30T15:00:00Z',endsAt:'2027-10-01T15:00:00Z'}]));
  const path='/api/liff/restaurant/availability?storeId=store&date=2027-10-01&guestCount=2';
  let body=await (await request(path)).json() as {data:RestaurantCustomerAvailability};
  expect(body.data.unavailableReason).toBe(kind);
  expect(body.data.slots.every(s=>!s.available&&s.unavailableReason===kind&&s.seatTypes.length===0)).toBe(true);
  expect(JSON.stringify(body)).not.toContain('内部メモ');
  db.raw.exec(`UPDATE rt_closures SET table_ids_json='["table1"]',version=version+1`);
  body=await (await request(path)).json() as {data:RestaurantCustomerAvailability};
  expect(body.data).not.toHaveProperty('unavailableReason');
  expect(body.data.slots[0]).toMatchObject({available:true,remainingTables:1});
});
it('定休と満席を区別し、定休の日でも臨時休業の指定を優先する',async()=>{
  const path='/api/liff/restaurant/availability?storeId=store&date=2027-10-01&guestCount=2';
  db.raw.exec('UPDATE rt_tables SET is_active=0');
  expect((await (await request(path)).json() as {data:RestaurantCustomerAvailability}).data.unavailableReason).toBe('full');
  db.raw.exec('UPDATE rt_tables SET is_active=1');
  db.raw.prepare('UPDATE rt_opening_hours_settings SET hours_json=?').run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[]}))));
  expect((await (await request(path)).json() as {data:RestaurantCustomerAvailability}).data).toMatchObject({slots:[],unavailableReason:'regular_closed'});
  db.raw.prepare("INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,kind,table_ids_json,periods_json) VALUES('closure','store','2027-10-01','2027-10-01',1,'temporary_closed','[]',?)").run(JSON.stringify([{startsAt:'2027-09-30T15:00:00Z',endsAt:'2027-10-01T15:00:00Z'}]));
  expect((await (await request(path)).json() as {data:RestaurantCustomerAvailability}).data.unavailableReason).toBe('temporary_closed');
});
it('営業時間があって受付終了した日は、定休とも満席とも表示せず受付終了とする',async()=>{
  const now=vi.spyOn(Date,'now').mockReturnValue(Date.parse('2027-10-01T06:00:00Z'));
  try {
    const body=await (await request('/api/liff/restaurant/availability?storeId=store&date=2027-10-01&guestCount=2')).json() as {data:RestaurantCustomerAvailability};
    expect(body.data).toMatchObject({slots:[],unavailableReason:'cutoff'});
  } finally {now.mockRestore();}
});

it('来店の返事はLIFF本人・予約版で受け、未認証・他人・型違いを拒否する',async()=>{
 const id=crypto.randomUUID();
 db.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,status) VALUES('confirmed','store','phone','本人','Uone',2,?,?,'confirmed')").run(start,'2027-10-01T04:30:00.000Z');
 db.raw.prepare("INSERT INTO rt_reservation_confirmations(request_id,reservation_id,reservation_version,friend_id,requested_at,expires_at) VALUES(?,'confirmed',1,'f1',?,?)").run(id,new Date().toISOString(),start);
 const path='/api/liff/restaurant/confirmations/'+id+'/respond';
 expect((await request(path,{expectedVersion:1,response:'going'},'two')).status).toBe(404);
 expect((await request(path,{expectedVersion:'1',response:'going'})).status).toBe(400);
 expect((await request(path,{expectedVersion:2,response:'going'})).status).toBe(409);
 const accepted=await request(path,{expectedVersion:1,response:'going'});expect(accepted.status).toBe(200);
 expect(await accepted.json()).toMatchObject({success:true,data:{response:'going',version:1}});
 expect(db.raw.prepare("SELECT customer_version,status FROM rt_reservations WHERE id='confirmed'").get()).toEqual({customer_version:1,status:'confirmed'});
 const unauthenticated=await app().request(path+'?liffId=liff1',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedVersion:1,response:'going'})});
 expect(unauthenticated.status).toBe(401);
});

describe('飲食4：コース・フォーム・系列店',()=>{
 function course(){db.raw.exec(`INSERT INTO rt_menu_items(id,store_id,kind,name,price,duration_minutes,allergens_json,service_periods_json) VALUES('c90','store','course','90分コース',5000,90,'["乳"]','["lunch","dinner"]'),('c180','store','course','180分コース',8000,180,'[]','["lunch","dinner"]'),('foreign','other','course','他店',1000,60,'[]','["lunch","dinner"]')`);}
 it('同じ店の公開コースと所要時間で空き・hold・確定・変更を通す。別店と卓の指定は採用しない',async()=>{
  course();
  const r=await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,courseId:'c90',tableId:'foreign',requestId:'course_hold'});
  expect(r.status).toBe(201);const h=(await read(r)).data;
  expect(h.endsAt).toBe('2027-10-01T04:30:00.000Z');expect(h.courseId).toBe('c90');
  expect(db.raw.prepare('SELECT table_id,dining_snapshot_json FROM rt_reservations WHERE id=?').get(h.id)).toMatchObject({table_id:expect.stringMatching(/^table[12]$/),dining_snapshot_json:expect.stringContaining('乳')});
  expect((await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:1})).status).toBe(200);
  const changed=await request(`/api/liff/restaurant/reservations/${h.id}/reschedule`,{expectedVersion:2,startsAt:start,guestCount:2,courseId:'c180'});
  expect(changed.status).toBe(200);expect((await read(changed)).data.endsAt).toBe('2027-10-01T06:00:00.000Z');
  expect((await request(`/api/liff/restaurant/reservations/${h.id}/reschedule`,{expectedVersion:2,startsAt:start,guestCount:2,courseId:'c90'})).status).toBe(409);
  expect((await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,courseId:'foreign',requestId:'foreign_hold'})).status).toBe(400);
  expect(mocks.send).toHaveBeenCalledTimes(2); // 標準確認と日時変更
 });
 it('コースの長い滞在は隣の在庫と閉店時刻まで確認する。確定前の改版も拒否する',async()=>{
  course();db.raw.exec(`INSERT INTO rt_inventory_slots(id,store_id,starts_at,line_capacity,total_capacity) VALUES('closed','store','2027-10-01T05:30:00Z',0,8)`);
  expect((await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,courseId:'c180',requestId:'inventory_hold'})).status).toBe(409);
  const r=await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,courseId:'c90',requestId:'changed_course'});expect(r.status).toBe(201);
  const h=(await read(r)).data;db.raw.exec("UPDATE rt_menu_items SET duration_minutes=60 WHERE id='c90'");
  expect((await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:1})).status).toBe(409);
  expect((await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:'2027-10-01T05:00:00Z',guestCount:2,courseId:'c180',requestId:'late_course'})).status).toBe(409);
 });
 it('最後の1卓のコース確保は同時に1件だけ。同じ受付番号でコースを変えない',async()=>{
  course();db.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='table2'");
  const bodies=['one','two'].map((x)=>({storeId:'store',startsAt:start,guestCount:2,courseId:'c90',requestId:'course_race_'+x}));
  const result=await Promise.all(bodies.map((b,i)=>request('/api/liff/restaurant/holds',b,i===0?'one':'two')));
  expect(result.map(r=>r.status).sort()).toEqual([201,409]);
  const winner=result[0]!.status===201?0:1;
  expect((await request('/api/liff/restaurant/holds',{...bodies[winner],courseId:'c180'},winner===0?'one':'two')).status).toBe(409);
 });
 function referralSetup(){
  db.raw.exec(`UPDATE rt_stores SET latitude=35,longitude=139;
   INSERT INTO booking_settings(id,line_account_id,booking_window_days,cutoff_minutes_before) VALUES('other-bs','a2',365,0);
   INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('other-table','other','1','卓','table',4);
   INSERT INTO rt_reservation_links(store_id,token) VALUES('other','target-link');
   INSERT INTO rt_store_groups(id,organization_id,name) VALUES('group','org','系列');
   INSERT INTO rt_store_group_members(group_id,store_id,referral_enabled,max_distance) VALUES('group','store',1,10),('group','other',1,10);
   UPDATE rt_tables SET is_active=0 WHERE store_id='store';`);
  db.raw.prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) SELECT 'other',hours_json,'staff' FROM rt_opening_hours_settings WHERE store_id='store'").run();
 }
 it('満席から許可した系列店だけを案内。入口に顧客のID・情報を含めず案内先で本人確認',async()=>{
  referralSetup();
  const rows=await (await request('/api/liff/restaurant/referrals?storeId=store&date=2027-10-01&guestCount=2')).json() as {data:Array<{storeId:string;bookingUrl:string}>};
  expect(rows.data.map(r=>r.storeId)).toEqual(['other']);
  expect(rows.data[0]!.bookingUrl).toContain('page=restaurant');expect(rows.data[0]!.bookingUrl).not.toMatch(/Uone|f1|lineUser|friendId/);
  const offered=await request('/api/liff/restaurant/referrals',{storeId:'store',targetStoreId:'other',date:'2027-10-01',startsAt:start,guestCount:2});
  expect(offered.status).toBe(200);
  expect((await request('/api/liff/restaurant/link/target-link')).status).toBe(404);
  db.raw.exec("UPDATE rt_store_group_members SET referral_enabled=0 WHERE store_id='other'");
  expect((await (await request('/api/liff/restaurant/referrals?storeId=store&date=2027-10-01&guestCount=2')).json() as {data:unknown[]}).data).toEqual([]);
  expect((await request('/api/liff/restaurant/referrals',{storeId:'store',targetStoreId:'other',date:'2027-10-01',startsAt:start,guestCount:2})).status).toBe(409);
 });
 it('座標未確認・距離超過・別組織・未許可・満席の案内先を返さない',async()=>{
  referralSetup();
  db.raw.exec("UPDATE rt_stores SET latitude=NULL WHERE id='other'");
  expect((await (await request('/api/liff/restaurant/referrals?storeId=store&date=2027-10-01&guestCount=2')).json() as {data:unknown[]}).data).toEqual([]);
  db.raw.exec("UPDATE rt_stores SET latitude=40 WHERE id='other'");
  expect((await (await request('/api/liff/restaurant/referrals?storeId=store&date=2027-10-01&guestCount=2')).json() as {data:unknown[]}).data).toEqual([]);
  db.raw.exec("INSERT INTO rt_organizations(id,account_id,name) VALUES('foreign-org','a2','別組織'); INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('third','foreign-org','別店','f',NULL)");
  expect(()=>db.raw.exec("INSERT INTO rt_store_group_members(group_id,store_id,referral_enabled) VALUES('group','third',1)")).toThrow('referral_organization_conflict');
 });
 function savedAnswer(withContact=false,extra:{blocks?:unknown[];answers?:Record<string,unknown>}={}){
  const layout={version:1,header:[],sections:[{id:'section',blocks:[{id:'seat-block',kind:'input',type:'booking',name:'seat',label:'予約',booking:{kind:'seats',storeId:'store',menuId:''}}]}],options:{}};
  if(withContact) (layout.sections[0].blocks as unknown[]).push(
    {id:'name-block',kind:'input',type:'text',name:'answer_name',label:'お名前',fixedField:'name'},
    {id:'phone-block',kind:'input',type:'text',name:'answer_phone',label:'電話番号',limit:{format:'tel'}},
  );
  (layout.sections[0].blocks as unknown[]).push(...(extra.blocks??[]));
  db.raw.prepare("INSERT INTO forms(id,name,fields,layout,is_active) VALUES('form','フォーム','[]',?,1)").run(JSON.stringify(layout));
  const version=db.raw.prepare("SELECT current_published_version_id v FROM forms WHERE id='form'").get() as {v:string};
  db.raw.prepare("INSERT INTO form_submissions(id,form_id,friend_id,data,form_version_id) VALUES('answer','form','f1',?,?)").run(JSON.stringify({seat:{kind:'seats',storeId:'store',guestCount:2,startsAt:start},...(withContact?{answer_name:'回答の本人',answer_phone:'090-0000-0001'}:{}),...extra.answers}),version.v);
  db.raw.exec(`INSERT INTO form_submit_claims(tenant_id,line_account_id,form_id,friend_id,idempotency_key,request_hash,status,submission_id,owner,created_at,updated_at,expires_at) VALUES('t1','a1','form','f1','submission-key','hash','completed','answer','owner',datetime('now'),datetime('now'),datetime('now','+1 day'))`);
 }
 it('店のフォームが保存済みでも本人の回答から確定し、名前・電話を台帳へ引き継ぐ',async()=>{
  savedAnswer(true);
  const definition=defaultRestaurantReservationForm();definition.fields.find(field=>field.id==='phone')!.required=true;
  await saveRestaurantReservationForm(db.db,{storeId:'store',accountId:'a1',staffId:'owner',expectedVersion:0,definition});
  db.raw.exec("UPDATE friends SET real_name='保存回答以外' WHERE id='f1'; UPDATE forms SET layout='{}' WHERE id='form'");
  const body={formId:'form',blockId:'seat-block',submissionKey:'submission-key',customerName:'本文の別人',customerPhone:'09000000088'};
  expect((await request('/api/liff/restaurant/form-booking',body,'two')).status).toBe(404);
  const response=await request('/api/liff/restaurant/form-booking',body);
  expect(response.status,await response.clone().text()).toBe(200);
  const booking=(await read(response)).data;
  expect(db.raw.prepare('SELECT customer_name,customer_phone,status FROM rt_reservations WHERE id=?').get(booking.id)).toEqual({customer_name:'回答の本人',customer_phone:'09000000001',status:'confirmed'});
  expect((await read(await request('/api/liff/restaurant/form-booking',body))).data.id).toBe(booking.id);
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:1});
 });
 it('回答からの確定でも店のフォームが途中で改版されたら409を返し確定しない',async()=>{
  savedAnswer(true);
  const original=reservationForms.readRestaurantCustomerReservationForm;
  let reads=0;
  vi.spyOn(reservationForms,'readRestaurantCustomerReservationForm').mockImplementation(async(...args)=>{
    const snapshot=await original(...args);
    if(++reads===1)await saveRestaurantReservationForm(db.db,{storeId:'store',accountId:'a1',staffId:'owner',expectedVersion:0,definition:defaultRestaurantReservationForm()});
    return snapshot;
  });
  const response=await request('/api/liff/restaurant/form-booking',{formId:'form',blockId:'seat-block',submissionKey:'submission-key'});
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({error:'reservation_form_changed'});
  expect(db.raw.prepare("SELECT COUNT(*) n FROM rt_reservations WHERE status='confirmed'").get()).toEqual({n:0});
  expect(db.raw.prepare('SELECT COUNT(*) n FROM form_submissions').get()).toEqual({n:1});
 });
 it('フォーム予約の電話の形が違えば、電話の欄と直し方だけを返して確定しない',async()=>{
  savedAnswer(true);
  db.raw.exec("UPDATE form_submissions SET data=json_set(data,'$.answer_phone','0901') WHERE id='answer'");
  const response=await request('/api/liff/restaurant/form-booking',{formId:'form',blockId:'seat-block',submissionKey:'submission-key'});
  expect(response.status).toBe(400);
  const body=await response.json() as {code:string;message:string;fields:Record<string,string>};
  expect(body).toMatchObject({code:'invalid_customer_details',message:'電話番号は0から始まる10〜11桁の数字で入れてください。'});
  expect(Object.keys(body.fields)).toEqual(['customerPhone']);
  expect(db.raw.prepare("SELECT COUNT(*) n FROM rt_reservations WHERE status='confirmed'").get()).toEqual({n:0});
 });
 it('フォームのお名前の欄どうしが食い違えば、形の壊れと分けて名前の欄を返す',async()=>{
  savedAnswer(true,{blocks:[{id:'name-block-2',kind:'input',type:'text',name:'answer_name_2',label:'ふりがな',fixedField:'name'}],answers:{answer_name_2:'別の名前'}});
  const response=await request('/api/liff/restaurant/form-booking',{formId:'form',blockId:'seat-block',submissionKey:'submission-key'});
  expect(response.status).toBe(400);
  const body=await response.json() as {code:string;fields:Record<string,string>};
  expect(body.code).toBe('form_contact_mismatch');
  expect(Object.keys(body.fields)).toEqual(['customerName']);
  expect(db.raw.prepare("SELECT COUNT(*) n FROM rt_reservations").get()).toEqual({n:0});
 });
 it('保存回答に店の必須連絡先がなければ、フォーム経由でも入力検査を省かない',async()=>{
  savedAnswer();
  const definition=defaultRestaurantReservationForm();definition.fields.find(field=>field.id==='phone')!.required=true;
  await saveRestaurantReservationForm(db.db,{storeId:'store',accountId:'a1',staffId:'owner',expectedVersion:0,definition});
  const response=await request('/api/liff/restaurant/form-booking',{formId:'form',blockId:'seat-block',submissionKey:'submission-key'});
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({code:'invalid_reservation_answers'});
  expect(db.raw.prepare("SELECT COUNT(*) n FROM rt_reservations WHERE status='confirmed'").get()).toEqual({n:0});
  expect(db.raw.prepare('SELECT COUNT(*) n FROM form_submissions').get()).toEqual({n:1});
 });
 const allergyBlock={id:'allergy-block',kind:'input',type:'checkbox',name:'answer_allergy',label:'アレルギー',fixedField:'allergy',choices:[{id:'a1',label:'卵'},{id:'a2',label:'えび'},{id:'ao',label:'そのほか（自由に書く）',isOther:true}]};
 const requireAllergy=async()=>{const definition=defaultRestaurantReservationForm();definition.fields=definition.fields.map(field=>field.id==='allergy'?{...field,label:'食べられない物',required:true}:field);await saveRestaurantReservationForm(db.db,{storeId:'store',accountId:'a1',staffId:'owner',expectedVersion:0,definition});};
 it('フォームのアレルギーの答えを予約へ渡し、候補に無い物は「そのほか」で残す（店が必須でも確定できる）',async()=>{
  savedAnswer(true,{blocks:[allergyBlock],answers:{answer_allergy:['卵','キウイ']}});
  await requireAllergy();
  const response=await request('/api/liff/restaurant/form-booking',{formId:'form',blockId:'seat-block',submissionKey:'submission-key'});
  expect(response.status,await response.clone().text()).toBe(200);
  const booking=(await read(response)).data;
  expect(booking.allergies).toEqual([{kind:'option',value:'卵'},{kind:'other',value:'キウイ'}]);
  expect(db.raw.prepare('SELECT allergy_note,status FROM rt_reservations WHERE id=?').get(booking.id)).toEqual({allergy_note:'卵、その他：キウイ',status:'confirmed'});
 });
 it('フォームの欄にアレルギーの答えがある時は、終わりの画面の未回答の印を付けても、確定済みの保存内容と比べる',async()=>{
  savedAnswer(true,{blocks:[allergyBlock],answers:{answer_allergy:['卵']}});
  await requireAllergy();
  const body={formId:'form',blockId:'seat-block',submissionKey:'submission-key'};
  expect((await request('/api/liff/restaurant/form-booking',{...body,allergyUnanswered:true})).status).toBe(200);
  db.raw.prepare("UPDATE rt_reservations SET allergy_note='えび',allergies_json=?").run(JSON.stringify([{kind:'option',value:'えび'}]));
  const before=db.raw.prepare('SELECT * FROM rt_reservations').all();
  const again=await request('/api/liff/restaurant/form-booking',{...body,allergyUnanswered:true});
  expect(again.status).toBe(409);
  expect(await again.json()).toMatchObject({error:'request_conflict',bookingCheck:'confirmed',savedAllergies:[{kind:'option',value:'えび'}]});
  expect(db.raw.prepare('SELECT * FROM rt_reservations').all()).toEqual(before);
 });
 it('フォームにアレルギーの欄が無く店が必須の時は、席を押さえたまま選ぶための答えを返し、選んだ物を付けて確定できる',async()=>{
  await database.saveVersionedAccountSetting(db.db,{accountId:'a1',key:'friend.allergy_options_v1',data:['卵','そば'],expectedVersion:0});
  savedAnswer(true);
  await requireAllergy();
  const body={formId:'form',blockId:'seat-block',submissionKey:'submission-key'};
  const need=await request('/api/liff/restaurant/form-booking',body);
  expect(need.status).toBe(400);
  expect(await need.json()).toMatchObject({code:'allergy_required',message:'食べられない物を選んでください',allergyLabel:'食べられない物',allergyOptions:['卵','そば']});
  expect(db.raw.prepare("SELECT status FROM rt_reservations").all()).toEqual([{status:'pending'}]);
  const done=await request('/api/liff/restaurant/form-booking',{...body,allergies:[{kind:'option',value:'そば'}]});
  expect(done.status,await done.clone().text()).toBe(200);
  expect((await read(done)).data.allergies).toEqual([{kind:'option',value:'そば'}]);
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:1});
 });
 it('フォームのアレルギーが未回答で店が必須の時も、選ぶための答えを返す。必須でなければ未回答のまま確定する',async()=>{
  savedAnswer(true,{blocks:[allergyBlock],answers:{answer_allergy:[]}});
  const body={formId:'form',blockId:'seat-block',submissionKey:'submission-key'};
  const plain=await request('/api/liff/restaurant/form-booking',body);
  expect(plain.status).toBe(200);
  // 未回答はお客さまの席予約と同じく空の答え（「なし」にしない）。
  const plainBooking=(await read(plain)).data;
  expect(plainBooking.allergies ?? []).toEqual([]);
  expect(db.raw.prepare('SELECT allergy_note FROM rt_reservations WHERE id=?').get(plainBooking.id)).toEqual({allergy_note:null});
 });
 it('フォームの答えと終わりの画面で選んだ物の両方があれば、合わせて残す',async()=>{
  savedAnswer(true,{blocks:[allergyBlock],answers:{answer_allergy:['卵']}});
  const response=await request('/api/liff/restaurant/form-booking',{formId:'form',blockId:'seat-block',submissionKey:'submission-key',allergies:[{kind:'option',value:'えび'},{kind:'option',value:'卵'}]});
  expect(response.status).toBe(200);
  expect((await read(response)).data.allergies).toEqual([{kind:'option',value:'卵'},{kind:'option',value:'えび'}]);
 });
 it('終わりの画面で選んだ物がフォームの答えと同じ食材なら、表記・種別が違っても1つにする',async()=>{
  savedAnswer(true,{blocks:[allergyBlock],answers:{answer_allergy:['卵']}});
  const response=await request('/api/liff/restaurant/form-booking',{formId:'form',blockId:'seat-block',submissionKey:'submission-key',allergies:[{kind:'other',value:'玉子'}]});
  expect(response.status,await response.clone().text()).toBe(200);
  expect((await read(response)).data.allergies).toEqual([{kind:'option',value:'卵'}]);
 });
 describe('フォームからの予約の送り直し（同じ送信キー）',()=>{
  const body={formId:'form',blockId:'seat-block',submissionKey:'submission-key'};
  const ebi=[{kind:'option',value:'えび'}];
  const VARIANTS=[
   ['同じ答え',ebi],
   ['えび→卵',[{kind:'option',value:'卵'}]],
   ['追加',[{kind:'option',value:'えび'},{kind:'option',value:'卵'}]],
   ['なし混在',[{kind:'option',value:'なし'},{kind:'option',value:'えび'}]],
   ['不正な種別',[{kind:'bad',value:'えび'}]],
  ] as const;
  const setup=async()=>{
   await database.saveVersionedAccountSetting(db.db,{accountId:'a1',key:'friend.allergy_options_v1',data:['卵','そば','えび'],expectedVersion:0});
   savedAnswer(true);
   await requireAllergy();
  };
  const reservation=()=>db.raw.prepare('SELECT status,allergy_note,allergies_json,customer_version FROM rt_reservations').all();
  const answer=()=>db.raw.prepare('SELECT data FROM form_submissions').all();
  // 確定済み：同じ答えだけ受付済みとして通す。違う答えは409で保存済みを返し、混在・不正な種別は400。どれも書き換えない。
  const confirmedExpect:Record<string,[number,Record<string,unknown>]>={
   '同じ答え':[200,{success:true}],
   'えび→卵':[409,{error:'request_conflict',savedAllergies:ebi,savedAllergyNote:'えび',booking:{status:'confirmed'}}],
   '追加':[409,{error:'request_conflict',savedAllergies:ebi,savedAllergyNote:'えび',booking:{status:'confirmed'}}],
   'なし混在':[400,{code:'allergy_none_with_others'}],
   '不正な種別':[400,{code:'invalid_customer_details'}],
  };
  it.each(VARIANTS)('確定済みへ「%s」を送り直す',async(name,allergies)=>{
   await setup();
   expect((await request('/api/liff/restaurant/form-booking',body)).status).toBe(400);
   const first=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
   expect(first.status,await first.clone().text()).toBe(200);
   const before=reservation(),saved=answer();
   expect(before).toMatchObject([{status:'confirmed',allergy_note:'えび'}]);
   const resent=await request('/api/liff/restaurant/form-booking',{...body,allergies});
   const [status,shape]=confirmedExpect[name]!;
   expect([name,resent.status]).toEqual([name,status]);
   expect(await resent.json()).toMatchObject(shape);
   expect(reservation()).toEqual(before);
   expect(answer()).toEqual(saved);
  });
  // 処理途中（席は押さえたが確定していない）：まだ何も保存していないので、正しい形なら今の答えで確定する。混在・不正な種別は400で押さえたまま。
  const pendingExpect:Record<string,[number,string|null]>={
   '同じ答え':[200,'えび'],'えび→卵':[200,'卵'],'追加':[200,'えび、卵'],'なし混在':[400,null],'不正な種別':[400,null],
  };
  it.each(VARIANTS)('処理途中へ「%s」を送る',async(name,allergies)=>{
   await setup();
   expect((await request('/api/liff/restaurant/form-booking',body)).status).toBe(400);
   const before=reservation(),saved=answer();
   expect(before).toMatchObject([{status:'pending',allergy_note:null}]);
   const resent=await request('/api/liff/restaurant/form-booking',{...body,allergies});
   const [status,note]=pendingExpect[name]!;
   expect([name,resent.status,await resent.clone().text()].slice(0,2)).toEqual([name,status]);
   if(status===200)expect(reservation()).toMatchObject([{status:'confirmed',allergy_note:note}]);
   else expect(reservation()).toEqual(before);
   expect(answer()).toEqual(saved);
   expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:1});
  });
  it('途中で取り消された予約とぶつかった時は、受付済みの予約を付けずに返す（画面が予約済みと見せない）',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   // 押さえの期限が切れた予約を、仮押さえを取り直す前に取り消す
   db.raw.exec("UPDATE rt_reservations SET hold_expires_at=datetime('now','-1 minute')");
   const original=reservationForms.readRestaurantCustomerReservationForm;
   // 同じ本人・同じ日時・同じ人数の別の受付済み（依頼が違う）があっても、今回の依頼の予約ではないので付けない
   vi.spyOn(reservationForms,'readRestaurantCustomerReservationForm').mockImplementation(async(...args)=>{db.raw.exec("UPDATE rt_reservations SET status='cancelled'");db.raw.exec("INSERT INTO rt_reservations(id,store_id,source,external_id,customer_name,line_uid,guest_count,starts_at,ends_at,table_id,status,customer_request_id) SELECT 'other_b',store_id,source,'other_b',customer_name,line_uid,guest_count,starts_at,ends_at,NULL,'confirmed','other_request' FROM rt_reservations WHERE id<>'other_b' LIMIT 1");return original(...args);});
   const response=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
   expect(response.status).toBe(409);
   const json=await response.json() as Record<string,unknown>;
   expect(json).toMatchObject({error:'request_conflict',bookingCheck:'cancelled'});
   expect(json).not.toHaveProperty('booking');
   expect(db.raw.prepare("SELECT status FROM rt_reservations WHERE id<>'other_b'").all()).toEqual([{status:'cancelled'}]);
   expect(db.raw.prepare("SELECT status FROM rt_reservations WHERE id='other_b'").get()).toEqual({status:'confirmed'});
  });
  it('受付済みと見た後に取り消された予約とぶつかった時は、読み直して受付済みの予約を付けない',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   expect((await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi})).status).toBe(200);
   const original=reservationForms.readRestaurantCustomerReservationForm;
   vi.spyOn(reservationForms,'readRestaurantCustomerReservationForm').mockImplementation(async(...args)=>{db.raw.exec("UPDATE rt_reservations SET status='cancelled'");db.raw.exec("INSERT INTO rt_reservations(id,store_id,source,external_id,customer_name,line_uid,guest_count,starts_at,ends_at,table_id,status,customer_request_id) SELECT 'other_b',store_id,source,'other_b',customer_name,line_uid,guest_count,starts_at,ends_at,NULL,'confirmed','other_request' FROM rt_reservations WHERE id<>'other_b' LIMIT 1");return original(...args);});
   const response=await request('/api/liff/restaurant/form-booking',{...body,allergies:[{kind:'option',value:'卵'}]});
   expect(response.status).toBe(409);
   const json=await response.json() as Record<string,unknown>;
   expect(json).toMatchObject({error:'request_conflict',bookingCheck:'cancelled'});
   expect(json).not.toHaveProperty('booking');
  });
  it('今回の予約が押さえのまま（受付済みでも取り消しでもない）でぶつかった時は、not_confirmed を付けて予約は付けない',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   db.raw.exec("UPDATE rt_reservations SET hold_expires_at=NULL");
   const response=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
   expect(response.status).toBe(409);
   const json=await response.json() as Record<string,unknown>;
   expect(json).toMatchObject({error:'request_conflict',bookingCheck:'not_confirmed'});
   expect(json).not.toHaveProperty('booking');
   expect(reservation()).toMatchObject([{status:'pending'}]);
  });
  it('ぶつかった後に今回の予約を読み直せなかった時は、受付済みとも取り消しとも言わず「確かめられない」を付ける',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   const original=reservationForms.readRestaurantCustomerReservationForm;
   vi.spyOn(reservationForms,'readRestaurantCustomerReservationForm').mockImplementation(async(...args)=>{
    db.raw.prepare("UPDATE rt_reservations SET status='confirmed',hold_expires_at=NULL,allergy_note='えび',allergies_json=?").run(JSON.stringify(ebi));
    const prepare=db.db.prepare.bind(db.db);
    vi.spyOn(db.db,'prepare').mockImplementation((sql:string)=>{if(sql.startsWith('SELECT *,NULL seat_type FROM rt_reservations WHERE store_id=? AND line_uid=? AND customer_request_id=?'))throw new Error('read failed');return prepare(sql);});
    return original(...args);
   });
   vi.spyOn(console,'error').mockImplementation(()=>{});
   const response=await request('/api/liff/restaurant/form-booking',{...body,allergies:[{kind:'option',value:'卵'}]});
   expect(response.status).toBe(409);
   const json=await response.json() as Record<string,unknown>;
   expect(json).toMatchObject({error:'request_conflict',bookingCheck:'unavailable'});
   expect(json).not.toHaveProperty('booking');
  });
  it('受付済みの予約が取り消された後に同じ回答を送り直すと、取り消し済みの予約をそのまま返す（承認待ちにしない）',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   expect((await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi})).status).toBe(200);
   db.raw.exec("UPDATE rt_reservations SET status='cancelled'");
   const again=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
   expect(again.status).toBe(200);
   expect((await again.json() as {data:{status:string}}).data.status).toBe('cancelled');
   expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:1});
  });
  it('確定の口へ渡す前に受付済みになった予約とぶつかった時は、受付済みの予約と保存済みの内容を付けて返す',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   const original=reservationForms.readRestaurantCustomerReservationForm;
   vi.spyOn(reservationForms,'readRestaurantCustomerReservationForm').mockImplementation(async(...args)=>{db.raw.prepare("UPDATE rt_reservations SET status='confirmed',hold_expires_at=NULL,allergy_note='えび',allergies_json=?").run(JSON.stringify(ebi));return original(...args);});
   const response=await request('/api/liff/restaurant/form-booking',{...body,allergies:[{kind:'option',value:'卵'}]});
   expect(response.status).toBe(409);
   expect(await response.json()).toMatchObject({error:'request_conflict',bookingCheck:'confirmed',savedAllergies:ebi,booking:{status:'confirmed'}});
  });
  it('確定済みでも、一度も答えていない印（allergyUnanswered）を付けた再試行だけは比べずに受付済みとして通す',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   expect((await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi})).status).toBe(200);
   const before=reservation();
   const again=await request('/api/liff/restaurant/form-booking',{...body,allergyUnanswered:true});
   expect(again.status).toBe(200);
   expect(reservation()).toEqual(before);
  });
  it('確定済みに、印も品目も無い送信は「答えなし」として比べ、保存済みと違えば変更は届いていないと返す',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   expect((await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi})).status).toBe(200);
   const before=reservation(),saved=answer();
   const again=await request('/api/liff/restaurant/form-booking',body);
   expect(again.status).toBe(409);
   expect(await again.json()).toMatchObject({error:'request_conflict',bookingCheck:'confirmed',savedAllergies:ebi,savedAllergyNote:'えび',booking:{status:'confirmed'}});
   expect(reservation()).toEqual(before);
   expect(answer()).toEqual(saved);
  });
  it.each([
   ['印と品目の両方',{allergyUnanswered:true,allergies:ebi}],
   ['印の値が true でない',{allergyUnanswered:'yes'}],
   ['印が false',{allergyUnanswered:false}],
  ])('終わりの画面のアレルギーの送り方が矛盾する（%s）時は、何も書かずに断る',async(_label,extra)=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   const before=reservation();
   const response=await request('/api/liff/restaurant/form-booking',{...body,...extra});
   expect(response.status).toBe(400);
   expect(await response.json()).toMatchObject({code:'invalid_form_booking'});
   expect(reservation()).toEqual(before);
  });
  describe('同じ鍵の同時の仮押さえ（後から来た方が席の重なりで断られた）',()=>{
   // 先に来た送信が同じ鍵の予約を作った直後に、後から来た送信の仮押さえが断られた形を作る。
   const raceHold=(after:()=>void=()=>{})=>{
    const real=restaurantCustomerBooking.request.bind(restaurantCustomerBooking);
    vi.spyOn(restaurantCustomerBooking,'request').mockImplementation((async(input:RequestInfo|URL,init?:RequestInit,env?:unknown)=>{
     const response=await real(input as never,init as never,env as never);
     if(new URL(String(input)).pathname!=='/api/liff/restaurant/holds')return response;
     after();
     return new Response(JSON.stringify({success:false,error:'slot_conflict'}),{status:409,headers:{'Content-Type':'application/json'}});
    }) as never);
   };
   it('自分の予約が押さえ中なら、満席と言わず処理中の印を付ける。同じ組で送り直すと受付済みになる',async()=>{
    await setup();
    raceHold();
    const first=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
    expect(first.status).toBe(409);
    expect(await first.json()).toMatchObject({error:'slot_conflict',bookingCheck:'processing'});
    vi.restoreAllMocks();
    const again=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
    expect(again.status).toBe(200);
    expect(reservation()).toMatchObject([{status:'confirmed',allergy_note:'えび'}]);
    expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:1});
   });
   it('自分の予約がもう受付済みでも、処理中の印（送り直すと保存済みと比べる）',async()=>{
    await setup();
    raceHold(()=>{db.raw.prepare("UPDATE rt_reservations SET status='confirmed',hold_expires_at=NULL,allergy_note='えび',allergies_json=?").run(JSON.stringify(ebi));});
    const first=await request('/api/liff/restaurant/form-booking',{...body,allergies:[{kind:'option',value:'卵'}]});
    expect(await first.json()).toMatchObject({error:'slot_conflict',bookingCheck:'processing'});
    vi.restoreAllMocks();
    const again=await request('/api/liff/restaurant/form-booking',{...body,allergies:[{kind:'option',value:'卵'}]});
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({error:'request_conflict',bookingCheck:'confirmed',savedAllergies:ebi});
   });
   it('自分の予約が取り消し済みなら、取り消しの印',async()=>{
    await setup();
    raceHold(()=>{db.raw.exec("UPDATE rt_reservations SET status='cancelled'");});
    const first=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
    expect(await first.json()).toMatchObject({error:'slot_conflict',bookingCheck:'cancelled'});
   });
   it('自分の予約が押さえの期限切れなら、本当に埋まった時と同じく印を付けない',async()=>{
    await setup();
    raceHold(()=>{db.raw.exec("UPDATE rt_reservations SET hold_expires_at=datetime('now','-1 minute')");});
    const first=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
    const json=await first.json() as Record<string,unknown>;
    expect(json).toMatchObject({error:'slot_conflict'});
    expect(json).not.toHaveProperty('bookingCheck');
   });
   it('同じ鍵の予約が無い（本当に埋まった）時は、印を付けずに満席のまま返す',async()=>{
    await setup();
    vi.spyOn(restaurantCustomerBooking,'request').mockImplementation((async()=>new Response(JSON.stringify({success:false,error:'slot_conflict'}),{status:409,headers:{'Content-Type':'application/json'}})) as never);
    const first=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
    expect(first.status).toBe(409);
    const json=await first.json() as Record<string,unknown>;
    expect(json).toMatchObject({error:'slot_conflict'});
    expect(json).not.toHaveProperty('bookingCheck');
   });
  });
 });
 it('100文字を超えるフォームの答えは切らずに断る',async()=>{
  savedAnswer(true,{blocks:[{...allergyBlock,type:'text',choices:undefined}],answers:{answer_allergy:'あ'.repeat(101)}});
  const response=await request('/api/liff/restaurant/form-booking',{formId:'form',blockId:'seat-block',submissionKey:'submission-key'});
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({code:'invalid_reservation_answers',message:'アレルギーは1つ100文字以内で書いてください'});
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:0});
 });
 it('版の数字が同じでも、確定の読取後に店の設定が変われば回答からの確定を戻す',async()=>{
  savedAnswer(true);
  await saveRestaurantReservationForm(db.db,{storeId:'store',accountId:'a1',staffId:'owner',expectedVersion:0,definition:defaultRestaurantReservationForm()});
  const original=reservationForms.readRestaurantCustomerReservationForm;
  let reads=0;
  vi.spyOn(reservationForms,'readRestaurantCustomerReservationForm').mockImplementation(async(...args)=>{
    const snapshot=await original(...args);
    if(++reads===2)db.raw.exec("UPDATE account_settings SET value=json_set(value,'$.data.title','別の題名') WHERE key='restaurant.reservation_form:store' AND line_account_id='a1'");
    return snapshot;
  });
  const response=await request('/api/liff/restaurant/form-booking',{formId:'form',blockId:'seat-block',submissionKey:'submission-key'});
  expect(reads).toBe(2);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({error:'reservation_form_changed'});
  expect(db.raw.prepare("SELECT COUNT(*) n FROM rt_reservations WHERE status='confirmed'").get()).toEqual({n:0});
 });
 it('保存済みフォームの公開版から既存台帳へ予約。同時再試行で回答と予約を増やさず下書き変更を使わない',async()=>{
  savedAnswer();
  db.raw.exec("UPDATE forms SET layout='{}' WHERE id='form'");
  const body={formId:'form',blockId:'seat-block',submissionKey:'submission-key'};
  const first=await request('/api/liff/restaurant/form-booking',body);expect(first.status).toBe(200);
  const again=await request('/api/liff/restaurant/form-booking',body);expect(again.status).toBe(200);
  expect((await read(first)).data.id).toBe((await read(again)).data.id);
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:1});expect(db.raw.prepare('SELECT COUNT(*) n FROM form_submissions').get()).toEqual({n:1});
  expect((await request('/api/liff/restaurant/form-booking',body,'two')).status).toBe(404);
  expect((await request('/api/liff/restaurant/form-booking',{...body,blockId:'other'})).status).toBe(400);
  expect(mocks.send).toHaveBeenCalledTimes(1);
 });
 it('フォームの回答は残し、満席失敗後に同じキーで席を確保し直せる',async()=>{
  savedAnswer();db.raw.exec("UPDATE rt_tables SET is_active=0");
  const body={formId:'form',blockId:'seat-block',submissionKey:'submission-key'};
  expect((await request('/api/liff/restaurant/form-booking',body)).status).toBe(409);
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:0});
  db.raw.exec("UPDATE rt_tables SET is_active=1");
  expect((await request('/api/liff/restaurant/form-booking',body)).status).toBe(200);
  expect(db.raw.prepare('SELECT COUNT(*) n FROM form_submissions').get()).toEqual({n:1});
 });
 it('回答保存後の期限切れholdを同じ予約で取り直し、取消済みの回答再試行では再予約しない',async()=>{
  savedAnswer();
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('answer:seat-block'));
  const requestId='form_'+Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
  const initial=await read(await hold(requestId));
  db.raw.prepare("UPDATE rt_reservations SET hold_expires_at=datetime('now','-1 minute') WHERE id=?").run(initial.data.id);
  const body={formId:'form',blockId:'seat-block',submissionKey:'submission-key'};
  const retried=await request('/api/liff/restaurant/form-booking',body);expect(retried.status).toBe(200);
  const confirmed=(await read(retried)).data;
  expect(confirmed.id).toBe(initial.data.id);expect(confirmed.status).toBe('confirmed');
  expect((await request(`/api/liff/restaurant/reservations/${confirmed.id}/cancel`,{expectedVersion:confirmed.version})).status).toBe(200);
  expect((await read(await request('/api/liff/restaurant/form-booking',body))).data.status).toBe('cancelled');
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:1});
  expect((await request('/api/liff/restaurant/form-booking',{})).status).toBe(400);
 });
 it('紹介先の再認証後に確定と受諾を同時保存。途中失敗を戻し、再試行も通知を増やさない',async()=>{
  referralSetup();
  const offer=await (await request('/api/liff/restaurant/referrals',{storeId:'store',targetStoreId:'other',date:'2027-10-01',startsAt:start,guestCount:2})).json() as {data:{bookingUrl:string}};
  const referralId=new URL(offer.data.bookingUrl).searchParams.get('referralId')!;
  db.raw.exec("INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES('target-friend','a2','Utarget','本人')");
  const target=(path:string,body:unknown)=>app().request(path+'?liffId=liff2',{method:'POST',headers:{Authorization:'Bearer target','Content-Type':'application/json'},body:JSON.stringify(body)});
  const held=await read(await target('/api/liff/restaurant/holds',{storeId:'other',startsAt:start,guestCount:2,requestId:'target_request'}));
  db.raw.exec("CREATE TRIGGER referral_write_failure BEFORE UPDATE ON rt_reservation_referrals BEGIN SELECT RAISE(ABORT,'fixture_failure'); END");
  const body={expectedVersion:held.data.version,referralId};
  expect((await target(`/api/liff/restaurant/reservations/${held.data.id}/confirm`,body)).status).toBe(500);
  expect(db.raw.prepare('SELECT status FROM rt_reservations WHERE id=?').get(held.data.id)).toEqual({status:'pending'});
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_customer_notice_outbox').get()).toEqual({n:0});
  db.raw.exec('DROP TRIGGER referral_write_failure');
  expect((await target(`/api/liff/restaurant/reservations/${held.data.id}/confirm`,body)).status).toBe(200);
  expect((await target(`/api/liff/restaurant/reservations/${held.data.id}/confirm`,body)).status).toBe(200);
  expect(db.raw.prepare('SELECT accepted_at FROM rt_reservation_referrals WHERE id=?').get(referralId)).toEqual({accepted_at:expect.any(String)});
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_customer_notice_outbox').get()).toEqual({n:0});
  expect(db.raw.prepare("SELECT COUNT(*) n FROM workflow_steps WHERE process_kind='booking_line_delivery' AND subject_id LIKE 'restaurant-confirmation:%'").get()).toEqual({n:1});
 });
});

it('全角・区切りを数字だけで保存し、旧行は読み取り時だけ整える', async () => {
  const input={storeId:'store',startsAt:start,guestCount:2,requestId:'normalized-phone',customerPhone:'　０９０－００００－５６７８ '};
  const held=await read(await request('/api/liff/restaurant/holds',input));
  expect(held.data.customerPhone).toBe('09000005678');
  expect(db.raw.prepare('SELECT customer_phone FROM rt_reservations WHERE id=?').get(held.data.id)).toEqual({customer_phone:'09000005678'});
  db.raw.prepare('UPDATE rt_reservations SET customer_phone=? WHERE id=?').run('０９０－００００－５６７８',held.data.id);
  const history=await (await request('/api/liff/restaurant/reservations?storeId=store')).json() as {data:Array<{customerPhone:string|null}>};
  expect(history.data[0].customerPhone).toBe('09000005678');
  expect((await request('/api/liff/restaurant/holds',{...input,customerPhone:'090 0000 5678'})).status).toBe(200);
  expect(db.raw.prepare('SELECT customer_phone FROM rt_reservations WHERE id=?').get(held.data.id)).toEqual({customer_phone:'０９０－００００－５６７８'});
});

describe('専用の予約フォームの設定と確定',()=>{
 const settings=async(requiredPhone=false)=>{
  const definition=defaultRestaurantReservationForm();
  definition.title='お席の受付';definition.completionMessage='お席を受け付けました。';
  definition.fields=definition.fields.map(field=>field.id==='phone'?{...field,required:requiredPhone}:field);
  await saveRestaurantReservationForm(db.db,{storeId:'store',accountId:'a1',staffId:'owner',expectedVersion:0,definition});
  return definition;
 };
 it('予約リンクは同じ店の設定を読み、別アカウントには見せない',async()=>{
  db.raw.exec("INSERT INTO rt_reservation_links(store_id,token) VALUES('store','form-link')");
  const definition=await settings();
  const link=await request('/api/liff/restaurant/link/form-link');
  expect(link.status).toBe(200);expect(await link.json()).toMatchObject({data:{id:'store',reservationForm:{version:1,definition}}});
 });
 it('入力の検査後にフォームが変わると確定と通知を両方戻す',async()=>{
  await settings();const {data:h}=await read(await hold());
  const batch=db.db.batch.bind(db.db);
  vi.spyOn(db.db,'batch').mockImplementationOnce(async statements=>{
   db.raw.exec("UPDATE account_settings SET value=json_set(value,'$.version',2) WHERE key='restaurant.reservation_form:store'");
   return batch(statements);
  });
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:h.version,expectedFormVersion:1});
  expect(response.status).toBe(409);expect(await response.json()).toMatchObject({error:'reservation_form_changed'});
  expect(db.raw.prepare('SELECT status FROM rt_reservations WHERE id=?').get(h.id)).toEqual({status:'pending'});
  expect(db.raw.prepare('SELECT count(*) n FROM rt_customer_notice_outbox WHERE reservation_id=?').get(h.id)).toEqual({n:0});
 });
 it('店が記録したアレルギーを空の入力で消さず、追加の申告も残す',async()=>{
  await settings();const {data:h}=await read(await hold());
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?, allergies_json=? WHERE id=?').run('卵', JSON.stringify([{kind:'option',value:'卵'}]), h.id);
  const current=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as {customer_version:number};
  const confirmed=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:current.customer_version,expectedFormVersion:1,allergyNote:'キウイ'});
  expect(confirmed.status).toBe(200);
  const saved=db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(h.id) as {allergy_note:string;allergies_json:string};
  expect(saved.allergy_note).toBe('卵、その他：キウイ');
  expect(JSON.parse(saved.allergies_json)).toEqual([{kind:'option',value:'卵'},{kind:'other',value:'キウイ'}]);
 });
 it('確定時の空の入力で店のアレルギーを消さない',async()=>{
  await settings();const {data:h}=await read(await hold());
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?, allergies_json=? WHERE id=?').run('卵', JSON.stringify([{kind:'option',value:'卵'}]), h.id);
  const current=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as {customer_version:number};
  const confirmed=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:current.customer_version,expectedFormVersion:1,allergyNote:null});
  expect(confirmed.status).toBe(200);
  expect(db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({allergy_note:'卵',allergies_json:JSON.stringify([{kind:'option',value:'卵'}])});
 });
 it('店の記録が長くても、お客さまの空の入力で確定できる',async()=>{
  await settings();const {data:h}=await read(await hold());
  const entries=[{kind:'other',value:'あ'.repeat(100)},{kind:'other',value:'い'.repeat(100)},{kind:'other',value:'う'.repeat(100)}];
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?, allergies_json=? WHERE id=?').run(entries.map(item=>'その他：'+item.value).join('、'), JSON.stringify(entries), h.id);
  const current=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as {customer_version:number};
  const confirmed=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:current.customer_version,expectedFormVersion:1,allergyNote:null});
  expect(confirmed.status).toBe(200);
  expect(JSON.parse((db.raw.prepare('SELECT allergies_json FROM rt_reservations WHERE id=?').get(h.id) as {allergies_json:string}).allergies_json)).toEqual(entries);
 });
 it.each([null,'キウイ'])('古い自由記述を確定時に失わない（入力=%s）',async(input)=>{
  await settings();const {data:h}=await read(await hold());
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=? WHERE id=?').run('えび、調味料', h.id);
  const current=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as {customer_version:number};
  const confirmed=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:current.customer_version,expectedFormVersion:1,allergyNote:input});
  expect(confirmed.status).toBe(200);
  const saved=db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(h.id) as {allergy_note:string;allergies_json:string|null};
  if(input){
   expect(saved.allergy_note).toBe('その他：えび、調味料、その他：キウイ');
   expect(JSON.parse(saved.allergies_json!)).toEqual([{kind:'other',value:'えび、調味料'},{kind:'other',value:'キウイ'}]);
  }else{expect(saved.allergy_note).toBe('えび、調味料');expect(saved.allergies_json).toBeNull()}
 });
 it('旧自由記述がある席予約へ候補を追加しても旧記録を保つ',async()=>{
  await settings();const {data:h}=await read(await hold());
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=? WHERE id=?').run('えび、調味料', h.id);
  const current=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as {customer_version:number};
  const confirmed=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:current.customer_version,expectedFormVersion:1,allergies:[{kind:'option',value:'卵'}]});
  expect(confirmed.status).toBe(200);
  expect((await read(confirmed)).data.allergies).toEqual([{kind:'other',value:'えび、調味料'},{kind:'option',value:'卵'}]);
 });
 it('必須の電話はAPIでも検証し、名前とアレルギーを同じ予約の確定と一緒に保存する',async()=>{
  await settings(true);const {data:h}=await read(await hold());
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  expect((await request(url,{expectedVersion:h.version})).status).toBe(409);
  expect((await request(url,{expectedVersion:h.version,expectedFormVersion:1})).status).toBe(400);
  const details={expectedVersion:h.version,expectedFormVersion:1,customerName:'予約した方',customerPhone:'09000005678',allergyNote:'乳製品',note:'窓側希望'};
  const confirmed=await request(url,details);expect(confirmed.status).toBe(200);
  expect((await read(confirmed)).data).toMatchObject({customerName:'予約した方',allergyNote:'乳製品'});
  const saved=db.raw.prepare('SELECT customer_name,allergy_note,dining_snapshot_json FROM rt_reservations WHERE id=?').get(h.id) as {customer_name:string;allergy_note:string;dining_snapshot_json:string};
  expect(saved.customer_name).toBe('予約した方');expect(saved.allergy_note).toBe('乳製品');expect(JSON.parse(saved.dining_snapshot_json).allergy).toBe('乳製品');
  expect((await request(url,details)).status).toBe(200);
  expect((await request(url,{...details,allergyNote:'卵'})).status).toBe(409);
  expect(db.raw.prepare('SELECT count(*) n FROM rt_customer_notice_outbox WHERE reservation_id=?').get(h.id)).toEqual({n:0});
  expect(db.raw.prepare("SELECT COUNT(*) n FROM workflow_steps WHERE process_kind='booking_line_delivery' AND subject_id LIKE 'restaurant-confirmation:%'").get()).toEqual({n:1});
 });
 it('確定時に生年月日を友だちの基本情報へ保存し、他の友だちには影響しない',async()=>{
  await settings();const {data:h}=await read(await hold('birthday_save_1'));
  const confirmed=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:h.version,expectedFormVersion:1,customerName:'誕生日の方',customerBirthday:'1990-04-12'});
  expect(confirmed.status).toBe(200);
  expect(db.raw.prepare("SELECT value FROM friend_field_values WHERE friend_id='f1' AND field_id='fixed-birthday'").get()).toEqual({value:'1990-04-12'});
  expect(db.raw.prepare("SELECT count(*) n FROM friend_field_values WHERE friend_id='f2' AND field_id='fixed-birthday'").get()).toEqual({n:0});
 });
 it('任意の生年月日が空欄や未指定でも予約を確定でき、空の値は書き込まない',async()=>{
  await settings();
  const {data:h1}=await read(await hold('birthday_empty_1'));
  expect((await request(`/api/liff/restaurant/reservations/${h1.id}/confirm`,{expectedVersion:h1.version,expectedFormVersion:1,customerBirthday:''})).status).toBe(200);
  expect(db.raw.prepare("SELECT count(*) n FROM friend_field_values WHERE friend_id='f1' AND field_id='fixed-birthday'").get()).toEqual({n:0});
  const {data:h2}=await read(await hold('birthday_empty_2','two'));
  expect((await request(`/api/liff/restaurant/reservations/${h2.id}/confirm`,{expectedVersion:h2.version,expectedFormVersion:1},'two')).status).toBe(200);
  expect(db.raw.prepare("SELECT count(*) n FROM friend_field_values WHERE friend_id='f2' AND field_id='fixed-birthday'").get()).toEqual({n:0});
 });
 it('既に生年月日が登録されている友だちは予約時の入力や空欄で既存の生年月日を上書きしない',async()=>{
  await settings();
  db.raw.exec("INSERT INTO friend_field_values(friend_id,field_id,value,updated_by,updated_at,source_type,source_id) VALUES('f1','fixed-birthday','1985-08-20','manual','2026-10-01 10:00:00',NULL,NULL)");
  const {data:h}=await read(await hold('birthday_keep_existing'));
  const confirmed=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:h.version,expectedFormVersion:1,customerBirthday:'1995-12-01'});
  expect(confirmed.status).toBe(200);
  expect(db.raw.prepare("SELECT value,updated_by FROM friend_field_values WHERE friend_id='f1' AND field_id='fixed-birthday'").get()).toEqual({value:'1985-08-20',updated_by:'manual'});
 });
 it.each(['2099-01-01','2026-02-30','2000/01/01','not-a-date'])('未来日や暦にない不正な生年月日（%s）は断り、予約も基本情報も変更しない',async(badDate)=>{
  await settings();const {data:h}=await read(await hold(`birthday_bad_${badDate.replace(/\W/g,'_')}`));
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:h.version,expectedFormVersion:1,customerBirthday:badDate});
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({code:'invalid_reservation_answers',message:'生年月日は過去の存在する日付で入力してください'});
  expect(db.raw.prepare('SELECT status FROM rt_reservations WHERE id=?').get(h.id)).toEqual({status:'pending'});
  expect(db.raw.prepare("SELECT count(*) n FROM friend_field_values WHERE friend_id='f1' AND field_id='fixed-birthday'").get()).toEqual({n:0});
  expect(db.raw.prepare('SELECT count(*) n FROM rt_customer_notice_outbox WHERE reservation_id=?').get(h.id)).toEqual({n:0});
 });
 it('生年月日を必須に設定した店では空欄を断り、版ずれ時は生年月日だけ部分保存しない',async()=>{
  const definition=defaultRestaurantReservationForm();
  definition.fields=definition.fields.map(field=>field.id==='birthday'?{...field,required:true}:field);
  await saveRestaurantReservationForm(db.db,{storeId:'store',accountId:'a1',staffId:'owner',expectedVersion:0,definition});
  const {data:h}=await read(await hold('birthday_required_1'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  const missing=await request(url,{expectedVersion:h.version,expectedFormVersion:1,customerBirthday:''});
  expect(missing.status).toBe(400);
  expect(await missing.json()).toMatchObject({code:'invalid_reservation_answers',message:'生年月日を入れてください'});
  const conflict=await request(url,{expectedVersion:h.version+1,expectedFormVersion:1,customerBirthday:'1992-06-15'});
  expect(conflict.status).toBe(409);
  expect(db.raw.prepare("SELECT count(*) n FROM friend_field_values WHERE friend_id='f1' AND field_id='fixed-birthday'").get()).toEqual({n:0});
  const ok=await request(url,{expectedVersion:h.version,expectedFormVersion:1,customerBirthday:'1992-06-15'});
  expect(ok.status).toBe(200);
  expect(db.raw.prepare("SELECT value FROM friend_field_values WHERE friend_id='f1' AND field_id='fixed-birthday'").get()).toEqual({value:'1992-06-15'});
 });
});

for(const broken of ['{broken',JSON.stringify({version:3,data:{fields:[]}})])it('保存済みフォームが壊れても必須3項目で予約を受け、版が変われば通知も確定も残さない',async()=>{
 const warn=vi.spyOn(logger,'warn').mockImplementation(()=>{});
 try{
  await saveRestaurantReservationForm(db.db,{storeId:'store',accountId:'a1',staffId:'owner',expectedVersion:0,definition:defaultRestaurantReservationForm()});
  db.raw.prepare("UPDATE account_settings SET value=? WHERE key='restaurant.reservation_form:store'").run(broken);
  db.raw.exec("INSERT INTO rt_reservation_links(store_id,token) VALUES('store','recovery-link')");
  const link=await request('/api/liff/restaurant/link/recovery-link');expect(link.status).toBe(200);
  const form=(await link.json() as {data:{reservationForm:{version:number;definition:{fields:{id:string;enabled:boolean}[]}}}}).data.reservationForm;
  expect(form.version).toBe(-1);expect(form.definition.fields.filter(field=>field.enabled).map(field=>field.id)).toEqual(['name','dateTime','guestCount']);
  const {data:h}=await read(await hold());const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  expect((await request(url,{expectedVersion:h.version,expectedFormVersion:0})).status).toBe(409);
  const batch=db.db.batch.bind(db.db);
  vi.spyOn(db.db,'batch').mockImplementationOnce(async statements=>{
   db.raw.prepare("UPDATE account_settings SET value=? WHERE key='restaurant.reservation_form:store'").run(JSON.stringify({version:4,data:defaultRestaurantReservationForm()}));return batch(statements);
  });
  expect((await request(url,{expectedVersion:h.version,expectedFormVersion:-1})).status).toBe(409);
  expect(db.raw.prepare('SELECT status FROM rt_reservations WHERE id=?').get(h.id)).toEqual({status:'pending'});
  expect(db.raw.prepare('SELECT count(*) n FROM rt_customer_notice_outbox').get()).toEqual({n:0});
  db.raw.prepare("UPDATE account_settings SET value=? WHERE key='restaurant.reservation_form:store'").run(broken);
  expect((await request(url,{expectedVersion:h.version,expectedFormVersion:-1,customerName:'本人'})).status).toBe(200);
  expect(db.raw.prepare('SELECT count(*) n FROM rt_customer_notice_outbox').get()).toEqual({n:0});
  expect(db.raw.prepare("SELECT COUNT(*) n FROM workflow_steps WHERE process_kind='booking_line_delivery' AND subject_id LIKE 'restaurant-confirmation:%'").get()).toEqual({n:1});
  expect(warn).toHaveBeenCalledWith('restaurant_reservation_form_recovery');
 }finally{warn.mockRestore();}
});

// 読み直しを1回する決まりに合わせ、古い営業時間で作らないことを
// 「版だけ変わった→読み直して新しい営業時間で成立」「その時刻を閉じた→読み直しても作らない」の2つで守る。
it.each([
 ['営業時間の版だけ変わった（内容は同じ）→ 読み直して成立',"UPDATE rt_opening_hours_settings SET version=version+1 WHERE store_id='store'",201,1],
 ['その時刻を閉じた → 読み直しても仮押さえを作らない',`UPDATE rt_opening_hours_settings SET version=version+1,hours_json='${JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'14:00',closesAt:'16:00'}]})))}' WHERE store_id='store'`,409,0],
] as const)('styles §6-3: 営業時間が予約直前に変わったら古い営業時間で作らない：%s',async(_label,sql,status,n)=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-09-30T00:00:00Z'));
 const {useSqliteClock}=await import('../test-utils/sqlite-clock.js');useSqliteClock(db.raw,()=>new Date());
 const prepare=db.db.prepare.bind(db.db);let changed=false;
 const spy=vi.spyOn(db.db,'prepare').mockImplementation(sql2=>{
  if(!changed&&sql2.includes('INSERT INTO rt_reservations(id,store_id,source')){changed=true;db.raw.exec(sql);}
  return prepare(sql2);
 });
 try{const r=await hold('hours_race');expect(changed).toBe(true);expect(r.status).toBe(status);expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n});}
 finally{spy.mockRestore();vi.useRealTimers();}
});
it('styles §6-3: 空席確認後に別の人が両方の卓を取ったら確保しない',async()=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-09-30T00:00:00Z'));
 const {useSqliteClock}=await import('../test-utils/sqlite-clock.js');useSqliteClock(db.raw,()=>new Date());
 try{
  const store={id:'store',name:'店',timezone:'Asia/Tokyo',line_account_id:'a1',tenant_id:'t1'};
  expect((await customerAvailability(db.db,store,'2027-10-01',2))!.data.slots.some(s=>s.available)).toBe(true);
  db.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('f3','Uthree','a1','三人目')");
  expect((await hold('first_seat','two')).status).toBe(201);expect((await hold('second_seat','three')).status).toBe(201);
  const last=await hold('third_seat','one');expect(last.status).toBe(409);expect(await last.json()).toMatchObject({error:'slot_conflict'});
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:2});
 }finally{vi.useRealTimers();}
});
it('styles §6-3: 空席確認後にLINE枠を停止したら新規の仮押さえを拒否する',async()=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-09-30T00:00:00Z'));
 const {useSqliteClock}=await import('../test-utils/sqlite-clock.js');useSqliteClock(db.raw,()=>new Date());
 try{
  const store={id:'store',name:'店',timezone:'Asia/Tokyo',line_account_id:'a1',tenant_id:'t1'};
  expect((await customerAvailability(db.db,store,'2027-10-01',2))!.data.slots.some(s=>s.available)).toBe(true);
  db.raw.exec("INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,line_capacity) VALUES('slot','store','2027-10-01T03:00:00Z',8,0)");
  expect((await hold('closed_line')).status).toBe(409);
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:0});
 }finally{vi.useRealTimers();}
});

it('営業日のLINE配分を実枠なしで表示・仮押さえ・確定へ適用する', async () => {
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date('2027-09-30T00:00:00Z'));
  const {useSqliteClock}=await import('../test-utils/sqlite-clock.js');
  useSqliteClock(db.raw,()=>new Date());
  const allocation = {otaCapacity:1,lineCapacity:2,walkInCapacity:1};
  try {
    expect(await saveInventoryAllocation(db.db,'store','staff',0,{scope:'standard',allocation})).toEqual({version:1});
    const slot = async () => (await (await request('/api/liff/restaurant/availability?storeId=store&date=2027-10-01&guestCount=2')).json() as {
      data:{slots:Array<{startsAt:string;available:boolean}>}
    }).data.slots.find(candidate => candidate.startsAt === start);
    expect(await slot()).toMatchObject({available:true});
    const first = await hold('standard-first');
    expect(first.status).toBe(201);
    expect(await slot()).toMatchObject({available:false});
    expect((await hold('standard-second','two')).status).toBe(409);
    const saved = (await read(first)).data;
    expect(await saveInventoryAllocation(db.db,'store','staff',1,{scope:'standard',allocation:{...allocation,lineCapacity:0}})).toEqual({version:2});
    expect((await request(`/api/liff/restaurant/reservations/${saved.id}/confirm`,{expectedVersion:saved.version})).status).toBe(409);
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM rt_inventory_slots').get()).toEqual({n:0});
  } finally { vi.useRealTimers(); }
});

it('空き卓が複数でも、共通のLINE席数を同時の仮押さえで超えない', async () => {
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date('2027-09-30T00:00:00Z'));
  const {useSqliteClock}=await import('../test-utils/sqlite-clock.js');
  useSqliteClock(db.raw,()=>new Date());
  try {
    expect(await saveInventoryAllocation(db.db,'store','staff',0,{
      scope:'standard',allocation:{otaCapacity:0,lineCapacity:2,walkInCapacity:0},
    })).toEqual({version:1});
    const responses = await Promise.all([hold('same-slot-first'), hold('same-slot-second','two')]);
    expect(responses.map(response => response.status).sort()).toEqual([201,409]);
    expect(db.raw.prepare('SELECT SUM(guest_count) AS seats FROM rt_reservations').get()).toEqual({seats:2});
  } finally { vi.useRealTimers(); }
});
it.each([true,false])('飲食店: 満席表示=%sで満席の時刻を返す・隠す',async showFullSlots=>{
 db.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look','a1','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',showFullSlots}}));
 db.raw.exec("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,table_id) VALUES('busy1','store','phone','満席',2,'2027-10-01T00:00:00Z','2027-10-01T12:00:00Z','confirmed','table1'),('busy2','store','phone','満席',4,'2027-10-01T00:00:00Z','2027-10-01T12:00:00Z','confirmed','table2')");
 const body=await(await request('/api/liff/restaurant/availability?storeId=store&date=2027-10-01&guestCount=2')).json() as {data:{slots:Array<{available:boolean}>,unavailableReason?:string}};
 expect(body.data.slots.some(s=>!s.available)).toBe(showFullSlots);
 if(!showFullSlots)expect(body.data.unavailableReason).not.toBe('full');
});

it('別アカウントの満席非表示をこの店へ適用しない',async()=>{
 db.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look-other','a2','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',showFullSlots:false}}));
 db.raw.exec('UPDATE rt_tables SET is_active=0');
 const result=await(await request('/api/liff/restaurant/availability?storeId=store&date=2027-10-01&guestCount=2')).json() as {data:RestaurantCustomerAvailability};
 expect(result.data.unavailableReason).toBe('full');
});

it('LINEの日時変更で友だち由来の注意を消さず、取消では写しを一切変えない',async()=>{
 db.raw.exec(`INSERT INTO friend_field_values(friend_id,field_id,value) VALUES('f1','fixed-allergy','["えび"]')`);
 const held=await read(await hold('review_snapshot'));const confirmed=await read(await request(`/api/liff/restaurant/reservations/${held.data.id}/confirm`,{expectedVersion:held.data.version}));
 const snapshot=()=> (db.raw.prepare('SELECT dining_snapshot_json FROM rt_reservations WHERE id=?').get(held.data.id) as {dining_snapshot_json:string}).dining_snapshot_json;
 expect(JSON.parse(snapshot()).allergy).toBe('["えび"]');
 const moved=await request(`/api/liff/restaurant/reservations/${held.data.id}/reschedule`,{expectedVersion:confirmed.data.version,startsAt:'2027-10-02T03:00:00.000Z',guestCount:2});expect(moved.status).toBe(200);
 expect(await moved.json()).toMatchObject({data:{allergyState:'present'}});expect(JSON.parse(snapshot()).allergy).toBe('["えび"]');
 const before=snapshot();const version=(db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(held.data.id) as {customer_version:number}).customer_version;
 const cancelled=await request(`/api/liff/restaurant/reservations/${held.data.id}/cancel`,{expectedVersion:version});expect(cancelled.status).toBe(200);expect(snapshot()).toBe(before);
});
it('LINEの取消だけでは写しの取得時刻・コース注意を変更しない',async()=>{
 const held=await read(await hold('review_cancel'));const confirmed=await read(await request(`/api/liff/restaurant/reservations/${held.data.id}/confirm`,{expectedVersion:held.data.version}));
 const before=JSON.stringify({allergy:'えび',courseAllergens:['卵'],capturedAt:'2000-01-01'});db.raw.prepare('UPDATE rt_reservations SET dining_snapshot_json=? WHERE id=?').run(before,held.data.id);
 const cancelled=await request(`/api/liff/restaurant/reservations/${held.data.id}/cancel`,{expectedVersion:confirmed.data.version});expect(cancelled.status).toBe(200);
 expect((db.raw.prepare('SELECT dining_snapshot_json FROM rt_reservations WHERE id=?').get(held.data.id) as {dining_snapshot_json:string}).dining_snapshot_json).toBe(before);
});

// 空きを読み終えてから予約のINSERTを組み立てるまでの間に変更を入れ、書込み直前の照合を確かめる。
describe('空きを読んだ後の変更と、1回だけの読み直し', () => {
  /** 予約の INSERT を組み立てる直前に change を流す。times 回まで（読み直しの2回目にも入れるなら 2）。 */
  function interveneBeforeInsert(change: () => void, times = 1) {
    const prepare = db.db.prepare.bind(db.db);
    let count = 0;
    const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      if (count < times && sql.includes('INSERT INTO rt_reservations(id,store_id,source')) { count++; change(); }
      return prepare(sql);
    });
    return { spy, count: () => count };
  }
  const rows = () => (db.raw.prepare("SELECT count(*) n FROM rt_reservations WHERE source='line'").get() as { n: number }).n;
  // 10日後の店の 12:00（受付締切30日なら選べない日）
  const soon = `${new Date(Date.now() + 10 * 86_400_000 + 9 * 3_600_000).toISOString().slice(0, 10)}T03:00:00.000Z`;
  const holdAt = (startsAt: string, requestId: string) => request('/api/liff/restaurant/holds', { storeId: 'store', startsAt, guestCount: 2, requestId });

  it.each([
    ['受付期間を1日に縮める', "UPDATE booking_settings SET booking_window_days=1,version=version+1 WHERE id='bs'", start],
    ['受付締切を30日前に延ばす（10日後の予約）', "UPDATE booking_settings SET cutoff_minutes_before=43200,version=version+1 WHERE id='bs'", soon],
    ['時間刻みを30分にする（12:15 は選べなくなる）', "UPDATE booking_settings SET slot_granularity_minutes=30,version=version+1 WHERE id='bs'", '2027-10-01T03:15:00.000Z'],
  ])('【受付の決まり】%s → 断る（満席と断定しない）', async (_label, sql, startsAt) => {
    const hook = interveneBeforeInsert(() => db.raw.exec(sql));
    try {
      const response = await holdAt(startsAt, 'rules_change_1');
      expect(hook.count()).toBe(1);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: 'slot_conflict', reason: 'conditions_changed', message: 'お店の受付の内容が変わりました。もう一度お選びください。' });
      expect(rows()).toBe(0);
    } finally { hook.spy.mockRestore(); }
  });

  it('関係の無い変更（卓の表示名）が書く直前に毎回入っても、予約は成立する', async () => {
    const hook = interveneBeforeInsert(() => db.raw.prepare("UPDATE rt_tables SET label=? WHERE id='table2'").run(`表示名${Math.random()}`), 2);
    try {
      expect((await hold('label_only')).status).toBe(201);
      expect(rows()).toBe(1);
    } finally { hook.spy.mockRestore(); }
  });

  it('関係する変更（ほかの卓への予約）で1回止まっても、サーバーで読み直してまだ空いていれば成立する', async () => {
    const hook = interveneBeforeInsert(() => db.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES('other-table','store','manual','客',2,?,?,'table2','confirmed')").run(start, new Date(Date.parse(start) + 120 * 60_000).toISOString()));
    try {
      expect((await hold('retry_ok')).status).toBe(201);
      expect(hook.count()).toBe(1);
      expect(rows()).toBe(1);
    } finally { hook.spy.mockRestore(); }
  });

  it('再読込時に満席なら理由なしのslot_conflictを返し、予約を重複登録しない', async () => {
    const hook = interveneBeforeInsert(() => db.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES(?,'store','manual','客',2,?,?,?,'confirmed')")
      .run(`fill-${hook.count()}`, start, new Date(Date.parse(start) + 120 * 60_000).toISOString(), hook.count() === 1 ? 'table1' : 'table2'), 1);
    db.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='table2'");
    try {
      const response = await hold('retry_full');
      expect(response.status).toBe(409);
      const body = await response.json() as { error: string; reason?: string };
      expect(body.error).toBe('slot_conflict');
      expect(body.reason).toBeUndefined();
      expect(rows()).toBe(0);
    } finally { hook.spy.mockRestore(); }
  });

  it('読み直しは1回まで：2回とも関係する変更で止まったら、断定しない文で断る', async () => {
    let n = 0;
    const hook = interveneBeforeInsert(() => db.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=? WHERE store_id='store'")
      .run(JSON.stringify(Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '12:00', closesAt: n++ % 2 ? '16:00' : '15:30' }] })))), 3);
    try {
      const response = await hold('retry_twice');
      expect(hook.count()).toBe(2);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ reason: 'conditions_changed' });
      expect(rows()).toBe(0);
    } finally { hook.spy.mockRestore(); }
  });
});

it('LINEの候補は昼休み・閉店を越える入店を出さず、短いコースと日またぎは所要時間で判定する',async()=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-09-30T00:00:00Z'))
 const setHours=(periods:Array<{opensAt:string;closesAt:string}>)=>db.raw.prepare('UPDATE rt_opening_hours_settings SET hours_json=?').run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods}))))
 setHours([{opensAt:'11:00',closesAt:'15:00'},{opensAt:'17:00',closesAt:'24:00'}])
 const slots=async(courseId?:string)=>{
  const r=await request('/api/liff/restaurant/availability?storeId=store&date=2027-10-01&guestCount=2'+(courseId?'&courseId='+courseId:''))
  expect(r.status).toBe(200)
  return ((await r.json()) as {data:RestaurantCustomerAvailability}).data.slots
 }
 const standard=await slots()
 const at=(hour:string)=>'2027-10-01T'+hour+':00.000Z'
 expect(standard.find(s=>s.startsAt===at('04:00'))?.available).toBe(true) // 13時→15時
 expect(standard.some(s=>s.startsAt===at('05:30'))).toBe(false) // 14時30分→16時30分
 expect(standard.find(s=>s.startsAt===at('13:00'))?.available).toBe(true) // 22時→24時
 expect(standard.some(s=>s.startsAt===at('14:30'))).toBe(false) // 23時30分→翌1時30分
 const rejected=await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:at('14:30'),guestCount:2,requestId:'after_closing'})
 expect(rejected.status).toBe(409)
 db.raw.exec("INSERT INTO rt_menu_items(id,store_id,kind,name,price,duration_minutes,allergens_json) VALUES('short','store','course','30分コース',1000,30,'[]')")
 const short=await slots('short')
 expect(short.find(s=>s.startsAt===at('05:30'))?.available).toBe(true)
 expect(short.find(s=>s.startsAt===at('14:30'))?.available).toBe(true)
 setHours([{opensAt:'17:00',closesAt:'02:00'}])
 const overnight=await slots()
 expect(overnight.find(s=>s.startsAt===at('14:30'))?.available).toBe(true)
 expect(overnight.find(s=>s.startsAt===at('15:00'))?.available).toBeUndefined() // 当日リストに翌日開始は含めない
})


describe('予約確定の最低限のLINE確認',()=>{
 const confirm=async()=>{const h=(await read(await hold())).data;const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:1});expect(response.status).toBe(200);return (await read(response)).data}
 const notices=()=>db.raw.prepare("SELECT * FROM workflow_steps WHERE process_kind='booking_line_delivery' AND subject_id LIKE 'restaurant-confirmation:%'").all() as Array<{input_json:string;status:string;attempt_count:number}>
 async function active(){
  seedExistingRestaurantFollowup(db,'store');const scenario='restaurant-followup:store'
  await publishScenarioVersion(db.db,scenario,{staffId:'owner',idempotencyKey:crypto.randomUUID()})
  const version=(db.raw.prepare('SELECT template_version FROM rt_store_followup_templates').get() as {template_version:number}).template_version
  const approval=await requestRestaurantFollowupApproval(db.db,'store',version,'owner');expect(approval).not.toBeNull()
  db.raw.prepare("UPDATE rt_approval_requests SET status='approved',reviewed_by='owner' WHERE id=?").run(approval!.id)
 }
 async function rowFollowup(seedLegacy=true,bubbles=1) {
  vi.spyOn(LineClient.prototype,'pushMessage').mockImplementation(mocks.followupSend as never)
  db.raw.exec("UPDATE line_accounts SET channel_access_token='test-only-token' WHERE id='a1'")
  // 古い承認済みの型も残る移行中の店で、行別経路だけが送ることを確かめる。
  if(seedLegacy)await active()
  const actions=Array.from({length:bubbles},(_,i)=>({id:'send'+i,type:'send_message',params:{content:i?'予約の確認はこちら':'行別の予約確認'},onFailure:'stop'}))
  db.raw.exec("INSERT INTO automation_definitions(id,line_account_id,name,status) VALUES('confirm-auto','a1','予約確認','active')")
  db.raw.prepare("INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,action_config) VALUES('confirm-v','confirm-auto',1,'published','restaurant.reservation.created',?)").run(JSON.stringify(actions))
  db.raw.exec("UPDATE automation_definitions SET current_published_version_id='confirm-v' WHERE id='confirm-auto'")
  const snapshot=await readFollowupEngineSnapshot(db.db,{engine:'automation',targetId:'confirm-auto',lineAccountId:'a1',storeId:'store'})
  expect(snapshot).not.toBeNull()
  db.raw.prepare("INSERT INTO rt_approval_requests(id,organization_id,store_id,kind,title,status,payload_json) VALUES('confirm-approval','org','store','line_message','開始','approved',?)").run(JSON.stringify({operation:'start_restaurant_followup_engines',lineAccountId:'a1',targets:[{trigger:'reservation_created',engine:'automation',targetId:'confirm-auto',versionId:'confirm-v',contentHash:snapshot!.contentHash}]}))
  db.raw.prepare("INSERT INTO rt_store_followup_targets(store_id,trigger,engine,automation_id,enabled,sending_status,approved_version_id,approved_content_hash,approval_id) VALUES('store','reservation_created','automation','confirm-auto',1,'active','confirm-v',?,'confirm-approval')").run(snapshot!.contentHash)
 }
 async function drainFollowups(reservationId:string) {
  const event=db.raw.prepare("SELECT id FROM rt_reservation_events WHERE reservation_id=? AND event_type='restaurant.reservation.created'").get(reservationId) as {id:string}
  const push=mocks.followupSend
  const run=await startAutomationRun(db.db,{lineAccountId:'a1',automationId:'confirm-auto',friendId:'f1',sourceEventId:event.id,idempotencyKey:event.id,inputEvent:{type:'restaurant.reservation.created'},conditionMatched:true,now:new Date().toISOString()})
  if(run.runId)await processAutomationRun(db.db,run.runId,{now:new Date().toISOString(),executors:createAutomationActionExecutors({now:()=>new Date().toISOString(),resolveLineAccessToken:async()=>'test-only',createLineClient:()=>({pushMessage:push,linkRichMenuToUser:vi.fn(),unlinkRichMenuFromUser:vi.fn()}) as never})})
  const legacy=vi.fn(async()=>{})
  db.raw.exec('UPDATE scenario_source_jobs SET lease_until=NULL')
  await processScenarioSourceJobs({DB:db.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings'],legacy)
  await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings'])
  return {push,legacy}
 }
 it.each([
  ['承認済みで送信中','',1],
  ['実物を停止',"UPDATE automation_definitions SET status='stopped' WHERE id='confirm-auto'",0],
  ['承認を取り消し',"UPDATE rt_approval_requests SET status='returned' WHERE id='confirm-approval'",0],
  ['実物の下書きを変更',"INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,action_config) SELECT 'confirm-v2',automation_id,2,'draft',trigger_type,replace(action_config,'行別の予約確認','変更した文') FROM automation_versions WHERE id='confirm-v';UPDATE automation_definitions SET current_draft_version_id='confirm-v2' WHERE id='confirm-auto'",0],
  ['行をオフ',"UPDATE rt_store_followup_targets SET enabled=0 WHERE trigger='reservation_created'",0],
 ])('行別フォローが%sなら旧型・標準確認と重ねず合計1通だけ送る',async(_label,change,followupCount)=>{
  await rowFollowup();if(change)db.raw.exec(change)
  const r=await confirm()
  const {push,legacy}=await drainFollowups(r.id)
  expect(push).toHaveBeenCalledTimes(followupCount)
  expect(legacy).not.toHaveBeenCalled()
  expect(mocks.send).toHaveBeenCalledTimes(1-followupCount)
  expect(notices()).toMatchObject([{status:'succeeded'}])
  await request(`/api/liff/restaurant/reservations/${r.id}/confirm`,{expectedVersion:1})
  await drainFollowups(r.id)
  expect(push).toHaveBeenCalledTimes(followupCount)
  expect(mocks.send).toHaveBeenCalledTimes(1-followupCount)
  expect(db.raw.prepare("SELECT COUNT(*) n FROM automation_runs WHERE automation_id='confirm-auto'").get()).toEqual({n:followupCount})
 })
 it('標準確認を選んだ予約を直後に行別フォローへ切り替えても2通目を送らない',async()=>{
  await rowFollowup()
  db.raw.exec("UPDATE rt_store_followup_targets SET enabled=0 WHERE trigger='reservation_created'")
  const r=await confirm();expect(mocks.send).toHaveBeenCalledTimes(1)
  db.raw.exec("UPDATE rt_store_followup_targets SET enabled=1 WHERE trigger='reservation_created'")
  const {push,legacy}=await drainFollowups(r.id)
  await drainFollowups(r.id)
  expect(push).not.toHaveBeenCalled();expect(legacy).not.toHaveBeenCalled()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(notices()).toMatchObject([{status:'succeeded'}])
 })
 it('旧型の判定後に停止中の行別経路へ移しても旧型を送信中とせず標準確認を1通送る',async()=>{
  await active()
  const h=(await read(await hold())).data
  const {prepareRestaurantConfirmation}=await import('../services/restaurant-confirmation-delivery.js')
  const plan=await prepareRestaurantConfirmation(db.db,{accountId:'a1',storeId:'store',storeName:'店',timezone:'Asia/Tokyo',reservationId:h.id,version:2,startsAt:start,guestCount:2,to:'Uone'})
  await rowFollowup(false)
  db.raw.exec("UPDATE automation_definitions SET status='stopped' WHERE id='confirm-auto'")
  await db.db.batch([db.db.prepare("UPDATE rt_reservations SET status='confirmed',customer_version=2 WHERE id=?").bind(h.id),plan])
  const {push,legacy}=await drainFollowups(h.id)
  expect(push).not.toHaveBeenCalled();expect(legacy).not.toHaveBeenCalled()
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(notices()).toMatchObject([{status:'succeeded'}])
 })
 it('行別経路の判定後から確定の取引までに実物が停止したら標準確認を1通だけ送る',async()=>{
  await rowFollowup()
  const h=(await read(await hold())).data
  const {prepareRestaurantConfirmation}=await import('../services/restaurant-confirmation-delivery.js')
  const plan=await prepareRestaurantConfirmation(db.db,{accountId:'a1',storeId:'store',storeName:'店',timezone:'Asia/Tokyo',reservationId:h.id,version:2,startsAt:start,guestCount:2,to:'Uone'})
  db.raw.exec("UPDATE automation_definitions SET status='stopped' WHERE id='confirm-auto'")
  await db.db.batch([db.db.prepare("UPDATE rt_reservations SET status='confirmed',customer_version=2 WHERE id=?").bind(h.id),plan])
  await drainFollowups(h.id)
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(notices()).toMatchObject([{status:'succeeded'}])
 })
 async function confirmBeforeDelivery(){
  const h=(await read(await hold())).data
  const {prepareRestaurantConfirmation}=await import('../services/restaurant-confirmation-delivery.js')
  const plan=await prepareRestaurantConfirmation(db.db,{accountId:'a1',storeId:'store',storeName:'店',timezone:'Asia/Tokyo',reservationId:h.id,version:2,startsAt:start,guestCount:2,to:'Uone'})
  await db.db.batch([db.db.prepare("UPDATE rt_reservations SET status='confirmed',customer_version=2 WHERE id=?").bind(h.id),plan])
  return h.id
 }
 it.each([
  ['legacy','停止',"UPDATE rt_store_followup_templates SET sending_status='stopped'"],
  ['legacy','承認取消',"UPDATE rt_approval_requests SET status='returned'"],
  ['legacy','行オフ',"UPDATE rt_store_followup_step_bindings SET enabled=0 WHERE trigger='reservation_created'"],
  ['automation','停止',"UPDATE automation_definitions SET status='stopped' WHERE id='confirm-auto'"],
  ['automation','承認取消',"UPDATE rt_approval_requests SET status='returned' WHERE id='confirm-approval'"],
  ['automation','下書き変更',"INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,action_config) SELECT 'after-confirm-draft',automation_id,2,'draft',trigger_type,replace(action_config,'行別の予約確認','変更後') FROM automation_versions WHERE id='confirm-v';UPDATE automation_definitions SET current_draft_version_id='after-confirm-draft' WHERE id='confirm-auto'"],
  ['automation','行オフ',"UPDATE rt_store_followup_targets SET enabled=0 WHERE trigger='reservation_created'"],
 ] as const)('確定後から送信前に%sフォローが%sでも標準確認を1通送り、再開しても重ねない',async(engine,_label,stop)=>{
  if(engine==='legacy')await active();else await rowFollowup()
  const id=await confirmBeforeDelivery()
  expect(notices()).toMatchObject([{status:'canceled'}])
  db.raw.exec(stop)
  await Promise.all([processRestaurantCustomerNotices({DB:db.db} as Env['Bindings']),processRestaurantCustomerNotices({DB:db.db} as Env['Bindings'])])
  expect(mocks.send).toHaveBeenCalledTimes(1)
  expect(notices()).toMatchObject([{status:'succeeded'}])
  if(engine==='legacy'){
   db.raw.exec("UPDATE rt_store_followup_step_bindings SET enabled=1 WHERE trigger='reservation_created' AND enabled=0")
   const version=(db.raw.prepare('SELECT template_version FROM rt_store_followup_templates').get() as {template_version:number}).template_version
   const approval=await requestRestaurantFollowupApproval(db.db,'store',version,'owner');expect(approval).not.toBeNull()
   db.raw.prepare("UPDATE rt_approval_requests SET status='approved',reviewed_by='owner' WHERE id=?").run(approval!.id)
  }else{
   db.raw.exec("UPDATE automation_definitions SET status='active',current_draft_version_id=NULL WHERE id='confirm-auto';UPDATE rt_approval_requests SET status='approved' WHERE id='confirm-approval';UPDATE rt_store_followup_targets SET enabled=1 WHERE trigger='reservation_created'")
  }
  if(engine==='automation')expect((await drainFollowups(id)).push).not.toHaveBeenCalled()
  const {scheduleRestaurantFollowup}=await import('../services/restaurant-followup.js')
  const event=db.raw.prepare("SELECT * FROM rt_reservation_events WHERE reservation_id=? AND event_type='restaurant.reservation.created'").get(id) as import('../services/restaurant-event-types.js').RestaurantEvent
  await scheduleRestaurantFollowup(db.db,event)
  const send=vi.fn(async()=>{});await processScenarioSourceJobs({DB:db.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings'],send)
  expect(send).not.toHaveBeenCalled();expect(mocks.send).toHaveBeenCalledTimes(1)
 })
 it.each(['legacy','automation'] as const)('停止中に%sの出来事処理が終わり、直後に再開しても0通にしない',async engine=>{
  if(engine==='legacy')await active();else await rowFollowup()
  const id=await confirmBeforeDelivery()
  db.raw.exec(engine==='legacy'?"UPDATE rt_store_followup_templates SET sending_status='stopped'":"UPDATE automation_definitions SET status='stopped' WHERE id='confirm-auto'")
  const {processRestaurantEvents}=await import('../services/restaurant-events.js')
  await processRestaurantEvents({DB:db.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings'],'store')
  db.raw.exec(engine==='legacy'?"UPDATE rt_store_followup_templates SET sending_status='active'":"UPDATE automation_definitions SET status='active' WHERE id='confirm-auto'")
  await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings'])
  expect(mocks.send).toHaveBeenCalledTimes(1)
  if(engine==='automation')expect((await drainFollowups(id)).push).not.toHaveBeenCalled()
  expect(notices()).toMatchObject([{status:'succeeded'}])
 })
 it('送信待ちの旧型フォローが残っている間は標準確認へ切り替えない',async()=>{
  await active();const id=await confirmBeforeDelivery()
  const {scheduleRestaurantFollowup}=await import('../services/restaurant-followup.js')
  const event=db.raw.prepare("SELECT * FROM rt_reservation_events WHERE reservation_id=? AND event_type='restaurant.reservation.created'").get(id) as import('../services/restaurant-event-types.js').RestaurantEvent
  await scheduleRestaurantFollowup(db.db,event)
  db.raw.exec("UPDATE rt_reservation_event_receipts SET status='succeeded'")
  await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings']);expect(mocks.send).not.toHaveBeenCalled()
  const send=vi.fn(async()=>{});await processScenarioSourceJobs({DB:db.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings'],send)
  expect(send).toHaveBeenCalledTimes(1);expect(mocks.send).not.toHaveBeenCalled()
 })
 it('行別フォローがLINEを呼んだ後で停止しても、標準確認を追加しない（応答不明も同じ）',async()=>{
  await rowFollowup()
  mocks.followupSend.mockImplementationOnce(async()=>{
   db.raw.exec("UPDATE automation_definitions SET status='stopped' WHERE id='confirm-auto'")
   await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings'])
   throw new Error('accepted_response_lost')
  })
  await confirm()
  await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings'])
  expect(mocks.followupSend).toHaveBeenCalledTimes(1);expect(mocks.send).not.toHaveBeenCalled()
 })
 it('旧型フォローの送信と停止後の見回りが並行しても、標準確認を追加しない',async()=>{
  await active();const id=await confirmBeforeDelivery()
  const {scheduleRestaurantFollowup}=await import('../services/restaurant-followup.js')
  const event=db.raw.prepare("SELECT * FROM rt_reservation_events WHERE reservation_id=? AND event_type='restaurant.reservation.created'").get(id) as import('../services/restaurant-event-types.js').RestaurantEvent
  await scheduleRestaurantFollowup(db.db,event)
  const send=vi.fn(async()=>{
   db.raw.exec("UPDATE rt_store_followup_templates SET sending_status='stopped'")
   await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings'])
  })
  await processScenarioSourceJobs({DB:db.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings'],send)
  await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings'])
  expect(send).toHaveBeenCalledTimes(1);expect(mocks.send).not.toHaveBeenCalled()
 })
 it('同じ行別フォローの2吹き出しを通し、別実行や送信後の停止では標準確認を追加しない',async()=>{
  await rowFollowup(true,2);const r=await confirm()
  expect(mocks.followupSend).toHaveBeenCalledTimes(2);expect(mocks.send).not.toHaveBeenCalled()
  const event=db.raw.prepare("SELECT id FROM rt_reservation_events WHERE reservation_id=? AND event_type='restaurant.reservation.created'").get(r.id) as {id:string}
  const run=await startAutomationRun(db.db,{lineAccountId:'a1',automationId:'confirm-auto',friendId:'f1',sourceEventId:event.id,idempotencyKey:'another:'+event.id,inputEvent:{type:'restaurant.reservation.created'},conditionMatched:true,now:new Date().toISOString()})
  if(run.runId)await processAutomationRun(db.db,run.runId,{now:new Date().toISOString(),executors:createAutomationActionExecutors({resolveLineAccessToken:async()=>'test-only',createLineClient:()=>({pushMessage:mocks.followupSend,linkRichMenuToUser:vi.fn(),unlinkRichMenuFromUser:vi.fn()}) as never})})
  db.raw.exec("UPDATE automation_definitions SET status='stopped' WHERE id='confirm-auto'")
  await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings'])
  expect(mocks.followupSend).toHaveBeenCalledTimes(2);expect(mocks.send).not.toHaveBeenCalled()
  expect(notices()).toMatchObject([{status:'succeeded',attempt_count:1}])
 })
 it('LINEを呼ばずfalseが返った標準確認はunknownにせず、同じキーで再試行する',async()=>{
  mocks.send.mockResolvedValueOnce(false)
  await confirm()
  expect(notices()).toMatchObject([{status:'pending',attempt_count:1}])
  const first=mocks.send.mock.calls[0]![1] as {retryKey:string}
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(Date.now()+120000)
  await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings'])
  expect(notices()).toMatchObject([{status:'succeeded',attempt_count:2}])
  expect((mocks.send.mock.calls[1]![1] as {retryKey:string}).retryKey).toBe(first.retryKey)
  await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings']);expect(mocks.send).toHaveBeenCalledTimes(2)
 })
 it('未作成なら標準確認だけを送り、送信記録を保存し、確定の再要求でも2通にしない',async()=>{
  const r=await confirm();expect(mocks.send).toHaveBeenCalledTimes(1)
  const input=mocks.send.mock.calls[0]![1] as {text:string;retryKey:string}
  expect(input.text).toContain('ご予約を承りました。');expect(input.text).toContain('店');expect(input.text).toContain('2名');expect(input.text).toContain('view=mine')
  expect(notices()).toMatchObject([{status:'succeeded',attempt_count:1}])
  expect(JSON.parse(notices()[0]!.input_json).snapshot.to).toBe('Uone')
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_customer_notice_outbox').get()).toEqual({n:0})
  expect((await request(`/api/liff/restaurant/reservations/${r.id}/confirm`,{expectedVersion:1})).status).toBe(200)
  await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings']);expect(mocks.send).toHaveBeenCalledTimes(1)
 })
 it('承認済みで送信中ならフォローだけを送り、標準文を送らない',async()=>{
  await active();const r=await confirm();expect(mocks.send).not.toHaveBeenCalled()
  const sender=vi.fn(async()=>{});db.raw.exec('UPDATE scenario_source_jobs SET lease_until=NULL')
  await processScenarioSourceJobs({DB:db.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings'],sender)
  expect(sender).toHaveBeenCalledTimes(1)
  expect(notices()).toMatchObject([{status:'succeeded',attempt_count:1}])
  await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings']);expect(mocks.send).not.toHaveBeenCalled()
  expect(db.raw.prepare("SELECT COUNT(*) n FROM scenario_source_jobs WHERE source_id=? AND status='sent'").get(r.id)).toEqual({n:1})
 })
 it.each(['draft','pending','stopped','off','version_changed'] as const)('フォローが%sなら標準確認を1回送る',async state=>{
  if(state==='stopped'||state==='off'||state==='version_changed')await active();else seedExistingRestaurantFollowup(db,'store')
  if(state==='pending')db.raw.exec("UPDATE rt_store_followup_templates SET sending_status='pending'")
  if(state==='stopped')db.raw.exec("UPDATE rt_store_followup_templates SET sending_status='stopped'")
  if(state==='off')db.raw.exec("UPDATE rt_store_followup_step_bindings SET enabled=0 WHERE trigger='reservation_created'")
  if(state==='version_changed')db.raw.exec("UPDATE scenarios SET current_published_version_id=NULL")
  await confirm();expect(mocks.send).toHaveBeenCalledTimes(1);expect(notices()).toMatchObject([{status:'succeeded'}])
 })
 it('応答喪失は結果不明として記録し、同じ確定の再要求・回収でも2通目を送らない',async()=>{
  const failure=vi.spyOn(logger,'error').mockImplementation(()=>{})
  try {
  mocks.send.mockRejectedValueOnce(new Error('accepted_response_lost'))
  const r=await confirm();expect(mocks.send).toHaveBeenCalledTimes(1);expect(notices()).toMatchObject([{status:'unknown',attempt_count:1}])
  await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings']);await request(`/api/liff/restaurant/reservations/${r.id}/confirm`,{expectedVersion:1})
  expect(mocks.send).toHaveBeenCalledTimes(1);expect(notices()).toMatchObject([{status:'unknown',attempt_count:1}])
  expect(failure).toHaveBeenCalledWith('restaurant_confirmation.delivery_failed.unknown',{failedCount:1})
  expect(JSON.stringify(failure.mock.calls)).not.toMatch(/Uone|view=mine|accepted_response_lost|ご予約/)
  } finally { failure.mockRestore() }
 })
 it('確定と予定だけ保存して処理が止まっても回収でき、並行した回収は1通にする',async()=>{
  const h=(await read(await hold())).data
  const {prepareRestaurantConfirmation}=await import('../services/restaurant-confirmation-delivery.js')
  const plan=await prepareRestaurantConfirmation(db.db,{accountId:'a1',storeId:'store',storeName:'店',timezone:'Asia/Tokyo',reservationId:h.id,version:2,startsAt:start,guestCount:2,to:'Uone'})
  await db.db.batch([db.db.prepare("UPDATE rt_reservations SET status='confirmed',customer_version=2 WHERE id=?").bind(h.id),plan])
  expect(notices()).toMatchObject([{status:'pending',attempt_count:0}]);expect(mocks.send).not.toHaveBeenCalled()
  await Promise.all([processRestaurantCustomerNotices({DB:db.db} as Env['Bindings']),processRestaurantCustomerNotices({DB:db.db} as Env['Bindings'])])
  expect(mocks.send).toHaveBeenCalledTimes(1);expect(notices()).toMatchObject([{status:'succeeded',attempt_count:1}])
 })
 it('確定CASが失敗すれば標準確認の予定を残さない',async()=>{
  const h=(await read(await hold())).data
  const {prepareRestaurantConfirmation}=await import('../services/restaurant-confirmation-delivery.js')
  const plan=await prepareRestaurantConfirmation(db.db,{accountId:'a1',storeId:'store',storeName:'店',timezone:'Asia/Tokyo',reservationId:h.id,version:2,startsAt:start,guestCount:2,to:'Uone'})
  await db.db.batch([db.db.prepare("UPDATE rt_reservations SET status='confirmed',customer_version=2 WHERE id=? AND customer_version=999").bind(h.id),plan])
  expect(notices()).toEqual([]);await processRestaurantCustomerNotices({DB:db.db} as Env['Bindings']);expect(mocks.send).not.toHaveBeenCalled()
 })
 it('標準予定を決めた後で承認しても、同じ予約版のフォローを追加送信しない',async()=>{
  const r=await confirm();await active()
  db.raw.prepare("UPDATE rt_reservation_event_receipts SET status='pending' WHERE event_id IN(SELECT id FROM rt_reservation_events WHERE reservation_id=?)").run(r.id)
  const {scheduleRestaurantFollowup}=await import('../services/restaurant-followup.js')
  const event=db.raw.prepare("SELECT * FROM rt_reservation_events WHERE reservation_id=? AND event_type='restaurant.reservation.created'").get(r.id) as import('../services/restaurant-event-types.js').RestaurantEvent
  await scheduleRestaurantFollowup(db.db,event)
  const sender=vi.fn(async()=>{});await processScenarioSourceJobs({DB:db.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings'],sender)
  expect(sender).not.toHaveBeenCalled();expect(mocks.send).toHaveBeenCalledTimes(1)
 })
})

describe('断った確定はリンク未発行でも何も書き込まない',()=>{
 it.each(['availability','course_period','assigned_table','birthday_field'] as const)('%s の検査で断ったら全DBの変更数と内容が変わらない',async reason=>{
  const definition=defaultRestaurantReservationForm();
  definition.fields=definition.fields.map(field=>field.id==='birthday'?{...field,enabled:true}:field);
  await saveRestaurantReservationForm(db.db,{storeId:'store',accountId:'a1',staffId:'owner',expectedVersion:0,definition});
  if(reason==='course_period'){
   db.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=? WHERE store_id='store'").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'11:00',closesAt:'15:00'},{opensAt:'17:00',closesAt:'23:00'}]}))));
   db.raw.exec(`INSERT INTO rt_menu_items(id,store_id,kind,name,price,duration_minutes,service_periods_json) VALUES('guard-course','store','course','見本',0,120,'["lunch"]')`);
  }
  const held=await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,requestId:'no_write_'+reason,...(reason==='course_period'?{courseId:'guard-course'}:{})});
  expect(held.status).toBe(201);const {data:h}=await read(held);
  if(reason==='availability')db.raw.exec("UPDATE rt_tables SET is_active=0 WHERE store_id='store'");
  if(reason==='course_period')db.raw.exec(`UPDATE rt_menu_items SET service_periods_json='["dinner"]' WHERE id='guard-course'`);
  if(reason==='assigned_table'){
   db.raw.prepare("UPDATE rt_reservations SET table_id='table1' WHERE id=?").run(h.id);
   db.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='table1'");
  }
  if(reason==='birthday_field'){
   // 保存項目の検査だけが断る状況。DBの固定項目を壊さず、公開境界で再現する。
   const field=await database.getFixedFriendField(db.db,'birthday');
   vi.spyOn(database,'getFixedFriendField').mockResolvedValue({...field!,type:'select',options_json:'[]'});
  }
  db.raw.exec("DELETE FROM rt_reservation_links WHERE store_id='store'");
  const before=db.raw.serialize(),changes=db.raw.prepare('SELECT total_changes() n').get();
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:h.version,expectedFormVersion:1,...(reason==='birthday_field'?{customerBirthday:'1990-04-12'}:{})});
  expect(response.status).toBe(reason==='birthday_field'?400:409);
  expect(db.raw.prepare('SELECT total_changes() n').get()).toEqual(changes);
  expect(db.raw.serialize().equals(before)).toBe(true);
  expect(db.raw.prepare("SELECT COUNT(*) n FROM rt_reservation_links WHERE store_id='store'").get()).toEqual({n:0});
  expect(db.raw.prepare('SELECT status,customer_version FROM rt_reservations WHERE id=?').get(h.id)).toEqual({status:'pending',customer_version:h.version});
 });
});

describe('お客さまのアレルギーの選択式（席の予約）',()=>{
 const requiredAllergy=async()=>{
  const definition=defaultRestaurantReservationForm();
  definition.fields=definition.fields.map(field=>field.id==='allergy'?{...field,required:true}:field);
  await saveRestaurantReservationForm(db.db,{storeId:'store',accountId:'a1',staffId:'owner',expectedVersion:0,definition});
 };
 it('店の情報に、その店のLINEアカウントのアレルギー候補を足す（初期・確認専用・初期なしの3つ）',async()=>{
  await database.saveVersionedAccountSetting(db.db,{accountId:'a1',key:'friend.allergy_options_v1',data:['キウイ','卵'],expectedVersion:0});
  db.raw.exec("INSERT INTO rt_reservation_links(store_id,token) VALUES('store','allergy-link')");
  for(const query of ['','?initial=1&guestCount=2','?initial=1&mine=1&mineOnly=1']){
   const link=await request(`/api/liff/restaurant/link/allergy-link${query}`);
   expect(link.status).toBe(200);
   expect(((await link.json()) as {data:{allergyOptions?:string[]}}).data.allergyOptions).toEqual(['キウイ','卵']);
  }
 });
 it('候補を読めなかった時も店の情報は返し、候補は付けない（画面は既定の候補で選べる）',async()=>{
  db.raw.exec("INSERT INTO rt_reservation_links(store_id,token) VALUES('store','allergy-down')");
  const warn=vi.spyOn(logger,'warn').mockImplementation(()=>{});
  vi.mocked(allergyOptions.accountAllergyOptions).mockRejectedValueOnce(new Error('D1 down'));
  const link=await request('/api/liff/restaurant/link/allergy-down');
  expect(link.status).toBe(200);
  const {data}=(await link.json()) as {data:{id:string;allergyOptions?:string[]}};
  expect(data.id).toBe('store');expect(data).not.toHaveProperty('allergyOptions');
  expect(warn).toHaveBeenCalledWith('restaurant_booking.allergy_options_unavailable');
 });
 it('必須で未回答は、選択式でも何も送らない時も「選んでください」で断り、保存しない',async()=>{
  await requiredAllergy();
  const {data:h}=await read(await hold('allergy_required_1'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  for(const body of [{},{allergies:[]}]){
   const response=await request(url,{expectedVersion:h.version,expectedFormVersion:1,...body});
   expect(response.status).toBe(400);
   expect(await response.json()).toMatchObject({code:'invalid_reservation_answers',message:'アレルギーを選んでください'});
  }
  expect(db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({status:'pending',allergies_json:null});
  const ok=await request(url,{expectedVersion:h.version,expectedFormVersion:1,allergies:[{kind:'option',value:'なし'}]});
  expect(ok.status).toBe(200);
  expect(db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({allergy_note:'なし',allergies_json:JSON.stringify([{kind:'option',value:'なし'}])});
 });
 it('古い画面が文字で送る allergyNote も今までどおり受け、空なら「入れてください」',async()=>{
  await requiredAllergy();
  const {data:h}=await read(await hold('allergy_legacy_1'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  const empty=await request(url,{expectedVersion:h.version,expectedFormVersion:1,allergyNote:''});
  expect(await empty.json()).toMatchObject({code:'invalid_reservation_answers',message:'アレルギーを入れてください'});
  expect((await request(url,{expectedVersion:h.version,expectedFormVersion:1,allergyNote:'甲殻類全般'})).status).toBe(200);
  expect(db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({allergy_note:'甲殻類全般',allergies_json:null});
 });
 it('選んだ形と文字を両方送ると断る（どちらを信じるか決めない）',async()=>{
  const {data:h}=await read(await hold('allergy_both_1'));
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:h.version,allergies:[{kind:'option',value:'卵'}],allergyNote:'卵'});
  expect(response.status).toBe(400);
  expect(db.raw.prepare('SELECT status FROM rt_reservations WHERE id=?').get(h.id)).toEqual({status:'pending'});
 });
 it('確定済みの答えと違う送り直し（減った・増えた・全部外した）は上書きせず、受付済みと前の内容を返す。種別だけの違いは同じと見る',async()=>{
  const {data:h}=await read(await hold('allergy_resend_confirmed'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  expect((await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'えび'},{kind:'option',value:'卵'}]})).status).toBe(200);
  for(const allergies of [[{kind:'option',value:'卵'}],[{kind:'option',value:'えび'},{kind:'option',value:'卵'},{kind:'option',value:'乳'}],[]]){
   const response=await request(url,{expectedVersion:h.version,allergies});
   expect(response.status).toBe(409);
   expect(await response.json()).toMatchObject({error:'request_conflict',savedAllergies:[{kind:'option',value:'えび'},{kind:'option',value:'卵'}]});
  }
  expect((await request(url,{expectedVersion:h.version,allergies:[{kind:'other',value:'卵'},{kind:'other',value:'海老'}]})).status).toBe(200);
  expect(db.raw.prepare('SELECT allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({allergies_json:JSON.stringify([{kind:'option',value:'えび'},{kind:'option',value:'卵'}])});
 });
 it('文字だけの古い記録（えび、卵）で確定済みの予約も、送り直しの答えと区切って比べる',async()=>{
  const {data:h}=await read(await hold('allergy_resend_legacy'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  expect((await request(url,{expectedVersion:h.version})).status).toBe(200);
  db.raw.prepare("UPDATE rt_reservations SET allergies_json=NULL, allergy_note='えび、卵' WHERE id=?").run(h.id);
  expect((await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'卵'},{kind:'option',value:'えび'}]})).status).toBe(200);
  const response=await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'卵'}]});
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({error:'request_conflict',savedAllergies:null,savedAllergyNote:'えび、卵'});
  expect(db.raw.prepare('SELECT allergies_json,allergy_note FROM rt_reservations WHERE id=?').get(h.id)).toEqual({allergies_json:null,allergy_note:'えび、卵'});
 });
 it('独立確認：旧画面の「なし」を店の具体的な品目と同じ回答に保存しない',async()=>{
  const {data:h}=await read(await hold('indep_legacy_none'));
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('えび',JSON.stringify([{kind:'option',value:'えび'}]),h.id);
  const {customer_version}=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as {customer_version:number};
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:customer_version,allergyNote:'無し'});
  const saved=db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id);
  expect([response.status,saved]).toEqual([400,{status:'pending',allergies_json:JSON.stringify([{kind:'option',value:'えび'}])}]);
 });
 it('独立確認：すでに記録された品目を「そのほか」の別表記で送っても二重に保存しない',async()=>{
  const {data:h}=await read(await hold('indep_merge_duplicate'));
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('えび',JSON.stringify([{kind:'option',value:'えび'}]),h.id);
  const {customer_version}=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as {customer_version:number};
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:customer_version,allergies:[{kind:'other',value:'海老'}]});
  expect(response.status).toBe(200);
  expect(db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({allergy_note:'えび',allergies_json:JSON.stringify([{kind:'option',value:'えび'}])});
 });
 it('独立確認：確定済みの未回答と壊れた選択式データを同じ扱いにしない',async()=>{
  const {data:h}=await read(await hold('indep_bad_confirmed'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  expect((await request(url,{expectedVersion:h.version,allergies:[]})).status).toBe(200);
  const response=await request(url,{expectedVersion:h.version,allergies:'卵'});
  expect(response.status).toBe(400);
 });
 // 入口（お客さまの仮押さえ・確定・前の画面の文字）× 入力の種類 の表。管理画面の4入口と同じ表（restaurant-test-hold-day.test.ts）を使う。
 const ALLERGY_INPUT_TABLE:Array<[string,unknown,{saved:unknown}|{code:string}]>=[
  ['候補',[{kind:'option',value:'卵'}],{saved:[{kind:'option',value:'卵'}]}],
  ['そのほか',[{kind:'other',value:'キウイ'}],{saved:[{kind:'other',value:'キウイ'}]}],
  ['「なし」だけ',[{kind:'option',value:'なし'}],{saved:[{kind:'option',value:'なし'}]}],
  ['「なし」の言い方（特になし）',[{kind:'other',value:'特になし'}],{saved:[{kind:'option',value:'なし'}]}],
  ['「なし」と品目',[{kind:'option',value:'なし'},{kind:'option',value:'えび'}],{code:'allergy_none_with_others'}],
  ['品目と「無し」と書いた物',[{kind:'option',value:'えび'},{kind:'other',value:'無し'}],{code:'allergy_none_with_others'}],
  ['文の中の「なし」（卵なし）',[{kind:'other',value:'卵なし'}],{saved:[{kind:'other',value:'卵なし'}]}],
  ['同じ品目の別の書き方（えび・海老）',[{kind:'option',value:'えび'},{kind:'other',value:'海老'}],{saved:[{kind:'option',value:'えび'}]}],
  ['似ているだけの物（えび・えびせん）',[{kind:'option',value:'えび'},{kind:'other',value:'えびせん'}],{saved:[{kind:'option',value:'えび'},{kind:'other',value:'えびせん'}]}],
  ['形が違う（文字だけ）','卵',{code:'invalid_customer_details'}],
  ['読み取れない文字',[{kind:'other',value:'…'}],{code:'invalid_allergy_text'}],
 ];
 it.each(ALLERGY_INPUT_TABLE)('お客さまの仮押さえで：%s',async(_name,allergies,expected)=>{
  const response=await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,requestId:'allergy_table_hold',allergies});
  const body=await response.json() as {code?:string;data?:{id:string}};
  if('code' in expected){
   expect([response.status,body.code]).toEqual([400,expected.code]);
   expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:0});
  }else{
   expect(response.status).toBeLessThan(300);
   expect(JSON.parse((db.raw.prepare('SELECT allergies_json FROM rt_reservations WHERE id=?').get(body.data!.id) as {allergies_json:string}).allergies_json)).toEqual(expected.saved);
  }
 });
 it.each(ALLERGY_INPUT_TABLE)('お客さまの確定で：%s',async(_name,allergies,expected)=>{
  const {data:h}=await read(await hold('allergy_table_confirm'));
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:h.version,allergies});
  const body=await response.json() as {code?:string};
  const row=db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id) as {status:string;allergies_json:string|null};
  if('code' in expected){
   expect([response.status,body.code,row]).toEqual([400,expected.code,{status:'pending',allergies_json:null}]);
  }else{
   expect([response.status,row.status,JSON.parse(row.allergies_json!)]).toEqual([200,'confirmed',expected.saved]);
  }
 });
 const NOTE_TABLE:Array<[string,string,{saved:unknown}|{code:string}]>=[
  ['「無し」','無し',{code:'allergy_none_with_others'}],
  ['「特になし。」','特になし。',{code:'allergy_none_with_others'}],
  ['文の中の「なし」（卵なし）','卵なし',{saved:[{kind:'option',value:'えび'},{kind:'other',value:'卵なし'}]}],
  ['同じ品目の別の書き方（海老）','海老',{saved:[{kind:'option',value:'えび'}]}],
  ['似ているだけの物（えびせん）','えびせん',{saved:[{kind:'option',value:'えび'},{kind:'other',value:'えびせん'}]}],
  ['読み取れない文字','…',{code:'invalid_allergy_text'}],
  ['前の画面の長い文字（150字・今までどおり200字まで）','甲'.repeat(150),{saved:[{kind:'option',value:'えび'},{kind:'other',value:'甲'.repeat(150)}]}],
 ];
 it.each(NOTE_TABLE)('前の画面の文字を、お店の「えび」の記録に合わせる：%s',async(_name,allergyNote,expected)=>{
  const warn=vi.spyOn(logger,'warn').mockImplementation(()=>{});
  const {data:h}=await read(await hold('allergy_table_note'));
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('えび',JSON.stringify([{kind:'option',value:'えび'}]),h.id);
  const {customer_version}=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as {customer_version:number};
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:customer_version,allergyNote});
  const body=await response.json() as {code?:string};
  const row=db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id) as {status:string;allergies_json:string};
  if('code' in expected){
   // お店の入力は消さずに断る。「なし」とぶつかった時は記録に残す（お客さまの情報は書かない）。
   expect([response.status,body.code,row.status,JSON.parse(row.allergies_json)]).toEqual([400,expected.code,'pending',[{kind:'option',value:'えび'}]]);
   if(expected.code==='allergy_none_with_others')expect(warn).toHaveBeenCalledWith('restaurant_reservation.allergy_none_conflicts_store_record');
  }else{
   expect([response.status,row.status,JSON.parse(row.allergies_json)]).toEqual([200,'confirmed',expected.saved]);
  }
  warn.mockRestore();
 });
 it('梨の「ナシ」は「なし」と別の答え：お店の「なし」に足すと、お店の記録も品目も残る',async()=>{
  const {data:a}=await read(await hold('allergy_pear_merge'));
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('なし',JSON.stringify([{kind:'option',value:'なし'}]),a.id);
  const {customer_version}=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(a.id) as {customer_version:number};
  const merged=await request(`/api/liff/restaurant/reservations/${a.id}/confirm`,{expectedVersion:customer_version,allergies:[{kind:'other',value:'ﾅｼ'}]});
  expect(merged.status,await merged.clone().text()).toBe(200);
  // お店の「なし」は消さず、品目も残す。見せ方は品目あり（注意が出る）
  expect(db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(a.id)).toEqual({allergy_note:'その他：ナシ',allergies_json:JSON.stringify([{kind:'option',value:'なし'},{kind:'other',value:'ナシ'}])});
 });
 it('梨の「ナシ」と「なし」が同じ送信にあれば順に関係なく断り、確定済みの「なし」へ「ナシ」を送り直すと違う答えとして扱う',async()=>{
  const {data:b}=await read(await hold('allergy_pear_mixed'));
  for(const allergies of [[{kind:'option',value:'なし'},{kind:'other',value:'ナシ'}],[{kind:'other',value:'ナシ'},{kind:'option',value:'なし'}]]){
   const response=await request(`/api/liff/restaurant/reservations/${b.id}/confirm`,{expectedVersion:b.version,allergies});
   expect([response.status,((await response.json()) as {code?:string}).code]).toEqual([400,'allergy_none_with_others']);
  }
  const url=`/api/liff/restaurant/reservations/${b.id}/confirm`;
  expect((await request(url,{expectedVersion:b.version,allergies:[{kind:'option',value:'なし'}]})).status).toBe(200);
  const resent=await request(url,{expectedVersion:b.version,allergies:[{kind:'other',value:'ナシ'}]});
  expect(resent.status).toBe(409);
  expect(await resent.json()).toMatchObject({error:'request_conflict',savedAllergies:[{kind:'option',value:'なし'}]});
 });
 it.each([['ナシ','other','ナシ','kata'],['ﾅｼ','other','ナシ','half'],['えび','option','えび','ebi']] as const)('お店の「なし」に「%s」を足して確定した後、応答が切れて同じ送信を送り直すと通る（違う答え・「なし」だけは409、混在は400）',async(item,kind,saved,id)=>{
  const {data:a}=await read(await hold(`allergy_retry_${id}`));
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('なし',JSON.stringify([{kind:'option',value:'なし'}]),a.id);
  const {customer_version}=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(a.id) as {customer_version:number};
  const url=`/api/liff/restaurant/reservations/${a.id}/confirm`;
  const body={expectedVersion:customer_version,allergies:[{kind,value:item}]};
  const first=await request(url,body);
  expect(first.status,await first.clone().text()).toBe(200);
  const stored=()=>db.raw.prepare('SELECT status,allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(a.id);
  const after=stored();
  expect(after).toEqual({status:'confirmed',allergy_note:kind==='other'?`その他：${saved}`:saved,allergies_json:JSON.stringify([{kind:'option',value:'なし'},{kind,value:saved}])});
  // 初回と同じ送信の送り直し（応答切れ）は受付済みとして通し、保存は変えない
  const again=await request(url,body);
  expect(again.status,await again.clone().text()).toBe(200);
  expect(stored()).toEqual(after);
  // 対照：違う品目・品目を足した・「なし」だけは今までどおり 409 で前の内容を返す
  for(const allergies of [[{kind:'other',value:'卵'}],[{kind,value:item},{kind:'other',value:'卵'}],[{kind:'option',value:'なし'}]]){
   const resent=await request(url,{expectedVersion:customer_version,allergies});
   expect([allergies,resent.status]).toEqual([allergies,409]);
   expect(await resent.json()).toMatchObject({error:'request_conflict',savedAllergies:[{kind:'option',value:'なし'},{kind,value:saved}]});
  }
  // 送った側の「なし」と品目の混在は、確定済みでも 400（保存済みと同じ並びでも通さない）
  const mixed=await request(url,{expectedVersion:customer_version,allergies:[{kind:'option',value:'なし'},{kind,value:item}]});
  expect([mixed.status,((await mixed.json()) as {code?:string}).code]).toEqual([400,'allergy_none_with_others']);
  expect(stored()).toEqual(after);
 });
 it('確定済みの予約でも、形の違う入力は比べる前に 400 で断り、保存しない',async()=>{
  const {data:h}=await read(await hold('allergy_shape_confirmed'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  expect((await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'卵'}]})).status).toBe(200);
  for(const allergies of ['卵',[{kind:'option'}],[{kind:'x',value:'卵'}],{}]){
   const response=await request(url,{expectedVersion:h.version,allergies});
   expect([response.status,((await response.json()) as {code?:string}).code]).toEqual([400,'invalid_customer_details']);
  }
  expect(db.raw.prepare('SELECT allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({allergies_json:JSON.stringify([{kind:'option',value:'卵'}])});
 });
 it('「なし」とほかを一緒に送ると、仮押さえ・確定とも理由の code を分けて断る',async()=>{
  const both=[{kind:'option',value:'なし'},{kind:'option',value:'えび'}];
  const held=await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,requestId:'allergy_both_hold',allergies:both});
  expect(held.status).toBe(400);
  expect(await held.json()).toMatchObject({code:'allergy_none_with_others',message:'「なし」とほかのアレルギーは一緒に選べません'});
  const {data:h}=await read(await hold('allergy_both_confirm'));
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:h.version,allergies:both});
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({code:'allergy_none_with_others'});
  expect(db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({status:'pending',allergies_json:null});
 });
 it('お店が品目を記録した予約に、お客さまが「なし」を送ると止める（品目を守る）',async()=>{
  const {data:h}=await read(await hold('allergy_store_recorded'));
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('えび',JSON.stringify([{kind:'option',value:'えび'}]),h.id);
  const current=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as {customer_version:number};
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:current.customer_version,allergies:[{kind:'option',value:'なし'}]});
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({code:'allergy_none_with_others',message:'お店に「えび」の記録があるため、「なし」は選べません'});
 });
 it('「そのほか」の空・長さは整えた後の文字で数え、候補の変更とは別の code で断る',async()=>{
  const {data:h}=await read(await hold('allergy_other_text'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  for(const [value,message] of [['その他：','そのほかのアレルギーを書いてください'],['㍿'.repeat(30),'そのほかのアレルギーは100文字以内で書いてください'],['😀…','そのほかのアレルギーは文字で書いてください']] as const){
   const response=await request(url,{expectedVersion:h.version,allergies:[{kind:'other',value}]});
   expect(response.status).toBe(400);
   expect(await response.json()).toMatchObject({code:'invalid_allergy_text',message});
  }
  const option=await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'キウイ'}]});
  expect(await option.json()).toMatchObject({code:'allergy_option_unavailable'});
 });
 it('候補の設定がずっと読めなくても、全部「そのほか」なら候補を読まずに受け、読めないことを記録に残す',async()=>{
  const warn=vi.spyOn(logger,'warn').mockImplementation(()=>{});
  vi.mocked(allergyOptions.accountAllergyOptions).mockRejectedValue(new Error('D1 down'));
  try{
   const {data:h}=await read(await hold('allergy_options_down'));
   const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
   const option=await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'卵'}]});
   expect(option.status).toBe(400);
   expect(await option.json()).toMatchObject({code:'allergy_option_unavailable'});
   expect(warn).toHaveBeenCalledWith('restaurant_reservation.allergy_options_unavailable');
   const other=await request(url,{expectedVersion:h.version,allergies:[{kind:'other',value:'卵'},{kind:'other',value:'キウイ'}]});
   expect(other.status,await other.clone().text()).toBe(200);
   expect((await read(other)).data.allergies).toEqual([{kind:'other',value:'卵'},{kind:'other',value:'キウイ'}]);
  }finally{vi.mocked(allergyOptions.accountAllergyOptions).mockReset();vi.mocked(allergyOptions.accountAllergyOptions).mockImplementation((await vi.importActual<typeof import('../services/allergy-options.js')>('../services/allergy-options.js')).accountAllergyOptions);}
 });
 it('候補から外れた物を候補として送ると allergies を指して断り、「そのほか」で送り直せば受ける',async()=>{
  const {data:h}=await read(await hold('allergy_resend_1'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  const rejected=await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'キウイ'}]});
  expect(rejected.status).toBe(400);
  expect(((await rejected.json()) as {fields?:Record<string,string>}).fields).toHaveProperty('allergies');
  const ok=await request(url,{expectedVersion:h.version,allergies:[{kind:'other',value:'キウイ'}]});
  expect(ok.status).toBe(200);
  expect((await read(ok)).data.allergies).toEqual([{kind:'other',value:'キウイ'}]);
 });
});
