import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { registerCreate } from './booking/register-create.js';
import { bookingSeries } from './booking-series.js';
import { registerLiffChanges } from './booking/register-liff-changes.js';
import { registerChangeActions } from './booking/register-change-actions.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';

vi.mock('../services/line-id-token-verify.js', () => ({ verifyLineIdToken: vi.fn(async () => ({ sub: 'U1' })) }));
vi.mock('../services/account-access.js', () => ({ canAccessAllLineAccounts: vi.fn(async (_db, _staff, ids) => ids.every((id: string) => id === 'a')) }));
vi.mock('../features/booking/booking-confirmed-effects/index.js', () => ({ confirmationWorkflowStatement: (db: D1Database) => db.prepare('SELECT 1'), runConfirmedBookingSideEffects: vi.fn(async () => {}) }));
vi.mock('../features/booking/booking-notification/index.js', () => ({ notifyForBooking: vi.fn(async () => {}) }));

const root = process.env.HOTEL_BASELINE_DIR;
const createModule = root ? await import(`${root}/register-liff-create.ts`) : await import('./booking/register-liff-create.js');
const catalogModule = root ? await import(`${root}/register-liff-catalog.ts`) : await import('./booking/register-liff-catalog.js');
const gapModule = root ? await import(`${root}/booking-gap3.ts`) : await import('./booking-gap3.js');
const {registerWaitlistLiff:registerFixtureWaitlist}=await import('./booking/register-waitlist-liff.js');
const { registerSettings } = await import('./booking/register-settings.js');
let store: ReturnType<typeof createTestD1>;
let app: Hono<Env>;
let pending: Promise<unknown>[];
let role: { id: string; name: string; role: 'owner' | 'staff'; readOnly: boolean; permissionKeys: string[]; viewPermissionKeys: string[] };
const start = '2027-01-10T05:00:00.000Z';
const env = () => ({ DB: store.db } as Env['Bindings']);
const context = (): ExecutionContext => ({ props: {}, waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} });
const get = (path: string) => app.request(`/api/liff/booking/${path}${path.includes('?') ? '&' : '?'}liffId=liff-a`, { headers: { Authorization: 'Bearer test' } }, env(), context());
const post = (body: Record<string, unknown>, key = 'request-key') => app.request('/api/liff/booking/requests?liffId=liff-a', {
  method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json', 'Idempotency-Key': key },
  body: JSON.stringify({ menu_id: 'm', staff_id: 'v', starts_at: start, ...body }),
}, env(), context());
function setting(id = 'v', enabled = true) {
  store.raw.prepare(`INSERT INTO account_settings(id,line_account_id,key,value) VALUES ('hotel-id','a','hotel_omakase_staff_id',?)`).run(id);
  store.raw.prepare(`INSERT INTO account_settings(id,line_account_id,key,value) VALUES ('hotel-enabled','a','hotel_omakase_enabled',?)`).run(String(enabled));
}
function room(id: string, price = 14000, optional = 1) {
  store.raw.prepare('INSERT INTO staff(id,line_account_id,name,display_name,is_designation_optional,nomination_fee) VALUES (?,\'a\',?,?,?,1100)').run(id,id,id,optional);
  store.raw.prepare('INSERT INTO staff_menus(staff_id,menu_id,override_price) VALUES (?,\'m\',?)').run(id,price);
  for (let day = 0; day < 7; day++) store.raw.prepare(`INSERT INTO staff_availability_rules(id,staff_id,weekday,start_time,end_time) VALUES (?,?,?,'00:00','23:59')`).run(id+day,id,day);
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
  let sequence = 0;
  vi.spyOn(crypto, 'randomUUID').mockImplementation(() => `00000000-0000-4000-8000-${String(sequence++).padStart(12, '0')}`);
  pending = [];
  const oldSchema = expect.getState().currentTestName?.includes('no-rate-tables') ?? false;
  store = createTestD1({ attach: oldSchema, now: () => new Date('2027-01-01T00:00:00Z') });
  if (oldSchema) store.raw.exec(readFileSync(resolve(import.meta.dirname,'../../../../packages/db/bootstrap.sql'),'utf8')
    .replace(/CREATE TABLE booking_(?:daily_rates|rate_revisions)[\s\S]*?;\n/g,'')
    .replace(/CREATE INDEX idx_booking_(?:daily_rates|rate_revisions)[\s\S]*?;\n/g,'')
    .replace(/CREATE TRIGGER booking_(?:daily_rates|rate_revisions)[\s\S]*?END;/g,''));
  store.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id) VALUES ('a','a','A','token','secret','liff-a');
    INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES ('f','U1','a','お客さま');
    INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES ('m','a','宿泊',60,11000);
    INSERT INTO account_styles(line_account_id,style,selected_at,updated_at) VALUES ('a','hotel','2027-01-01','2027-01-01');
    INSERT INTO booking_settings(id,line_account_id,business_hours_configured,cutoff_minutes_before,booking_window_days) VALUES ('settings','a',1,0,365);`);
  for (let day = 0; day < 7; day++) store.raw.prepare(`INSERT INTO booking_business_hours(id,booking_settings_id,weekday,start_time,end_time,capacity) VALUES (?,'settings',?,'00:00','23:59',100)`).run('business'+day,day);
  room('v',11000); room('r1',14000); room('r2',58000);
  role = { id: 'owner', name: 'owner', role: 'owner', readOnly: false, permissionKeys: [], viewPermissionKeys: [] };
  app = new Hono<Env>();
  app.use('*', async (c,next) => { c.set('staff',role); return next(); });
  app.onError((e,c) => c.json({ error: String(e) },500));
  registerCreate(app); app.route('/', bookingSeries); registerFixtureWaitlist(app); createModule.registerLiffCreate(app); catalogModule.registerLiffCatalog(app); registerSettings(app); registerLiffChanges(app); registerChangeActions(app); app.route('/',gapModule.bookingGap3);
});
afterEach(async () => { await Promise.allSettled(pending); store.raw.close(); vi.restoreAllMocks(); vi.useRealTimers(); });


const admin = (path: string, body: Record<string, unknown>, method = 'POST') => app.request(`/api/booking/admin/${path}?account_id=a`, {
 method, headers: {'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()}, body:JSON.stringify(body),
},env(),context());
function seed(id: string, staff = 'v', when = '2027-01-09T05:00:00.000Z') {
 store.raw.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
 VALUES (?,'a','f','m',?,?,?,?,'confirmed',11000,'2027-01-01')`).run(id,staff,when,new Date(Date.parse(when)+3600000).toISOString(),new Date(Date.parse(when)+3600000).toISOString());
}
function setup() {
 setting(); store.raw.exec("UPDATE staff SET is_active=0 WHERE id='r2'; UPDATE booking_settings SET max_active_bookings_per_friend=10;");
}
const create = (staff = 'v') => admin('bookings',{friend_id:'f',menu_id:'m',staff_id:staff,starts_at:start,send_line_confirmation:false});
for (const entry of ['create','patch','reassign','reschedule'] as const) {
 for (const order of ['customer-store','store-customer','store-store','simultaneous']) {
  test(`${entry} ${order} protects the last room`,async()=>{
   setup();
   if(entry!=='create') seed('moving',entry==='reassign'?'r2':'v',entry==='reassign'?start:undefined);
   const save = () => entry==='create'?create():entry==='patch'?admin('bookings/moving',{lock_version:0,starts_at:start,send_change_notification:false},'PATCH'):
    entry==='reassign'?admin('bookings/moving/reassign',{staffId:'v',notifyCustomer:false}):
    app.request('/api/liff/booking/moving/reschedule?liffId=liff-a',{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({starts_at:start,lock_version:0})},env(),context());
   const customer=()=>post({},crypto.randomUUID());
   let results:Response[];
   if(order==='customer-store') results=[await customer(),await save()];
   else if(order==='store-customer') results=[await save(),await customer()];
   else if(order==='store-store') results=[await create('r1'),await save()];
   else results=await Promise.all([customer(),save()]);
   const statuses=results.map(r=>r.status);
   expect(statuses.filter(s=>s===200||s===201),JSON.stringify(await Promise.all(results.map(r=>r.text())))).toHaveLength(1);
   expect(statuses).toContain(409);
   expect(store.raw.prepare("SELECT count(*) n FROM bookings WHERE julianday(starts_at)=julianday(?) AND status IN('confirmed','requested') AND staff_id != 'r2'").get(start)).toEqual({n:1});
  });
 }
}

for (const entry of ['create','patch','reassign','reschedule'] as const) {
 test(`${entry} checks capacity atomically after the availability read`,async()=>{
  setup(); if(entry!=='create')seed('moving',entry==='reassign'?'r2':'v',entry==='reassign'?start:undefined);
  const prepare=store.db.prepare.bind(store.db); let injected=false;
  vi.spyOn(store.db,'prepare').mockImplementation((sql:string)=>{
   if(!injected && (entry==='create'?sql.includes('INSERT INTO bookings'):sql.includes('UPDATE bookings SET')&&sql.includes('staff_id = ?'))) {
    injected=true; seed('racer','r1',start);
   }
   return prepare(sql);
  });
  const response=entry==='create'?await create():entry==='patch'?await admin('bookings/moving',{lock_version:0,starts_at:start},'PATCH'):
   entry==='reassign'?await admin('bookings/moving/reassign',{staffId:'v',notifyCustomer:false}):
   await app.request('/api/liff/booking/moving/reschedule?liffId=liff-a',{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({starts_at:start,lock_version:0})},env(),context());
  expect(injected).toBe(true); expect(response.status,await response.text()).toBe(409);
  expect(store.raw.prepare("SELECT count(*) n FROM bookings WHERE staff_id='v' AND julianday(starts_at)=julianday(?)").get(start)).toEqual({n:0});
 });
}
test('a virtual store booking requires a working real room',async()=>{
 setup();store.raw.exec("DELETE FROM staff_availability_rules WHERE staff_id='r1'");
 const response=await create();expect(response.status,await response.text()).toBe(409);
 expect(store.raw.prepare('SELECT count(*) n FROM bookings').get()).toEqual({n:0});
});
test('changing a virtual booking excludes its own old row',async()=>{
 setup();seed('moving','v',start);
 const response=await admin('bookings/moving',{lock_version:0,starts_at:start,send_change_notification:false},'PATCH');
 expect(response.status,await response.text()).toBe(200);
});

for(const entry of ['series','series-update','group']) {
 test(`${entry} protects its SQL write against a late virtual booking`,async()=>{
  setup();store.raw.exec("UPDATE staff SET is_designation_optional=0 WHERE id='r1'; UPDATE menus SET max_party_size=2;");
  if(entry==='series-update') {
   store.raw.exec("INSERT INTO booking_series(id,line_account_id,friend_id,menu_id,staff_policy,rule_json,created_by,created_at,idempotency_key,request_json) VALUES('series','a','f','m','same','{}','owner','2027-01-01','series','{}')");
   seed('moving','r1');store.raw.exec("UPDATE bookings SET series_id='series',series_index=0 WHERE id='moving'");
  }
  const prepare=store.db.prepare.bind(store.db);let injected=false;
  vi.spyOn(store.db,'prepare').mockImplementation((sql:string)=>{
   if(!injected&&(entry==='series-update'?sql.includes('UPDATE bookings SET')&&sql.includes('starts_at=?'):sql.includes('INSERT INTO bookings'))) {
    injected=true;seed('racer','v',start);
   }
   return prepare(sql);
  });
  const response=entry==='series-update'?await admin('series/series',{scope:'this',fromBookingId:'moving',expectedVersion:1,change:{startsAt:start}},'PATCH'):
   entry==='series'?await admin('series',{friendId:'f',menuId:'m',staffId:'r1',startsAt:start,rule:{freq:'weekly',count:2}}):
   await admin('groups',{friendId:'f',starts_at:start,startMode:'sequential',members:[{menuId:'m',staffId:'r1'},{menuId:'m',staffId:'r1'}]});
  const body=await response.json<any>();
  expect(injected,JSON.stringify(body)).toBe(true);
  if(entry==='series-update')expect(body.data.conflicts).toContain('moving');else expect(response.status,JSON.stringify(body)).toBe(409);
  expect(store.raw.prepare("SELECT count(*) n FROM bookings WHERE staff_id='r1' AND julianday(starts_at)=julianday(?)").get(start)).toEqual({n:0});
 });
}

for(const style of ['standard','salon','consult','lesson','restaurant','hotel']) {
 test(`store parity ${style}`,async()=>{
  store.raw.prepare('UPDATE account_styles SET style=?').run(style);if(style!=='hotel')setting();
  store.raw.exec('UPDATE booking_settings SET max_active_bookings_per_friend=10');
  seed('moving','v');
  const first=await create('r1');
  const change=await admin('bookings/moving',{lock_version:0,starts_at:start,send_change_notification:false},'PATCH');
  const actual={create:{status:first.status,body:await first.json()},change:{status:change.status,body:await change.json()},rows:store.raw.prepare('SELECT * FROM bookings ORDER BY id').all()};
  const dir=process.env.HOTEL_STORE_PARITY_DIR;
  if(dir)writeFileSync(resolve(dir,style+'.json'),JSON.stringify(actual,null,2));
  expect(first.status).toBe(201);expect(change.status).toBe(200);
 });
}

for (const stopped of ['inactive','no-rooms']) for (const entry of ['create','patch','reassign','reschedule'] as const) {
 test(`FIX6 store ${entry} rejects ${stopped} legacy capacity`,async()=>{
  setting();store.raw.exec("UPDATE booking_settings SET max_active_bookings_per_friend=10");
  if(entry!=='create') seed('moving','r1',entry==='reassign'?start:'2027-01-09T05:00:00.000Z');
  store.raw.exec("INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES ('old','a','旧プラン',60,11000); INSERT INTO staff_menus(staff_id,menu_id) VALUES ('r1','old'),('r2','old');");
  seed('legacy','v',start);store.raw.exec("UPDATE bookings SET menu_id='old' WHERE id='legacy'");
  store.raw.exec(stopped==='inactive'?"UPDATE menus SET is_active=0 WHERE id='old'":"UPDATE staff_menus SET is_offered=0 WHERE menu_id='old'");
  const result=entry==='create'?await create('r1'):entry==='patch'?await admin('bookings/moving',{lock_version:0,starts_at:start,send_change_notification:false},'PATCH'):
    entry==='reassign'?await admin('bookings/moving/reassign',{staffId:'v',notifyCustomer:false}):
    await app.request('/api/liff/booking/moving/reschedule?liffId=liff-a',{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({starts_at:start,lock_version:0})},env(),context());
  expect(result.status).toBe(409);
 });
}
