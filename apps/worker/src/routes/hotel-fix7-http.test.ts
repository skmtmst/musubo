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
import { appendFileSync } from 'node:fs';
const out=(_o:unknown)=>{};
const D=(s:string)=>s;
const live=()=>store.raw.prepare("SELECT id,staff_id,menu_id,starts_at,block_ends_at,status FROM bookings WHERE status IN('confirmed','requested') ORDER BY starts_at,id").all() as any[];
// どの瞬間も、各予約に別々の実部屋を割り当てられるか（総当たり）
function feasible(){
 const rows=live(),offers=(m:string)=>(store.raw.prepare("SELECT s.id FROM staff s JOIN staff_menus sm ON sm.staff_id=s.id WHERE sm.menu_id=? AND sm.is_offered=1 AND s.is_active=1 AND s.id!='v'").all(m) as any[]).map(x=>x.id);
 for(const p of rows){const t=Date.parse(p.starts_at),now=rows.filter(r=>Date.parse(r.starts_at)<=t&&Date.parse(r.block_ends_at)>t);
  const fit=(i:number,used:string[]):boolean=>i===now.length||(now[i].staff_id==='v'?offers(now[i].menu_id):[now[i].staff_id]).some((r:string)=>!used.includes(r)&&fit(i+1,[...used,r]));
  if(!fit(0,[]))return false;}
 return true;
}
const text=async(r:Response)=>({status:r.status,body:(await r.text()).slice(0,300)});
const customer=()=>post({},crypto.randomUUID());
const group=(members:any[],startMode='sequential',at=start)=>admin('groups',{friendId:'f',starts_at:at,startMode,members});
const series=(staffId:string|undefined='r1',at=start)=>admin('series',{friendId:'f',menuId:'m',staffId,startsAt:at,rule:{freq:'weekly',count:2}});
const M=(staffId?:string,menuId='m')=>({menuId,...(staffId?{staffId}:{})});
function seriesRow(){store.raw.exec("INSERT INTO booking_series(id,line_account_id,friend_id,menu_id,staff_policy,rule_json,created_by,created_at,idempotency_key,request_json) VALUES('series','a','f','m','same','{}','owner','2027-01-01','series','{}')");
 seed('moving','r1');store.raw.exec("UPDATE bookings SET series_id='series',series_index=0 WHERE id='moving'");}
const move=(startsAt=start)=>admin('series/series',{scope:'this',fromBookingId:'moving',expectedVersion:1,change:{startsAt}},'PATCH');
const ready=()=>{setup();store.raw.exec("UPDATE staff SET is_designation_optional=0 WHERE id LIKE 'r%'; UPDATE menus SET max_party_size=4;");};
const two=()=>store.raw.exec("UPDATE staff SET is_active=1 WHERE id='r2'");
const single=(staff:string,at:string)=>admin('bookings',{friend_id:'f',menu_id:'m',staff_id:staff,starts_at:at,send_line_confirmation:false});
// JST 00:30 / 07:00 / 08:00 / 14:00
for(const at of ['2027-01-09T15:30:00.000Z','2027-01-09T22:00:00.000Z','2027-01-09T23:00:00.000Z','2027-01-10T05:00:00.000Z']){
 for(const [n,first,second] of [
  ['group-v→store-r1',()=>group([M('v'),M('v')],'sequential',at),()=>single('r1',at)],
  ['group-r1→store-v',()=>group([M('r1'),M('r1')],'sequential',at),()=>single('v',at)],
  ['group-v→series-r1',()=>group([M('v'),M('v')],'sequential',at),()=>series('r1',at)],
  ['group-v→group-r1',()=>group([M('v'),M('v')],'sequential',at),()=>group([M('r1'),M('r1')],'sequential',at)],
  ['group-v→move-r1',()=>group([M('v'),M('v')],'sequential',at),()=>admin('bookings/moving',{lock_version:0,starts_at:at,send_change_notification:false},'PATCH')],
  ['group-v→smove-r1',()=>group([M('v'),M('v')],'sequential',at),()=>move(at)],
  ['group-v→customer',()=>group([M('v'),M('v')],'sequential',at),()=>post({starts_at:at},crypto.randomUUID())],
  ['store-v→store-r1',()=>single('v',at),()=>single('r1',at)],
  ['store-v→group-r1',()=>single('v',at),()=>group([M('r1'),M('r1')],'sequential',at)],
  ['series-r1→store-v',()=>series('r1',at),()=>single('v',at)],
 ] as const)test(`Z ${n} ${at.slice(8,16)}`,async()=>{ready();store.raw.exec('UPDATE booking_settings SET max_active_bookings_per_friend=50');if(/move/.test(n)){seriesRow();}
  const a=await text(await first()),b=await text(await second());out({t:'Z',n,at,a:a.status,b:b.status,ok:feasible(),rows:live().map(r=>[r.staff_id,r.starts_at,r.block_ends_at])});
  expect(a.status,a.body).toBe(201);expect(feasible(),JSON.stringify(live())).toBe(true);});
}
test('Y group row then racing r1 single write',async()=>{ready();const p=store.db.prepare.bind(store.db);let d=false;vi.spyOn(store.db,'prepare').mockImplementation((q:string)=>{if(!d&&q.includes('INSERT INTO bookings')){d=true;seed('g','r1',start);store.raw.exec("UPDATE bookings SET starts_at='2027-01-10T14:00:00+09:00' WHERE id='g'");}return p(q);});
 const r=await text(await create('r1'));out({t:'Y',r,ok:feasible()});expect(feasible()).toBe(true);});
for(const e of ['patch','reassign','resched'])test(`D ${e} room over v`,async()=>{ready();seed('x','v',start);seed('moving',e==='reassign'?'r2':'r1',e==='reassign'?'2027-01-10T05:00:00.000Z':undefined);if(e==='reassign')store.raw.exec("UPDATE staff SET is_active=0 WHERE id='r2'");
 const r=await text(await(e==='patch'?admin('bookings/moving',{lock_version:0,starts_at:start,send_change_notification:false},'PATCH'):e==='reassign'?admin('bookings/moving/reassign',{staffId:'r1',notifyCustomer:false}):app.request('/api/liff/booking/moving/reschedule?liffId=liff-a',{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({starts_at:start,lock_version:0})},env(),context())));
 out({t:'D',e,r});expect(r.status,r.body).toBe(409);});
test('D create room over v',async()=>{ready();seed('x','v',start);const r=await text(await create('r1'));expect(r.status,r.body).toBe(409);});
test('D no-op when the patched booking is alone',async()=>{ready();seed('x','r1',start);const r=await text(await admin('bookings/x',{lock_version:0,internal_note:'n'},'PATCH'));expect(r.status,r.body).toBe(200);});

for(const kind of ['v-alone','v-with-room','room-with-v'])for(const when of ['future','past'])for(const what of ['note','price'])test(`C5 ${kind} ${when} edit ${what}`,async()=>{
 ready();two();seed('b1',kind==='room-with-v'?'r1':'v',start);if(kind!=='v-alone')seed('b2',kind==='room-with-v'?'v':'r1',start);
 if(when==='past')vi.setSystemTime(new Date('2027-01-10T08:00:00Z'));
 const r=await text(await admin('bookings/b1',{lock_version:0,...(what==='note'?{internal_note:'memo'}:{price:12000}),send_change_notification:false},'PATCH'));
 out({t:'C5',kind,when,what,r});expect(r.status,r.body).toBe(200);});

for(const e of ['create','patch'])test(`Y2 ${e} r1 while a group r1 is saved in between`,async()=>{ready();store.raw.exec('UPDATE booking_settings SET max_active_bookings_per_friend=50');if(e==='patch')seed('moving','r1');
 const b=store.db.batch.bind(store.db);let hit=0,g:any,fired=false;vi.spyOn(store.db,'batch').mockImplementation((async(s:any)=>{if(hit===1&&!fired){fired=true;g=await text(await group([M('r1'),M('r1')]));}return b(s);}) as any);
 const p=store.db.prepare.bind(store.db);vi.spyOn(store.db,'prepare').mockImplementation((q:string)=>{if(!hit&&(e==='create'?q.includes('INSERT INTO bookings'):q.includes('UPDATE bookings SET')&&q.includes('staff_id = ?')))hit=1;return p(q);});
 const r=await text(await(e==='create'?create('r1'):admin('bookings/moving',{lock_version:0,starts_at:start,send_change_notification:false},'PATCH')));
 out({t:'Y2',e,g:g?.status,r:r.status,ok:feasible(),rows:live().map(x=>[x.staff_id,x.starts_at])});expect(g?.status).toBe(201);expect(feasible()).toBe(true);});

for(let i=0;i<24;i++)test(`R group auto two rooms ${i}`,async()=>{ready();two();vi.spyOn(Math,'random').mockReturnValue((i%12+.5)/12);const members=i<12?[M(),M()]:[M('r1'),M()];
 const prev=await get('group-availability?members='+encodeURIComponent(JSON.stringify(members))+'&startMode=parallel&from=2027-01-10&to=2027-01-10');const pv=await prev.json<any>();
 const offered=pv.data?.slots?.some((s:any)=>Date.parse(s.startsAt)===Date.parse(start));
 const r=await text(await group(members,'parallel'));expect(r.status,r.body).toBe(201);expect(live().map(b=>b.staff_id).sort()).toEqual(['r1','r2']);out({t:'R',i,kind:i<12?'both-auto':'r1+auto',offered,status:r.status,staff:live().map(b=>b.staff_id)});});

for(const at of ['2027-01-10T00:30:00+09:00','2027-01-10T07:00:00+09:00'])for(const entry of ['create','patch','series','move'])test(`legacy ${entry} ${at}`,async()=>{
 ready();seed('legacy','v',at);if(entry==='patch'||entry==='move')seriesRow();
 const r=entry==='create'?await single('r1',at):entry==='patch'?await admin('bookings/moving',{lock_version:0,starts_at:at},'PATCH'):entry==='series'?await series('r1',at):await move(at);
 const b=await r.json<any>();if(entry==='move')expect(b.data.conflicts).toContain('moving');else expect(r.status,JSON.stringify(b)).toBe(409);expect(feasible()).toBe(true);
});
test('offset group persists UTC',async()=>{ready();const r=await group([M('r1'),M('r1')],'sequential','2027-01-10T07:00:00+09:00');expect(r.status).toBe(201);expect(live().every(b=>b.starts_at.endsWith('Z'))).toBe(true);});
for(const entry of ['series','move'])test(`legacy racing ${entry} real room`,async()=>{
 ready();if(entry==='move')seriesRow();
 const prepare=store.db.prepare.bind(store.db);let injected=false;
 vi.spyOn(store.db,'prepare').mockImplementation((sql:string)=>{
  if(!injected&&(entry==='series'?sql.includes('INSERT INTO bookings'):sql.includes('UPDATE bookings SET')&&sql.includes('starts_at=?'))){injected=true;seed('racing','r1','2027-01-10T14:00:00+09:00');}
  return prepare(sql);
 });
 const r=entry==='series'?await series('r1'):await move();const body=await r.json<any>();
 expect(injected).toBe(true);if(entry==='series')expect(r.status).toBe(409);else expect(body.data.conflicts).toContain('moving');expect(feasible()).toBe(true);
});

// 別プランの旧形式の行が、書き込み直前に同じ実部屋へ入る
for(const at of ['2027-01-09T22:00:00.000Z','2027-01-10T05:00:00.000Z'])for(const e of ['create','patch','customer'])for(const menu of ['m','m2'])test(`保存直前の旧表記予約 ${e} ${menu} ${at.slice(8,16)}`,async()=>{
 ready();store.raw.exec("UPDATE booking_settings SET max_active_bookings_per_friend=50;INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('m2','a','別',60,1);INSERT INTO staff_menus(staff_id,menu_id) VALUES('r1','m2')");if(e==='patch')seed('moving','r1');
 const b=store.db.batch.bind(store.db),p=store.db.prepare.bind(store.db);let armed=false,hit=false;
 const inject=()=>{hit=true;seed('x','r1',at);store.raw.prepare("UPDATE bookings SET menu_id=?,starts_at=? WHERE id='x'").run(menu,new Date(Date.parse(at)+9*3600000).toISOString().slice(0,19)+'+09:00');};
 vi.spyOn(store.db,'prepare').mockImplementation((q:string)=>{if(/INSERT INTO bookings\s*\(/.test(q)||/UPDATE bookings SET\s/.test(q)&&/starts_at\s*=\s*\?/.test(q))armed=true;return p(q);});
 vi.spyOn(store.db,'batch').mockImplementation((async(s:any)=>{if(armed&&!hit)inject();return b(s);}) as any);
 const r=await text(await(e==='create'?single('r1',at):e==='patch'?admin('bookings/moving',{lock_version:0,starts_at:at,send_change_notification:false},'PATCH'):post({starts_at:at,staff_id:'r1'},crypto.randomUUID())));
 expect(hit).toBe(true);expect(r.status,r.body).toBe(409);expect(feasible()).toBe(true);});
// メモ・料金だけの変更：旧形式の行・明示した同じ値・守りが残る変更
const j=(utc:string)=>new Date(Date.parse(utc)+9*3600000).toISOString().slice(0,19)+'+09:00';
for(const form of ['Z','j'])for(const kind of ['v-alone','v-with-room','room-with-v'])for(const when of ['future','past'])for(const what of ['note','customer_note','price','policy','same-time','same-all'])
 test(`同じ日時のメモ変更 ${form} ${kind} ${when} ${what}`,async()=>{
  ready();two();seed('b1',kind==='room-with-v'?'r1':'v',start);if(kind!=='v-alone')seed('b2',kind==='room-with-v'?'v':'r1',start);
  if(form==='j')store.raw.prepare('UPDATE bookings SET starts_at=?').run(j(start));
  if(when==='past')vi.setSystemTime(new Date('2027-01-10T08:00:00Z'));
  const body:any={note:{internal_note:'memo'},customer_note:{customer_note:'x'},price:{price:12000},policy:{notification_policy:{day_before:false}},'same-time':{starts_at:j(start),internal_note:'m'},'same-all':{starts_at:start,staff_id:kind==='room-with-v'?'r1':'v',menu_id:'m',price:100}}[what];
  const r=await text(await admin('bookings/b1',{lock_version:0,...body,send_change_notification:false},'PATCH'));
  const row=store.raw.prepare("SELECT starts_at,ends_at,block_ends_at,staff_id FROM bookings WHERE id='b1'").get() as any;
  const audit=store.raw.prepare("SELECT before_json,after_json FROM booking_audit_logs WHERE booking_id='b1' AND action='updated'").get() as any;
  expect(r.status,r.body).toBe(200);expect(Date.parse(row.starts_at)).toBe(Date.parse(start));expect(Date.parse(row.block_ends_at)).toBe(Date.parse(start)+3600000);
 });
for(const form of ['Z','j'])for(const how of ['to-room','to-v','other-menu','time'])test(`実際の予約変更 ${form} ${how} still guarded`,async()=>{
 ready();two();store.raw.exec("INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('m2','a','別',60,1);INSERT INTO staff_menus(staff_id,menu_id) VALUES('r1','m2'),('r2','m2'),('v','m2')");
 seed('x','v',start);seed('y','r2',start);seed('b1','r1',how==='time'?'2027-01-08T05:00:00.000Z':start);if(how!=='time')store.raw.exec("UPDATE bookings SET staff_id='r1' WHERE id='b1'");
 if(form==='j')store.raw.exec("UPDATE bookings SET starts_at='2027-01-10T14:00:00+09:00' WHERE id IN('x','y')");
 const r=await text(await admin('bookings/b1',{lock_version:0,...({'to-room':{staff_id:'r2'},'to-v':{staff_id:'v'},'other-menu':{menu_id:'m2'},time:{starts_at:start}} as any)[how],send_change_notification:false},'PATCH'));
 out({t:'G',form,how,r});expect(r.status,r.body).toBe(409);});
