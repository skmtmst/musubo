import { type RestaurantCustomerAvailability,type RestaurantCustomerBooking,defaultRestaurantReservationForm } from '@line-crm/shared';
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
vi.mock('@line-crm/db', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  isAccountFeatureEnabled: vi.fn(async () => true),
}));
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

describe('お客さまの空き：コースの時間帯・座れない人数・受付の締め切り（実機QA 12-22）',()=>{
 const store={id:'store',name:'店',timezone:'Asia/Tokyo',line_account_id:'a1',tenant_id:'t1'};
 const lunchDinner=()=>{
  db.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=? WHERE store_id='store'").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'11:00',closesAt:'15:00'},{opensAt:'17:00',closesAt:'23:00'}]}))));
  db.raw.exec(`INSERT INTO rt_menu_items(id,store_id,kind,name,price,duration_minutes,allergens_json,service_periods_json) VALUES('lunch','store','course','ランチ',3500,120,'[]','["lunch"]'),('dinner','store','course','ディナー',4800,120,'[]','["dinner"]'),('any','store','course','いつでも',3000,120,'[]','[]')`);
 };
 const at=(hm:string)=>`2027-10-01T${String(Number(hm.slice(0,2))-9).padStart(2,'0')}:${hm.slice(3)}:00.000Z`;
 const holdAt=(requestId:string,startsAt:string,courseId:string|null,guestCount=2)=>request('/api/liff/restaurant/holds',{storeId:'store',startsAt,guestCount,requestId,courseId});
 const clock=async(iso:string)=>{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date(iso));const {useSqliteClock}=await import('../test-utils/sqlite-clock.js');useSqliteClock(db.raw,()=>new Date());};
 afterEach(()=>{vi.useRealTimers();});

 it('夜の時刻にランチだけのコースは仮押さえできず、昼なら取れる。時間帯の無いコースはいつでも取れる',async()=>{
  await clock('2027-09-30T00:00:00Z');lunchDinner();
  const night=await holdAt('lunch_at_night',at('19:00'),'lunch');
  expect(night.status).toBe(409);expect(await night.json()).toMatchObject({error:'course_period_unavailable'});
  expect((await holdAt('dinner_at_noon',at('12:00'),'dinner')).status).toBe(409);
  expect((await holdAt('lunch_at_noon',at('12:00'),'lunch')).status).toBe(201);
  expect((await holdAt('any_at_night',at('19:00'),'any')).status).toBe(201);
  expect(db.raw.prepare("SELECT COUNT(*) n FROM rt_reservations WHERE course_id='lunch' AND starts_at=?").get(at('19:00'))).toEqual({n:0});
 });
 it('境目未保存の夜だけ営業でも昼コースの新規・変更を断り、夜コースは取れる',async()=>{
  await clock('2027-09-30T00:00:00Z');lunchDinner();
  const held=(await read(await holdAt('before_night_only',at('12:00'),'lunch'))).data;
  const confirmed=(await read(await request(`/api/liff/restaurant/reservations/${held.id}/confirm`,{expectedVersion:held.version}))).data;
  db.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=? WHERE store_id='store'").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'17:00',closesAt:'23:00'}]}))));
  const day=(await customerAvailability(db.db,store,'2027-10-01',2))!.data;
  expect(day.slots.length).toBeGreaterThan(0);
  expect(day.slots.every(s=>s.servicePeriod==='dinner')).toBe(true);
  expect((await holdAt('lunch_night_only',at('19:00'),'lunch')).status).toBe(409);
  const moved=await request(`/api/liff/restaurant/reservations/${held.id}/reschedule`,{expectedVersion:confirmed.version,startsAt:at('19:00'),guestCount:2,courseId:'lunch'});
  expect(moved.status).toBe(409);
  expect((await holdAt('dinner_night_only',at('19:00'),'dinner')).status).toBe(201);
 });
 it('境目は16:00固定ではなく店の区切り：15:00から夜の部の店では15:00はディナー', async()=>{
  await clock('2027-09-30T00:00:00Z');lunchDinner();
  db.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=? WHERE store_id='store'").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'10:00',closesAt:'13:00'},{opensAt:'15:00',closesAt:'21:00'}]}))));
  const day=(await customerAvailability(db.db,store,'2027-10-01',2))!.data;
  expect(day.slots.find(s=>s.startsAt===at('15:00'))?.servicePeriod).toBe('dinner');
  expect(day.slots.find(s=>s.startsAt===at('10:00'))?.servicePeriod).toBe('lunch');
  expect((await holdAt('lunch_at_15',at('15:00'),'lunch')).status).toBe(409);
  expect((await holdAt('dinner_at_15',at('15:00'),'dinner')).status).toBe(201);
 });
 it('区切りの無い通し営業の店は、ランチ・ディナーのコースの区別では止めない', async()=>{
  await clock('2027-09-30T00:00:00Z');lunchDinner();
  db.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=? WHERE store_id='store'").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'11:00',closesAt:'23:00'}]}))));
  const day=(await customerAvailability(db.db,store,'2027-10-01',2))!.data;
  expect(day.slots.every(s=>s.servicePeriod===null)).toBe(true);
  expect((await holdAt('lunch_all_day',at('19:00'),'lunch')).status).toBe(201);
 });
 it('予約の変更でも、夜へ動かすならランチだけのコースは断る',async()=>{
  await clock('2027-09-30T00:00:00Z');lunchDinner();
  const held=(await read(await holdAt('lunch_booking',at('12:00'),'lunch'))).data;
  const confirmed=(await read(await request(`/api/liff/restaurant/reservations/${held.id}/confirm`,{expectedVersion:held.version}))).data;
  const moved=await request(`/api/liff/restaurant/reservations/${held.id}/reschedule`,{expectedVersion:confirmed.version,startsAt:at('19:00'),guestCount:2,courseId:'lunch'});
  expect(moved.status).toBe(409);expect(await moved.json()).toMatchObject({error:'course_period_unavailable'});
  const kept=await request(`/api/liff/restaurant/reservations/${held.id}/reschedule`,{expectedVersion:confirmed.version,startsAt:at('19:00'),guestCount:2});
  expect(kept.status).toBe(409);
  const switched=await request(`/api/liff/restaurant/reservations/${held.id}/reschedule`,{expectedVersion:confirmed.version,startsAt:at('19:00'),guestCount:2,courseId:'dinner'});
  expect(switched.status).toBe(200);
 });
 it('コースの一覧は出す時間帯を返す',async()=>{
  await clock('2027-09-30T00:00:00Z');lunchDinner();
  const list=await (await request('/api/liff/restaurant/courses?storeId=store')).json() as {data:Array<{id:string;servicePeriods?:string[]}>};
  expect(Object.fromEntries(list.data.map(c=>[c.id,c.servicePeriods]))).toEqual({lunch:['lunch'],dinner:['dinner'],any:[]});
 });
 it('どの卓にも座れない人数は「満席」ではなく人数の理由で返し、時刻を並べない',async()=>{
  await clock('2027-09-30T00:00:00Z');
  const five=(await customerAvailability(db.db,store,'2027-10-01',5))!.data;
  expect(five.unavailableReason).toBe('party_too_large');expect(five.slots).toEqual([]);
  db.raw.exec("UPDATE rt_tables SET join_group='g' WHERE store_id='store'");
  const joined=(await customerAvailability(db.db,store,'2027-10-01',5))!.data;
  expect(joined.unavailableReason).toBeUndefined();expect(joined.slots.some(s=>s.available)).toBe(true);
 });
 it('座れない人数でも、定休日・臨時休業・貸切の日はその日の理由を先に返す（レビュー1）',async()=>{
  await clock('2027-09-30T00:00:00Z');
  db.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=? WHERE store_id='store'").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:weekday===5?[]:[{opensAt:'12:00',closesAt:'16:00'}]}))));
  expect((await customerAvailability(db.db,store,'2027-10-01',5))!.data.unavailableReason).toBe('regular_closed');
  db.raw.prepare("INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,kind,table_ids_json,periods_json) VALUES('c1','store','2027-10-02','2027-10-02',1,'temporary_closed','[]',?)").run(JSON.stringify([{startsAt:'2027-10-01T15:00:00Z',endsAt:'2027-10-02T15:00:00Z'}]));
  expect((await customerAvailability(db.db,store,'2027-10-02',5))!.data.unavailableReason).toBe('temporary_closed');
  db.raw.prepare("INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,kind,table_ids_json,periods_json) VALUES('c2','store','2027-10-03','2027-10-03',1,'private_event','[]',?)").run(JSON.stringify([{startsAt:'2027-10-02T15:00:00Z',endsAt:'2027-10-03T15:00:00Z'}]));
  expect((await customerAvailability(db.db,store,'2027-10-03',5))!.data.unavailableReason).toBe('private_event');
  expect((await customerAvailability(db.db,store,'2027-10-04',5))!.data.unavailableReason).toBe('party_too_large');
 });
 it('朝・昼・夜の3部の店では、昼の部はランチ（部の始まりが15:00より前）',async()=>{
  await clock('2027-09-30T00:00:00Z');lunchDinner();
  db.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=? WHERE store_id='store'").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'07:00',closesAt:'10:00'},{opensAt:'11:00',closesAt:'14:00'},{opensAt:'17:00',closesAt:'22:00'}]}))));
  const day=(await customerAvailability(db.db,store,'2027-10-01',2))!.data;
  expect(day.slots.find(s=>s.startsAt===at('12:00'))?.servicePeriod).toBe('lunch');
  expect(day.slots.find(s=>s.startsAt==='2027-09-30T22:00:00.000Z')?.servicePeriod).toBe('lunch');
  expect((await holdAt('lunch_noon_3part',at('12:00'),'lunch')).status).toBe(201);
 });
 it('店が境目を変えると判定が変わる：16:30 からの部は既定ではディナー、境目を17:00に保存するとランチ',async()=>{
  await clock('2027-09-30T00:00:00Z');lunchDinner();
  db.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=? WHERE store_id='store'").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'11:00',closesAt:'14:00'},{opensAt:'16:30',closesAt:'22:00'}]}))));
  expect((await customerAvailability(db.db,store,'2027-10-01',2))!.data.slots.find(s=>s.startsAt===at('17:00'))?.servicePeriod).toBe('dinner');
  expect((await holdAt('lunch_1700_default',at('17:00'),'lunch')).status).toBe(409);
  db.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('b1','a1','restaurant.service_period_boundary:store',?)").run(JSON.stringify({version:1,dinnerFromMinute:1020}));
  expect((await customerAvailability(db.db,store,'2027-10-01',2))!.data.slots.find(s=>s.startsAt===at('17:00'))?.servicePeriod).toBe('lunch');
  expect((await holdAt('lunch_1700_saved',at('17:00'),'lunch')).status).toBe(201);
 });
 it('通し営業の日は、店が境目を保存したときだけその時刻で分ける（保存が無ければ判定しない）',async()=>{
  await clock('2027-09-30T00:00:00Z');lunchDinner();
  db.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=? WHERE store_id='store'").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'11:00',closesAt:'23:00'}]}))));
  expect((await customerAvailability(db.db,store,'2027-10-01',2))!.data.slots.every(s=>s.servicePeriod===null)).toBe(true);
  db.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('b2','a1','restaurant.service_period_boundary:store',?)").run(JSON.stringify({version:1,dinnerFromMinute:1050}));
  const day=(await customerAvailability(db.db,store,'2027-10-01',2))!.data;
  expect(day.slots.find(s=>s.startsAt===at('17:00'))?.servicePeriod).toBe('lunch');
  expect(day.slots.find(s=>s.startsAt===at('17:30'))?.servicePeriod).toBe('dinner');
  expect((await holdAt('lunch_all_day_saved',at('19:00'),'lunch')).status).toBe(409);
  expect((await holdAt('lunch_all_day_noon',at('12:00'),'lunch')).status).toBe(201);
 });
 it('仮押さえのあとにコースの時間帯が変わったら、確定でも断る（レビュー4）',async()=>{
  await clock('2027-09-30T00:00:00Z');lunchDinner();
  const held=(await read(await holdAt('then_changed',at('12:00'),'lunch'))).data;
  db.raw.exec(`UPDATE rt_menu_items SET service_periods_json='["dinner"]' WHERE id='lunch'`);
  const confirmed=await request(`/api/liff/restaurant/reservations/${held.id}/confirm`,{expectedVersion:held.version});
  expect(confirmed.status).toBe(409);expect(await confirmed.json()).toMatchObject({error:'course_period_unavailable'});
  expect(db.raw.prepare('SELECT status FROM rt_reservations WHERE id=?').get(held.id)).toEqual({status:'pending'});
 });
 it('昼・夜・深夜の3部の店では、夜の部もディナー（レビュー5）',async()=>{
  await clock('2027-09-30T00:00:00Z');lunchDinner();
  db.raw.prepare("UPDATE rt_opening_hours_settings SET hours_json=? WHERE store_id='store'").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'11:00',closesAt:'14:00'},{opensAt:'17:00',closesAt:'21:00'},{opensAt:'22:00',closesAt:'02:00'}]}))));
  expect((await holdAt('dinner_evening',at('18:00'),'dinner')).status).toBe(201);
  expect((await holdAt('lunch_evening',at('19:00'),'lunch')).status).toBe(409);
 });
 it('満席のときは今までどおり満席（座れる卓はあるが埋まっている）',async()=>{
  await clock('2027-09-30T00:00:00Z');
  db.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='table2'");
  db.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('f3','Uthree','a1','三人目')");
  for(const [i,t] of [['a','one'],['b','two'],['c','three'],['d','one']] as const)await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:['2027-10-01T03:00:00.000Z','2027-10-01T05:00:00.000Z','2027-10-01T04:00:00.000Z','2027-10-01T06:00:00.000Z'][['a','b','c','d'].indexOf(i)],guestCount:2,requestId:'full_'+i},t);
  const day=(await customerAvailability(db.db,store,'2027-10-01',2))!.data;
  if(day.slots.every(s=>!s.available))expect(day.unavailableReason).toBe('full');
  expect(day.unavailableReason).not.toBe('party_too_large');
 });
 it('今日の枠がすべて受付の締め切りを過ぎたら「満席」ではなく「受付終了」と返す',async()=>{
  db.raw.exec("UPDATE booking_settings SET cutoff_minutes_before=1440 WHERE line_account_id='a1'");
  await clock('2027-10-01T00:00:00Z');
  const today=(await customerAvailability(db.db,store,'2027-10-01',2))!.data;
  expect(today.slots).toEqual([]);expect(today.unavailableReason).toBe('cutoff');
 });
 it('営業の最後の枠を過ぎた今日も「受付終了」',async()=>{
  await clock('2027-10-01T08:00:00Z');
  const today=(await customerAvailability(db.db,store,'2027-10-01',2))!.data;
  expect(today.unavailableReason).toBe('cutoff');
 });
});
