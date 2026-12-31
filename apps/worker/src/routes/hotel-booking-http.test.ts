import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { issueRoutingToken } from '../features/forms/form-routing/index.js';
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
  registerFixtureWaitlist(app); createModule.registerLiffCreate(app); catalogModule.registerLiffCatalog(app); registerSettings(app); registerLiffChanges(app); registerChangeActions(app); app.route('/',gapModule.bookingGap3);
});
afterEach(async () => { await Promise.allSettled(pending); store.raw.close(); vi.restoreAllMocks(); vi.useRealTimers(); });

const parityFile = resolve(import.meta.dirname, 'fixtures/hotel-booking-parity.json');
for (const style of ['standard','salon','consult','lesson','restaurant','hotel']) {
  for (const mode of ['fixed','free','inquiry']) {
    test(`未登録${style}の${mode}を変更前のHTTP応答・保存行と比較する`, async () => {
      store.raw.prepare('UPDATE account_styles SET style=?').run(style);
      if (style !== 'hotel') setting();
      store.raw.prepare('UPDATE menus SET price_mode=?,base_price=?').run(mode,mode === 'fixed' ? 11000 : 0);
      const catalog = await get('menus/m/staff');
      const cost = await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}`);
      const result = await post({});
      const actual = { catalog: { status: catalog.status, body: await catalog.json<any>() }, cost: { status: cost.status, body: await cost.json<any>() },
        create: { status: result.status, body: await result.json<any>() }, rows: store.raw.prepare('SELECT * FROM bookings').all() };
      expect(result.status).toBe(201);
      const key = style+':'+mode;
      if (process.env.HOTEL_PARITY_RECORD) {
        let data: Record<string,unknown> = {}; try { data = JSON.parse(readFileSync(parityFile,'utf8')); } catch { /* 初回は空から記録する。 */ }
        data[key] = actual; writeFileSync(parityFile, JSON.stringify(data,null,2)+'\n');
      } else expect(actual).toEqual(JSON.parse(readFileSync(parityFile,'utf8'))[key]);
    });
  }
}

function compareParity(key: string, actual: unknown) {
  if (process.env.HOTEL_PARITY_RECORD) {
    let data: Record<string,unknown> = {}; try { data = JSON.parse(readFileSync(parityFile,'utf8')); } catch { /* 初回は空から記録する。 */ }
    data[key] = actual; writeFileSync(parityFile, JSON.stringify(data,null,2)+'\n');
  } else expect(actual).toEqual(JSON.parse(readFileSync(parityFile,'utf8'))[key]);
}
function formVersion(layout?: unknown) {
  store.raw.exec("INSERT INTO forms(id,name,is_active,status) VALUES ('form','予約',0,'active')");
  store.raw.prepare(`INSERT INTO form_versions(id,form_id,version_number,source_content_revision,name,save_to_metadata,published_at,created_at,layout)
    VALUES ('version','form',1,1,'予約',0,'2027-01-01','2027-01-01',?)`).run(layout ? JSON.stringify(layout) : null);
}
for (const style of ['standard','salon','consult','lesson','restaurant','hotel']) {
  for (const variant of ['addon','routing','waitlist','entitlement','reschedule','paid-edit','no-rate-tables']) {
    test(`未登録${style}の${variant}を変更前のHTTP口・保存行と比較する`, async () => {
      store.raw.prepare('UPDATE account_styles SET style=?').run(style);
      if (style !== 'hotel') setting();
      const body: Record<string,unknown> = { staff_id: 'r1' };
      if (variant === 'addon') {
        store.raw.exec(`INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price,addon_only) VALUES ('breakfast','a','朝食',30,2200,1);
          UPDATE menus SET addon_menu_ids_json='["breakfast"]',price_mode='free',base_price=0 WHERE id='m';
          UPDATE staff_menus SET override_price=5000 WHERE staff_id='r1'`);
        body.addonIds=['breakfast'];
      }
      if (variant === 'routing') {
        formVersion(); store.raw.exec("UPDATE staff SET is_designation_optional=0 WHERE id='r1'");
        body.routingToken=await issueRoutingToken(store.db,{account:'a',friend:'f',formId:'form',versionId:'version',blockId:'block',target:{menuId:'m',staffId:'r1'},matchedIndex:0,exp:Date.now()+3600000});
      }
      if (variant === 'waitlist') {
        store.raw.exec(`INSERT INTO booking_waitlist(id,line_account_id,friend_id,menu_id,staff_id,identity_key,starts_at,ends_at,block_ends_at,status,hold_expires_at)
          VALUES ('waiting','a','f','m','r1','f','2027-01-10T05:00:00Z','2027-01-10T06:00:00Z','2027-01-10T06:00:00Z','invited','2027-01-02T00:00:00Z')`);
        body.waitlist_id='waiting';
      }
      if (variant === 'entitlement') {
        store.raw.exec(`INSERT INTO booking_entitlements(id,line_account_id,friend_id,menu_id,kind,name,remaining,valid_from,expires_at,created_at,updated_at)
          VALUES ('pass','a','f','m','ticket','回数券',2,'2027-01-01','2027-02-01','2027-01-01','2027-01-01')`);
        body.entitlement_id='pass';
      }
      if (variant === 'paid-edit') store.raw.exec(`INSERT INTO booking_payment_configs(line_account_id,mode,provider,hold_minutes,created_at,updated_at)
        VALUES ('a','online','stripe',30,'2027-01-01','2027-01-01')`);
      const created=await post(body); const response=await created.json<any>();
      expect({status:created.status,body:response}).toMatchObject({status:201});
      const extra: unknown[]=[];
      if (variant === 'reschedule') {
        store.raw.exec("UPDATE menus SET base_price=99000; UPDATE staff_menus SET override_price=99000");
        const change=await app.request(`/api/liff/booking/${response.booking_id}/reschedule?liffId=liff-a`,{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({starts_at:'2027-01-11T05:00:00Z',lock_version:0})},env(),context());
        extra.push({status:change.status,body:await change.json<any>()});expect(change.status).toBe(200);
      }
      if (variant === 'paid-edit') {
        const change=await app.request(`/api/booking/admin/bookings/${response.booking_id}?account_id=a`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({lock_version:0,internal_note:'確認済み'})},env(),context());
        extra.push({status:change.status,body:await change.json<any>()});expect(change.status).toBe(200);
      }
      compareParity(style+':'+variant,{status:created.status,body:response,extra,rows:store.raw.prepare('SELECT * FROM bookings').all(),
        payments:store.raw.prepare('SELECT * FROM booking_payments').all(),addons:store.raw.prepare('SELECT * FROM booking_addons').all(),
        uses:store.raw.prepare('SELECT * FROM booking_entitlement_uses').all(),waitlist:store.raw.prepare('SELECT * FROM booking_waitlist').all()});
    });
  }
}

test('設定は同店のIDだけ保存し、公開オフでもIDを保持し権限を守る', async () => {
  const url = '/api/booking/admin/hotel-omakase-setting?account_id=a';
  const put = (body: unknown) => app.request(url,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},env(),context());
  expect((await put({omakaseStaffId:'',enabled:true})).status).toBe(422);
  expect((await put({omakaseStaffId:'missing',enabled:true})).status).toBe(422);
  expect((await put({omakaseStaffId:'v',enabled:false})).status).toBe(200);
  expect(await (await app.request(url,{},env(),context())).json<any>()).toMatchObject({data:{omakaseStaffId:'v',enabled:false}});
  role.readOnly = true; expect((await put({omakaseStaffId:'r1',enabled:true})).status).toBe(403);
  role.role='staff'; expect((await app.request(url,{},env(),context())).status).toBe(403);
  role.viewPermissionKeys=['/booking/menus']; expect((await app.request(url,{},env(),context())).status).toBe(200);
});

test('登録済みホテルは名前と表示印を見ずに仮枠だけを正規化する', async () => {
  setting();
  store.raw.exec("UPDATE staff SET display_name='指定なし' WHERE id='r1'; UPDATE staff SET display_name='フロントで決めます' WHERE id='v'");
  const response = await get('menus/m/staff');
  expect((await response.json<any>()).staff.map((s: {id:string;is_designation_optional:number}) => [s.id,s.is_designation_optional]))
    .toEqual([['v',1],['r1',0],['r2',0]]);
  store.raw.exec("UPDATE account_settings SET value='false' WHERE key='hotel_omakase_enabled'");
  expect((await (await get('menus/m/staff')).json<any>()).staff.map((s: {id:string})=>s.id)).toEqual(['r1','r2']);
});

test('無印も実部屋の料金を使い、印ありは日別額を守り再送しても増えない', async () => {
  setting();
  const legacy = await post({}); expect(legacy.status).toBe(201);
  expect(store.raw.prepare('SELECT staff_id,price_at_booking FROM bookings').get()).toMatchObject({staff_id:expect.stringMatching(/^r[12]$/),price_at_booking:expect.any(Number)});
  store.raw.exec('UPDATE booking_settings SET max_active_bookings_per_friend=10');
  const next = '2027-01-11T05:00:00.000Z';
  store.raw.exec("INSERT INTO booking_daily_rates(id,line_account_id,menu_id,staff_id,target_date,price) VALUES ('rate','a','m','r1','2027-01-11',17000)");
  const estimate = await get(`cost-estimate?menu_id=m&staff_id=r1&starts_at=${next}&include_hotel_quote=1`);
  const data = (await estimate.json<any>()).data;
  expect(data.quote).toMatchObject({staff_id:'r1',unit_price:17000,total_price:18100});
  const body = { staff_id:'r1',starts_at:next,expected_quote:data.quote };
  const saved = await post(body,'quoted'); expect({status:saved.status,body:await saved.clone().json<any>()}).toMatchObject({status:201});
  const first = await saved.json<any>();
  expect(store.raw.prepare("SELECT price_at_booking,menu_snapshot_json FROM bookings WHERE staff_id='r1' AND starts_at='2027-01-11T05:00:00.000Z'").get()).toMatchObject({price_at_booking:18100});
  expect(JSON.parse((store.raw.prepare("SELECT menu_snapshot_json FROM bookings WHERE staff_id='r1' AND starts_at='2027-01-11T05:00:00.000Z'").get() as {menu_snapshot_json:string}).menu_snapshot_json)).toMatchObject({name:'宿泊',pricing_breakdown:{unit_price:17000}});
  expect(await (await post(body,'quoted')).json<any>()).toEqual(first);
  expect((store.raw.prepare('SELECT COUNT(*) n FROM bookings').get() as {n:number}).n).toBe(2);
  expect(store.raw.prepare("SELECT value FROM account_settings WHERE key='hotel_quote_present_liff_count'").get()).toEqual({value:'1'});
});

test('無印の日別料金と印ありの終了時刻のずれを409で止め固定キーで再送できる', async () => {
  setting();
  store.raw.exec("INSERT INTO booking_daily_rates(id,line_account_id,menu_id,staff_id,target_date,price) VALUES ('rate','a','m','r1','2027-01-10',17000)");
  const missing = await post({}); expect(missing.status).toBe(409);
  expect(await missing.json<any>()).toMatchObject({error:'quote_changed',reason:'quote_required_for_daily_rate'});
  const quote = (await (await get(`cost-estimate?menu_id=m&staff_id=r1&starts_at=${start}`)).json<any>()).data.quote;
  const wrong = await post({staff_id:'r1',expected_quote:{...quote,ends_at:'2027-01-10T09:00:00Z'}});
  expect(wrong.status).toBe(409);
  expect((await post({staff_id:'r1',expected_quote:quote})).status).toBe(201);
});

test('実部屋0室では仮枠だけで見積や申込を通さない', async () => {
  setting(); store.raw.exec("UPDATE staff SET is_active=0 WHERE id!='v'");
  expect((await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}`)).status).toBe(409);
  expect((await post({})).status).toBe(409);
  expect(atStart(await(await get(calendar)).json())?.remaining??0).toBe(0);
  expect(atStart(await(await get(calendar.replace('&staff_id=v',''))).json())?.remaining??0).toBe(0);
});

test('末尾部屋を候補から消さず、おまかせカレンダーは実部屋満室で満室になる', async () => {
  setting();
  const path = 'availability?menu_id=m&from=2027-01-10&to=2027-01-10';
  const all = await get(path);
  const rows = (await all.json<any>()).by_staff;
  expect(rows.find((r: {staff_id:string})=>r.staff_id==='r2').slots.length).toBeGreaterThan(0);
  for (const id of ['r1','r2']) store.raw.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES (?,'a','f','m',?,'2027-01-10T00:00:00Z','2027-01-11T00:00:00Z','2027-01-11T00:00:00Z','confirmed',10000,'2027-01-01')`).run(id,id);
  const virtual = (await (await get(path+'&staff_id=v')).json<any>()).by_staff[0];
  expect(virtual.slots.filter((s:{startUtc:string;remaining:number})=>Date.parse(s.startUtc)>=Date.parse('2027-01-10T00:00:00Z')&&s.remaining>0)).toEqual([]);
});

test.each([false,true])('自動割当設定に関わらず空いた実部屋の料金を保存する（自動割当=%s）', async automatic => {
  setting();
  if (automatic) store.raw.exec(`INSERT INTO account_settings(id,line_account_id,key,value) VALUES ('auto','a','booking_auto_assign','true')`);
  store.raw.exec(`UPDATE staff_menus SET override_price=11000 WHERE staff_id='r1';
    INSERT INTO bookings(id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES ('occupied','a','other','m','r1','2027-01-10T05:00:00Z','2027-01-10T06:00:00Z','2027-01-10T06:00:00Z','confirmed',11000,'2027-01-01')`);
  const response = await post({}); expect(response.status).toBe(201);
  expect(store.raw.prepare("SELECT staff_id,price_at_booking FROM bookings WHERE friend_id='f'").get())
    .toEqual({staff_id:'r2',price_at_booking:58000});
});

test('おまかせ見積は自動割当オフでも実部屋を提示し、申込時には同じ部屋を保持する',async()=>{
  setting();
  const quote=(await (await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}`)).json<any>()).data.quote;
  expect(quote.staff_id).not.toBe('v');expect(quote.nomination_fee).toBe(0);
  const saved=await post({expected_quote:quote});expect(saved.status).toBe(201);
  expect(store.raw.prepare('SELECT staff_id,price_at_booking,nominated,nomination_fee_at_booking FROM bookings').get())
    .toEqual({staff_id:quote.staff_id,price_at_booking:quote.total_price,nominated:0,nomination_fee_at_booking:0});
});

test('キャンセル待ちの本人の押さえを除外し、仮枠から実部屋へ同じ取引で引き継ぐ',async()=>{
  setting();
  store.raw.exec(`INSERT INTO booking_waitlist(id,line_account_id,friend_id,menu_id,staff_id,identity_key,starts_at,ends_at,block_ends_at,status,hold_expires_at)
    VALUES ('waiting','a','f','m','v','f','2027-01-10T05:00:00Z','2027-01-10T06:00:00Z','2027-01-10T06:00:00Z','invited','2027-01-02T00:00:00Z')`);
  const estimate=await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}&waitlist_id=waiting`);
  expect(estimate.status).toBe(200);
  const quote=(await estimate.json<any>()).data.quote;
  const saved=await post({waitlist_id:'waiting',expected_quote:quote});
  expect({status:saved.status,body:await saved.clone().json<any>()}).toMatchObject({status:201});
  expect(store.raw.prepare("SELECT status,staff_id FROM booking_waitlist WHERE id='waiting'").get()).toEqual({status:'converted',staff_id:quote.staff_id});
});

test('分岐フォームの実部屋指定は表示印が1でも指名料を付けない',async()=>{
  setting();formVersion();
  const token=await issueRoutingToken(store.db,{account:'a',friend:'f',formId:'form',versionId:'version',blockId:'block',target:{menuId:'m',staffId:'r1'},matchedIndex:0,exp:Date.now()+3600000});
  const quote=(await (await get(`cost-estimate?menu_id=m&staff_id=r1&starts_at=${start}&routing_token=${encodeURIComponent(token)}`)).json<any>()).data.quote;
  expect(quote.nomination_fee).toBe(0);
  expect((await post({staff_id:'r1',routingToken:token,expected_quote:quote})).status).toBe(201);
  expect(store.raw.prepare('SELECT price_at_booking,nomination_fee_at_booking FROM bookings').get()).toEqual({price_at_booking:14000,nomination_fee_at_booking:0});
});

test('回答済みフォームの固定キーは見積が409でも失われず訂正後に1件だけ保存する',async()=>{
  setting();
  const layout={version:2,sections:[{id:'section',blocks:[{id:'booking',kind:'input',type:'booking',name:'visit',label:'予約',booking:{kind:'people',menuId:'m',staffId:'r1',allowMenuSelection:false,daysAhead:14}}]}]};
  formVersion(layout);
  store.raw.exec("INSERT INTO form_accounts(form_id,line_account_id) VALUES ('form','a')");
  store.raw.prepare(`INSERT INTO form_submissions(id,form_id,friend_id,form_version_id,data) VALUES ('answer','form','f','version',?)`)
    .run(JSON.stringify({visit:{kind:'people',menuId:'m',staffId:'r1',startsAt:start}}));
  store.raw.exec(`INSERT INTO form_submit_claims(line_account_id,form_id,friend_id,idempotency_key,request_hash,status,submission_id,owner,created_at,updated_at,expires_at)
    VALUES ('a','form','f','submitted','hash','completed','answer','owner','2027-01-01','2027-01-01','2027-01-02')`);
  const source={formId:'form',blockId:'booking',submissionKey:'submitted'};
  const quote=(await (await get(`cost-estimate?menu_id=m&staff_id=r1&starts_at=${start}`)).json<any>()).data.quote;
  expect((await post({formAnswer:source,expected_quote:{...quote,total_price:1}})).status).toBe(409);
  const result=await post({formAnswer:source,expected_quote:quote});expect({status:result.status,body:await result.clone().json<any>()}).toMatchObject({status:201});
  expect((await post({formAnswer:source,expected_quote:quote})).status).toBe(201);
  expect(store.raw.prepare('SELECT COUNT(*) n FROM bookings').get()).toEqual({n:1});
  const key=store.raw.prepare('SELECT key FROM booking_idempotency_keys').get();
  expect(key).toMatchObject({key:expect.stringMatching(/^form_/)});
});

for (const change of ['daily','settings','capacity']) test(`保存直前の${change}変更は原子的に止まり仮キーを解放する`,async()=>{
  setting();
  const quote=(await (await get(`cost-estimate?menu_id=m&staff_id=r1&starts_at=${start}`)).json<any>()).data.quote;
  const original=store.db.prepare.bind(store.db);let armed=true;
  store.db.prepare=(query:string)=>{
    if(armed&&/INSERT INTO bookings\s/.test(query)) {
      armed=false;
      if(change==='daily')store.raw.exec("INSERT INTO booking_daily_rates(id,line_account_id,menu_id,staff_id,target_date,price) VALUES ('changed','a','m','r1','2027-01-10',99000)");
      if(change==='settings')store.raw.exec('UPDATE booking_settings SET version=version+1');
      if(change==='capacity')for(const id of ['u1','u2'])store.raw.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at) VALUES (?,'a','other','m','v','2027-01-10T05:00:00Z','2027-01-10T06:00:00Z','2027-01-10T06:00:00Z','confirmed',11000,'2027-01-01')`).run(id);
    }
    return original(query);
  };
  const saved=await post({staff_id:'r1',expected_quote:quote});
  expect(saved.status).toBe(409);
  expect(store.raw.prepare("SELECT COUNT(*) n FROM bookings WHERE friend_id='f'").get()).toEqual({n:0});
  expect(store.raw.prepare('SELECT COUNT(*) n FROM booking_idempotency_keys').get()).toEqual({n:0});
});

test('ホテルの複数人・繰り返し作成は409で閉じ、予約を増やさない',async()=>{
  setting();for(const body of [{members:[]},{recurrence:{}}])expect((await post(body)).status).toBe(409);
  expect(store.raw.prepare('SELECT COUNT(*) n FROM bookings').get()).toEqual({n:0});
});

test('実部屋の残り1枠を本人の招待が押さえていても見積と確定が通る',async()=>{
  setting();store.raw.exec("UPDATE staff SET is_active=0 WHERE id='r2'");
  store.raw.exec(`INSERT INTO booking_waitlist(id,line_account_id,friend_id,menu_id,staff_id,identity_key,starts_at,ends_at,block_ends_at,status,hold_expires_at)
    VALUES ('waiting','a','f','m','r1','f','2027-01-10T05:00:00Z','2027-01-10T06:00:00Z','2027-01-10T06:00:00Z','invited','2027-01-02T00:00:00Z')`);
  const estimate=await get(`cost-estimate?menu_id=m&staff_id=r1&starts_at=${start}&waitlist_id=waiting`);
  expect(estimate.status).toBe(200);
  const quote=(await estimate.json<any>()).data.quote;
  expect((await post({staff_id:'r1',waitlist_id:'waiting',expected_quote:quote})).status).toBe(201);
});

test('部屋未定が最後の残室を使うと全候補を止め、末尾を恣意的に削らない',async()=>{
  setting();
  store.raw.exec(`INSERT INTO bookings(id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES ('unassigned','a','other','m','v','2027-01-10T05:00:00Z','2027-01-10T06:00:00Z','2027-01-10T06:00:00Z','confirmed',11000,'2027-01-01')`);
  const url='availability?menu_id=m&from=2027-01-10&to=2027-01-10';
  let rows=(await (await get(url)).json<any>()).by_staff;
  const has=(data: typeof rows,id:string)=>data.find((r:{staff_id:string})=>r.staff_id===id)?.slots.some((s:{startUtc:string;remaining:number})=>Date.parse(s.startUtc)===Date.parse(start)&&s.remaining>0);
  expect(has(rows,'r1')).toBe(false);expect(has(rows,'r2')).toBe(false);
  store.raw.exec(`INSERT INTO bookings(id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES ('occupied','a','other','m','r1','2027-01-10T05:00:00Z','2027-01-10T06:00:00Z','2027-01-10T06:00:00Z','confirmed',11000,'2027-01-01')`);
  rows=(await (await get(url)).json<any>()).by_staff;
  expect(has(rows,'r2')).toBe(false);
  expect((await post({staff_id:'r2'})).status).toBe(409);
});

test('全体の店舗門番を通す設定APIは別店舗を403にする',async()=>{
  const {default:booking}=await import('./booking.js');
  const full=new Hono<Env>();full.use('*',async(c,next)=>{c.set('staff',role);return next();});full.route('/',booking);
  const response=await full.request('/api/booking/admin/hotel-omakase-setting?account_id=other',{},env(),context());
  expect(response.status).toBe(403);
});

test('10室中9室と部屋未定1件で10件目を止め、共有する特別室専用プランも安全側に止める',async()=>{
  setting();for(let n=3;n<=10;n++)room('r'+n,14000+n);
  store.raw.exec(`INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES ('suite','a','特別プラン',60,58000);
    INSERT INTO staff_menus(staff_id,menu_id,override_price) VALUES ('r10','suite',58000);
    INSERT INTO bookings(id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
      VALUES ('unassigned','a','other','m','v','2027-01-10T05:00:00Z','2027-01-10T06:00:00Z','2027-01-10T06:00:00Z','confirmed',11000,'2027-01-01')`);
  const suite=await post({menu_id:'suite',staff_id:'r10'});expect(suite.status).toBe(409);
  store.raw.exec("UPDATE bookings SET status='cancelled' WHERE friend_id='f'");
  for(let n=1;n<=9;n++)store.raw.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES (?,'a','other','m',?,'2027-01-10T05:00:00Z','2027-01-10T06:00:00Z','2027-01-10T06:00:00Z','confirmed',11000,'2027-01-01')`).run('b'+n,'r'+n);
  expect((await post({staff_id:'r10'},'last-room')).status).toBe(409);
});

test('仮枠設定の変更は予約設定の版も進め、見積中の設定変更を検知できる',async()=>{
  const before=(store.raw.prepare("SELECT version FROM booking_settings WHERE id='settings'").get() as {version:number}).version;
  const response=await app.request('/api/booking/admin/hotel-omakase-setting?account_id=a',{
    method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({omakaseStaffId:'v',enabled:false}),
  },env(),context());
  expect(response.status).toBe(200);
  expect(store.raw.prepare("SELECT version FROM booking_settings WHERE id='settings'").get()).toEqual({version:before+1});
});

test('移行件数の記録が失敗しても金額照合と予約保存を続ける',async()=>{
  setting();const prepare=store.db.prepare.bind(store.db);
  store.db.prepare=(query:string)=>{
    if(query.includes('INSERT INTO account_settings'))throw new Error('measurement unavailable');
    return prepare(query);
  };
  expect((await post({})).status).toBe(201);
  expect(store.raw.prepare('SELECT staff_id,price_at_booking FROM bookings').get()).toMatchObject({staff_id:expect.stringMatching(/^r[12]$/),price_at_booking:expect.any(Number)});
});

test('仮枠からの招待引継ぎ中に料金が変わった時は押さえを元の仮枠へ戻す',async()=>{
  setting();
  store.raw.exec(`INSERT INTO booking_waitlist(id,line_account_id,friend_id,menu_id,staff_id,identity_key,starts_at,ends_at,block_ends_at,status,hold_expires_at)
    VALUES ('waiting','a','f','m','v','f','2027-01-10T05:00:00Z','2027-01-10T06:00:00Z','2027-01-10T06:00:00Z','invited','2027-01-02T00:00:00Z')`);
  const quote=(await (await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}&waitlist_id=waiting`)).json<any>()).data.quote;
  const prepare=store.db.prepare.bind(store.db);let armed=true;
  store.db.prepare=(query:string)=>{
    if(armed&&/INSERT INTO bookings\s/.test(query)){
      armed=false;store.raw.prepare(`INSERT INTO booking_daily_rates(id,line_account_id,menu_id,staff_id,target_date,price) VALUES ('changed','a','m',?,'2027-01-10',99000)`).run(quote.staff_id);
    }
    return prepare(query);
  };
  expect((await post({waitlist_id:'waiting',expected_quote:quote})).status).toBe(409);
  expect(store.raw.prepare("SELECT status,staff_id FROM booking_waitlist WHERE id='waiting'").get()).toEqual({status:'invited',staff_id:'v'});
  expect(store.raw.prepare('SELECT COUNT(*) n FROM bookings').get()).toEqual({n:0});
});

test('日時不正と追加専用メニューは見積を呼ぶ前に従来の入力エラーで止める',async()=>{
  setting();
  expect((await post({starts_at:'invalid',expected_quote:{}})).status).toBe(422);
  store.raw.exec("UPDATE menus SET addon_only=1 WHERE id='m'");
  expect((await post({expected_quote:{}})).status).toBe(400);
  expect((await get(`cost-estimate?menu_id=m&staff_id=r1&starts_at=${start}`)).status).toBe(400);
});

test('28日表示の定員と日別単価は枠ごとのD1往復を増やさず返す',async()=>{
  setting();const prepare=store.db.prepare.bind(store.db);let reads=0;
  store.db.prepare=(query:string)=>{reads++;return prepare(query);};
  const response=await get('availability?menu_id=m&staff_id=r1&from=2027-01-10&to=2027-02-06');
  expect(response.status).toBe(200);
  const data=await response.json<any>();
  expect(Object.keys(data.by_staff[0].daily_prices)).toHaveLength(28);
  expect(reads).toBeLessThan(500);
});

function occupy(id:string, staff:string) {
  store.raw.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES (?,'a','other','m',?,'2027-01-10T05:00:00Z','2027-01-10T06:00:00Z','2027-01-10T06:00:00Z','confirmed',11000,'2027-01-01')`).run(id,staff);
}
function invitation(status='invited',staff='v') {
  store.raw.prepare(`INSERT INTO booking_waitlist(id,line_account_id,friend_id,menu_id,staff_id,identity_key,starts_at,ends_at,block_ends_at,status,hold_expires_at)
    VALUES ('waiting','a','f','m',?,'friend:f','2027-01-10T05:00:00Z','2027-01-10T06:00:00Z','2027-01-10T06:00:00Z',?,'2027-01-02T00:00:00Z')`).run(staff,status);
}
const calendar='availability?menu_id=m&staff_id=v&from=2027-01-10&to=2027-01-10';
const atStart=(body:any)=>body.by_staff[0]?.slots.find((s:any)=>Date.parse(s.startUtc)===Date.parse(start));

test('残存する部屋未定があれば印なしも印付きも安全側に満席にする',async()=>{
  setting();occupy('unassigned','v');
  expect(atStart(await (await get(calendar)).json())?.remaining??0).toBe(0);
  expect(atStart(await (await get(calendar+'&include_hotel_quote=1')).json())).toMatchObject({remaining:0});
  expect((await post({})).status).toBe(409);
});

test('満室のおまかせは待ちへ登録でき、部屋が空くまで案内しない',async()=>{
  const {registerWaitlistLiff}=await import('./booking/register-waitlist-liff.js');registerWaitlistLiff(app);
  const {promoteBookingWaitlist}=await import('../features/booking/booking-waitlist/index.js');
  setting();occupy('b1','r1');occupy('b2','r2');
  const response=await app.request('/api/liff/booking/waitlist?liffId=liff-a',{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({menu_id:'m',staff_id:'v',starts_at:start})},env(),context());
  expect(response.status).toBe(201);
  expect(await promoteBookingWaitlist(store.db,{lineAccountId:'a',staffId:'v',startsAt:start})).toMatchObject({promoted:false,reason:'unavailable'});
  store.raw.exec("UPDATE bookings SET status='cancelled' WHERE id='b2'");
  expect(await promoteBookingWaitlist(store.db,{lineAccountId:'a',staffId:'v',startsAt:start})).toMatchObject({promoted:true});
  const id=(await response.json<any>()).id;
  const estimate=await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}&waitlist_id=${id}`);
  expect(estimate.status).toBe(200);
  expect((await post({waitlist_id:id,expected_quote:(await estimate.json<any>()).data.quote})).status).toBe(201);
});

test('部屋未定だけで満席の暦から待ちに登録し、仮枠が空いてから1通ぶん案内する',async()=>{
  const {registerWaitlistLiff}=await import('./booking/register-waitlist-liff.js');registerWaitlistLiff(app);
  const {promoteBookingWaitlist}=await import('../features/booking/booking-waitlist/index.js');
  setting();occupy('unassigned','v');
  expect(atStart(await (await get(calendar)).json())?.remaining??0).toBe(0);
  expect((await post({})).status).toBe(409);
  const response=await app.request('/api/liff/booking/waitlist?liffId=liff-a',{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({menu_id:'m',staff_id:'v',starts_at:start})},env(),context());
  expect(response.status).toBe(201);
  const slot={lineAccountId:'a',staffId:'v',startsAt:start};
  expect(await promoteBookingWaitlist(store.db,slot)).toMatchObject({promoted:false,reason:'unavailable'});
  expect(store.raw.prepare("SELECT count(*) n FROM booking_waitlist WHERE status='invited'").get()).toEqual({n:0});
  store.raw.exec("UPDATE bookings SET status='cancelled' WHERE id='unassigned'");
  expect(await promoteBookingWaitlist(store.db,slot)).toMatchObject({promoted:true});
  expect(store.raw.prepare("SELECT count(*) n FROM booking_waitlist WHERE status='invited' AND notification_retry_key IS NOT NULL AND notified_at IS NULL").get()).toEqual({n:1});
  expect(await promoteBookingWaitlist(store.db,slot)).toMatchObject({promoted:false});
});

test.each(['v','r2'])('仮枠の招待が最後の1室を押さえていると他人の%s申込は通らない',async staff=>{
  setting();occupy('b1','r1');invitation();
  store.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES ('g','U2','a')");
  // 招待は別人のものにし、申込者の自己除外を適用させない。
  store.raw.exec("UPDATE booking_waitlist SET friend_id='g',identity_key='friend:g'");
  expect(atStart(await (await get(calendar+'&include_hotel_quote=1')).json())?.remaining??0).toBe(0);
  const response=await post({staff_id:staff,expected_quote:{staff_id:staff}});
  expect(response.status).toBe(409);
  expect(store.raw.prepare("SELECT COUNT(*) n FROM bookings WHERE friend_id='f'").get()).toEqual({n:0});
});

test('仮枠の招待は本人の見積だけから除かれ、最後の実部屋を確定できる',async()=>{
  setting();occupy('b1','r1');invitation();
  const estimate=await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}&waitlist_id=waiting`);
  expect(estimate.status).toBe(200);
  const quote=(await estimate.json<any>()).data.quote;expect(quote.staff_id).toBe('r2');
  expect((await post({waitlist_id:'waiting',expected_quote:quote})).status).toBe(201);
});

test('無印の自動割当も決めた実部屋の料金を保存する',async()=>{
  setting();store.raw.exec("INSERT INTO account_settings(id,line_account_id,key,value) VALUES ('auto','a','booking_auto_assign','true');UPDATE staff_menus SET override_price=11000 WHERE staff_id='r2'");
  const q=(await(await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}`)).json<any>()).data.quote;
  expect((await post({})).status).toBe(201);
  const row=store.raw.prepare('SELECT staff_id,price_at_booking FROM bookings').get() as any;
  expect(['r1','r2']).toContain(row.staff_id);expect(row.price_at_booking).toBe(row.staff_id==='r1'?14000:11000);
});

test('実部屋価格が保存直前に変われば409で仮キーも解放する',async()=>{
  setting();const prepare=store.db.prepare.bind(store.db);let armed=true;
  store.db.prepare=(sql:string)=>{if(armed&&/INSERT INTO bookings\s/.test(sql)){armed=false;store.raw.exec("UPDATE staff_menus SET override_price=99000 WHERE staff_id<>'v'");}return prepare(sql);};
  const response=await post({});expect(response.status).toBe(409);
  expect(store.raw.prepare('SELECT COUNT(*) n FROM bookings').get()).toEqual({n:0});
  expect(store.raw.prepare('SELECT COUNT(*) n FROM booking_idempotency_keys').get()).toEqual({n:0});
});

test('保存済み202の救出は同じ見積を返して予約を増やさない',async()=>{
  setting();const quote=(await (await get(`cost-estimate?menu_id=m&staff_id=r1&starts_at=${start}`)).json<any>()).data.quote;
  const first=await post({staff_id:'r1',expected_quote:quote});expect(first.status).toBe(201);
  const saved=await first.json<any>();
  store.raw.prepare("UPDATE booking_idempotency_keys SET response_status=202,response_body=?").run(JSON.stringify({booking_id:saved.booking_id,quote}));
  const replay=await post({staff_id:'r1',expected_quote:quote});expect(replay.status).toBe(201);
  expect((await replay.json<any>()).quote).toEqual(quote);
  expect(store.raw.prepare('SELECT COUNT(*) n FROM bookings').get()).toEqual({n:1});
});

test('ホテル設定の権限はメニューの権限に接続する',async()=>{
  const {permissionForApiPath}=await import('../middleware/auth/permissions/auth.js');
  expect(permissionForApiPath('/api/booking/admin/hotel-omakase-setting')).toBe('/booking/menus');
});

test.each(['r1','__none__'])('未来の部屋未定がある間は仮枠を%sへ替えない',async id=>{
  setting();occupy('unassigned','v');
  const response=await app.request('/api/booking/admin/hotel-omakase-setting?account_id=a',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({omakaseStaffId:id,enabled:true})},env(),context());
  expect(response.status).toBe(409);
  expect((store.raw.prepare("SELECT value FROM account_settings WHERE key='hotel_omakase_staff_id'").get() as any).value).toBe('v');
});

test('D1で10室・28日のおまかせ暦の読取予算と過去300件の影響を測る',async()=>{
  vi.useRealTimers();
  const {Miniflare}=await import('miniflare');
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB']});
  try {
    const db=await mf.getD1Database('DB');
    const statements:string[]=[];let current='';
    for(const line of readFileSync(resolve(import.meta.dirname,'../../../../packages/db/bootstrap.sql'),'utf8').split(/\r?\n/)){
      if(!current&&(!line.trim()||line.trimStart().startsWith('--')))continue;
      current+=line+'\n';
      if(/^\s*CREATE\s+TRIGGER\b/i.test(current)?/\bEND\s*;\s*$/i.test(current):/;\s*$/.test(current)){statements.push(current.trim());current='';}
    }
    expect(current.trim()).toBe('');
    for(let i=0;i<statements.length;i+=100)await db.batch(statements.slice(i,i+100).map(q=>db.prepare(q)));
    setting();for(let i=3;i<=10;i++)room('r'+i);
    store.raw.exec('UPDATE menus SET duration_minutes=600');
    const tables=['line_accounts','friends','account_styles','account_settings','booking_settings','booking_business_hours','menus','staff','staff_menus','staff_availability_rules'];
    for(const table of tables){
      const generated=new Set((store.raw.prepare(`SELECT name FROM pragma_table_xinfo('${table}') WHERE hidden IN (2,3)`).all() as {name:string}[]).map(r=>r.name));
      const inserts=(store.raw.prepare(`SELECT * FROM ${table}`).all() as Record<string,any>[]).map(row=>{
        const keys=Object.keys(row).filter(k=>!generated.has(k));
        return db.prepare(`INSERT INTO ${table}(${keys.map(k=>`"${k}"`).join(',')}) VALUES (${keys.map(()=>'?').join(',')})`).bind(...keys.map(k=>row[k]));
      });
      if(inserts.length)await db.batch(inserts);
    }
    const samples:{history:number;quoted:boolean;reads:number;rows:number}[]=[];
    for(const history of [0,300]){
      if(history){const inserts=Array.from({length:history},(_,i)=>db.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
        VALUES (?,'a','f','m',?,'2026-01-01T00:00:00Z','2026-01-01T10:00:00Z','2026-01-01T10:00:00Z','confirmed',11000,'2026-01-01')`).bind('old'+i,'r'+(i%10+1)));
        for(let i=0;i<inserts.length;i+=100)await db.batch(inserts.slice(i,i+100));}
      for (const quoted of [false, true]) {
      let reads=0,rows=0;
      const wrap=(statement:any,sql:string):any=>new Proxy(statement,{get(target,key){
        if(key==='bind')return (...args:any[])=>wrap(target.bind(...args),sql);
        if(key==='all'||key==='first')return async (...args:any[])=>{
          const result=await target.all();reads++;rows+=result.meta.rows_read;
          return key==='all'?result:args[0]?result.results[0]?.[args[0]]??null:result.results[0]??null;
        };
        const value=target[key];return typeof value==='function'?value.bind(target):value;
      }});
      store.db={prepare:(q:string)=>wrap(db.prepare(q),q),batch:(queries:any[])=>db.batch(queries)} as any;
      const response=await get(calendar.replace('to=2027-01-10','to=2027-02-06')+(quoted ? '&include_hotel_quote=1' : ''));
      expect(response.status).toBe(200);expect((await response.json<any>()).by_staff[0].slots.length).toBeGreaterThan(0);
      samples.push({history,quoted,reads,rows});
      if(process.env.HOTEL_D1_METRICS)writeFileSync(process.env.HOTEL_D1_METRICS,JSON.stringify(samples,null,2));
      }
    }
    for(const sample of samples){expect(sample.reads).toBeLessThanOrEqual(30);expect(sample.rows).toBeLessThan(10000);}
    // 索引追加なしで避けられない期間末以前の走査にも上限を設ける。
    for (const quoted of [false, true]) {
      const pair = samples.filter(s => s.quoted === quoted);
      expect(pair[1].rows-pair[0].rows).toBeLessThanOrEqual(2000);
      expect(pair[1].reads).toBe(pair[0].reads);
    }
  } finally {await mf.dispose();}
},120000);

test('直接選んだ最後の部屋も保存直前の仮枠招待に譲り、満室の409を返す',async()=>{
  setting();occupy('b1','r1');
  const quote=(await (await get(`cost-estimate?menu_id=m&staff_id=r2&starts_at=${start}`)).json<any>()).data.quote;
  const prepare=store.db.prepare.bind(store.db);let armed=true;
  store.db.prepare=(sql:string)=>{if(armed&&/INSERT INTO bookings\s/.test(sql)){armed=false;invitation();}return prepare(sql);};
  const response=await post({staff_id:'r2',expected_quote:quote});
  expect(response.status).toBe(409);expect(await response.json()).toMatchObject({error:'slot_conflict'});
  expect(store.raw.prepare("SELECT COUNT(*) n FROM bookings WHERE friend_id='f'").get()).toEqual({n:0});
});

test('合算する残室は店舗全体の残数を重ねて足さない',async()=>{
  setting();store.raw.exec('UPDATE booking_business_hours SET capacity=1');
  expect(atStart(await (await get(calendar+'&include_hotel_quote=1')).json())).toMatchObject({remaining:1});
});

// 各ビットは独立した条件。全組合せで暦と確定・待ち・案内の関係を照合する。
for (let mask = 0; mask < 1024; mask++) test(`おまかせの受付経路が条件の組合せ${mask}で一致する`, async () => {
  const on = (bit: number) => !!(mask & (1 << bit));
  setting();
  store.raw.exec("UPDATE booking_business_hours SET start_time='14:00',end_time='16:00'; UPDATE staff_availability_rules SET start_time='14:00',end_time='16:00'");
  const { registerWaitlistLiff } = await import('./booking/register-waitlist-liff.js'); registerWaitlistLiff(app);
  const { promoteBookingWaitlist } = await import('../features/booking/booking-waitlist/index.js');
  occupy('occupied', 'r1');
  if (on(0)) store.raw.exec("UPDATE staff_availability_rules SET start_time='00:00',end_time='00:01' WHERE staff_id='r2' AND weekday=0");
  if (on(1)) store.raw.exec("INSERT INTO booking_availability_exceptions(id,line_account_id,scope_kind,date_from,date_to,kind) VALUES ('closed','a','store','2027-01-10','2027-01-10','closed')");
  if (on(2)) store.raw.exec("UPDATE staff_availability_rules SET start_time='18:00' WHERE staff_id='r2'");
  if (on(3)) store.raw.exec("UPDATE staff_menus SET override_duration_minutes=120 WHERE staff_id='r2'");
  if (on(4)) occupy('unassigned-grid', 'v');
  if (on(5)) { occupy('outside-grid', 'r2'); store.raw.exec("UPDATE bookings SET starts_at='2027-01-09T23:00:00Z',ends_at='2027-01-10T06:00:00Z',block_ends_at='2027-01-10T06:00:00Z' WHERE id='outside-grid'"); }
  if (on(6)) store.raw.exec('UPDATE menus SET concurrent_capacity=2');
  if (on(7)) store.raw.exec("UPDATE staff_menus SET override_price=11000 WHERE staff_id<>'v'");
  if (on(8)) { occupy('overnight-grid','r2'); store.raw.exec("UPDATE bookings SET starts_at='2027-01-09T14:00:00Z',ends_at='2027-01-10T06:00:00Z',block_ends_at='2027-01-10T06:00:00Z' WHERE id='overnight-grid'"); }
  if (on(9)) { occupy('later-grid','r2'); store.raw.exec("UPDATE bookings SET starts_at='2027-01-10T06:00:00Z',ends_at='2027-01-10T08:00:00Z',block_ends_at='2027-01-10T08:00:00Z' WHERE id='later-grid'"); }
  const available = (atStart(await (await get(calendar)).json())?.remaining ?? 0) > 0;
  const capacity = on(6) ? 2 : 1;
  // 共通計算に残る、非同時でも所要時間内の重なりを合計する挙動は変えない。
  const roomRemaining = on(0) || on(2) ? 0 : Math.max(0, capacity - (Number(on(5)) + Number(on(8)) + Number(on(3) && on(9))));
  const expectedAvailable = !on(1) && !on(4) && (capacity - 1 + roomRemaining > 0);
  expect(available).toBe(expectedAvailable);
  const estimate = available ? await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}`) : null;
  if (estimate) expect(estimate.status).toBe(200);
  const quote = estimate ? (await estimate.json<any>()).data.quote : undefined;
  const created = await post(quote ? {expected_quote:quote} : {});
  expect(created.status).toBe(available ? 201 : 409);
  store.raw.exec("UPDATE bookings SET status='cancelled' WHERE friend_id='f'");
  const registration = await app.request('/api/liff/booking/waitlist?liffId=liff-a', {method:'POST', headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({menu_id:'m',staff_id:'v',starts_at:start})},env(),context());
  const slot = atStart(await (await get(calendar)).json());
  expect(registration.status).toBe(slot && slot.remaining === 0 ? 201 : 409);
  if (registration.status === 201) {
    expect(await promoteBookingWaitlist(store.db,{lineAccountId:'a',staffId:'v',startsAt:start})).toMatchObject({promoted:false});
    // 同じ店の休みや占有を解いた後の案内は、必ず受諾できる。
    store.raw.exec("UPDATE bookings SET status='cancelled'; UPDATE booking_availability_exceptions SET date_from='2027-02-01',date_to='2027-02-01'; UPDATE staff_availability_rules SET start_time='14:00',end_time='16:00'");
    const promoted = await promoteBookingWaitlist(store.db,{lineAccountId:'a',staffId:'v',startsAt:start});
    expect(promoted).toMatchObject({promoted:true});
    const id=(await registration.json<any>()).id;
    const estimate=await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}&waitlist_id=${id}`);
    expect(estimate.status).toBe(200);
    expect((await post({waitlist_id:id,expected_quote:(await estimate.json<any>()).data.quote},'accept-grid')).status).toBe(201);
  } else if (available) {
    // 空きがある組合せでも、その条件を残したまま案内と受諾を検証する。
    invitation('waiting');
    expect(await promoteBookingWaitlist(store.db,{lineAccountId:'a',staffId:'v',startsAt:start})).toMatchObject({promoted:true});
    const offered=await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}&waitlist_id=waiting`);
    expect(offered.status).toBe(200);
    expect((await post({waitlist_id:'waiting',expected_quote:(await offered.json<any>()).data.quote},'accept-current-grid')).status).toBe(201);
  }
});

function hotelPlan(id: string, rooms: string[], capacity = 1) {
  store.raw.prepare("INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price,concurrent_capacity) VALUES (?,'a',?,60,11000,?)").run(id,id,capacity);
  for (const staff of ['v', ...rooms]) store.raw.prepare('INSERT INTO staff_menus(staff_id,menu_id) VALUES (?,?)').run(staff,id);
}
function hotelLegacy(id: string, menu: string, from = start, to = '2027-01-10T06:00:00.000Z') {
  store.raw.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES (?,'a','other',?,'v',?,?,?,'confirmed',11000,'2027-01-01')`).run(id,menu,from,to,to);
}
async function hotelWait(menu: string, staff = 'v') {
  return app.request('/api/liff/booking/waitlist?liffId=liff-a',{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({menu_id:menu,staff_id:staff,starts_at:start})},env(),context());
}
for (const capacity of [1,2]) for (const closed of ['holiday','hours']) test(`関連プランの旧部屋未定は定員${capacity}・${closed}でも全受付を止める`,async()=>{
  setting(); hotelPlan('special',['r1'],capacity); hotelLegacy('old','m');
  if(closed==='holiday') store.raw.exec("UPDATE staff_availability_rules SET start_time='00:00',end_time='00:01' WHERE staff_id='r2' AND weekday=0");
  else store.raw.exec("UPDATE staff_availability_rules SET start_time='18:00',end_time='23:59' WHERE staff_id='r2'");
  const cal=await get(calendar.replace('menu_id=m','menu_id=special').replace('staff_id=v','staff_id=r1'));
  expect(atStart(await cal.json())?.remaining??0).toBe(0);
  expect((await post({menu_id:'special',staff_id:'r1'},'direct')).status).toBe(409);
  const quote=(await (await get(`cost-estimate?menu_id=special&staff_id=r1&starts_at=${start}`)).json<any>()).data.quote;
  expect((await post({menu_id:'special',staff_id:'r1',expected_quote:quote},'quoted')).status).toBe(409);
  expect((await post({menu_id:'special'},'automatic')).status).toBe(409);
  expect((await hotelWait('special')).status).toBe(201);
  const {promoteBookingWaitlist}=await import('../features/booking/booking-waitlist/index.js');
  expect(await promoteBookingWaitlist(store.db,{lineAccountId:'a',staffId:'v',startsAt:start})).toMatchObject({promoted:false,reason:'unavailable'});
  expect(store.raw.prepare("SELECT count(*) n FROM bookings WHERE friend_id='f'").get()).toEqual({n:0});
});
for(const mode of ['plain','quoted','disabled']) test(`おまかせの${mode}申込を実部屋の料金と所要時間で保存する`,async()=>{
  setting('v',mode!=='disabled');
  store.raw.exec("UPDATE staff_menus SET override_duration_minutes=120 WHERE staff_id<>'v'");
  const cal=atStart(await (await get(calendar)).json());
  expect(Date.parse(cal.endUtc)-Date.parse(cal.startUtc)).toBe(120*60_000);
  const estimate=await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}`);
  const q=(await estimate.json<any>()).data.quote;
  const result=await post(mode==='quoted'?{expected_quote:q}:{});
  expect(result.status).toBe(201);
  const saved=store.raw.prepare("SELECT staff_id,price_at_booking,starts_at,ends_at FROM bookings WHERE friend_id='f'").get() as any;
  expect(saved.staff_id).not.toBe('v');
  expect(saved.price_at_booking).toBe(saved.staff_id==='r1'?14000:58000);
  expect(Date.parse(saved.ends_at)-Date.parse(saved.starts_at)).toBe(120*60_000);
});
test('長い部屋が埋まっても短い部屋の時刻で暦・案内・受諾がそろう',async()=>{
  setting();store.raw.exec("UPDATE staff_menus SET override_duration_minutes=120 WHERE staff_id='r1'");
  occupy('later1','r1');occupy('later2','r2');store.raw.exec("UPDATE bookings SET starts_at='2027-01-10T06:00:00Z',ends_at='2027-01-10T07:00:00Z',block_ends_at='2027-01-10T07:00:00Z'");
  const slot=atStart(await(await get(calendar)).json());expect(slot.remaining).toBe(1);
  expect(Date.parse(slot.endUtc)-Date.parse(slot.startUtc)).toBe(60*60_000);
  expect((await post({})).status).toBe(201);
  expect(store.raw.prepare("SELECT staff_id FROM bookings WHERE friend_id='f'").get()).toEqual({staff_id:'r2'});
});
test('選択した部屋だけの休みを暦の休業日に残す',async()=>{
  setting();store.raw.exec("UPDATE staff_availability_rules SET start_time='00:00',end_time='00:01' WHERE staff_id='r1'");
  // 短い勤務ではなく、担当例外の休業として判定する。
  store.raw.exec("INSERT INTO booking_availability_exceptions(id,line_account_id,scope_kind,scope_id,date_from,date_to,kind) VALUES ('room-closed','a','staff','r1','2027-01-10','2027-01-10','closed')");
  const body=await(await get(calendar.replace('staff_id=v','staff_id=r1'))).json<any>();
  expect(body.closed_dates).toEqual(['2027-01-10']);
});
test('案内時に実部屋と実所要時間を押さえ、仮枠のURLからその部屋で受諾する',async()=>{
  setting();occupy('b1','r1');occupy('b2','r2');
  const registered=await hotelWait('m');expect(registered.status).toBe(201);const id=(await registered.json<any>()).id;
  store.raw.exec("UPDATE bookings SET status='cancelled'; UPDATE staff_menus SET override_duration_minutes=120 WHERE staff_id<>'v'");
  const {promoteBookingWaitlist}=await import('../features/booking/booking-waitlist/index.js');
  expect(await promoteBookingWaitlist(store.db,{lineAccountId:'a',staffId:'v',startsAt:start})).toMatchObject({promoted:true});
  const offer=store.raw.prepare('SELECT staff_id,starts_at,ends_at FROM booking_waitlist WHERE id=?').get(id) as any;
  expect(offer.staff_id).not.toBe('v');expect(Date.parse(offer.ends_at)-Date.parse(offer.starts_at)).toBe(120*60_000);
  const quote=await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}&waitlist_id=${id}`);expect(quote.status).toBe(200);
  const response=await post({waitlist_id:id,expected_quote:(await quote.json<any>()).data.quote});expect(response.status).toBe(201);
  expect(store.raw.prepare("SELECT staff_id FROM bookings WHERE friend_id='f'").get()).toEqual({staff_id:offer.staff_id});
});
for(const layout of ['subset','partial','multiple']) test(`旧部屋未定の${layout}は決定どおり安全側に断る`,async()=>{
  setting();hotelPlan('restricted',['r1']);
  if(layout==='partial') {hotelLegacy('u','m','2027-01-10T04:30:00Z','2027-01-10T05:30:00Z');occupy('next','r2');store.raw.exec("UPDATE bookings SET starts_at='2027-01-10T05:30:00Z',ends_at='2027-01-10T06:30:00Z',block_ends_at='2027-01-10T06:30:00Z' WHERE id='next'");}
  else {hotelLegacy('u','restricted');if(layout==='multiple')hotelLegacy('u2','m');}
  expect((await post({staff_id:layout==='partial'?'r1':'r2'})).status).toBe(409);
  expect(atStart(await(await get(calendar)).json())?.remaining??0).toBe(0);
});
test('残る部屋が1つの同時申込は1件だけ保存する',async()=>{
  setting();store.raw.exec("UPDATE staff SET is_active=0 WHERE id='r2'; UPDATE booking_settings SET max_active_bookings_per_friend=10");
  const responses=await Promise.all([post({},'race-one'),post({},'race-two')]);
  expect(responses.map(r=>r.status).sort(),JSON.stringify(await Promise.all(responses.map(r=>r.clone().json())))).toEqual([201,409]);
  expect(store.raw.prepare("SELECT staff_id FROM bookings WHERE friend_id='f'").all()).toEqual([{staff_id:'r1'}]);
});

test('保存直前に店の部屋未定が増えた時はSQLで直接申込を止める',async()=>{
  setting();hotelPlan('special',['r1']);
  store.raw.exec("UPDATE staff_availability_rules SET start_time='00:00',end_time='00:01' WHERE staff_id='r2'");
  const prepare=store.db.prepare.bind(store.db);let armed=true;
  store.db.prepare=(query:string)=>{
    if(armed && /INSERT INTO bookings\s/.test(query)){armed=false;hotelLegacy('store-race','m');}
    return prepare(query);
  };
  expect((await post({menu_id:'special',staff_id:'r1'})).status).toBe(409);
  expect(store.raw.prepare("SELECT count(*) n FROM bookings WHERE friend_id='f'").get()).toEqual({n:0});
});
test('全実部屋が休みでも待ち登録用の満席候補を残す',async()=>{
  setting();store.raw.exec("UPDATE staff_availability_rules SET start_time='00:00',end_time='00:01' WHERE staff_id<>'v'");
  expect(atStart(await(await get(calendar)).json())).toMatchObject({remaining:0,state:'full'});
  expect((await hotelWait('m')).status).toBe(201);
});

test('所要時間が違う空室は暦と見積と申込で短い部屋にそろえる',async()=>{
  setting();vi.spyOn(Math,'random').mockReturnValue(0);
  store.raw.exec("UPDATE staff_menus SET override_duration_minutes=120 WHERE staff_id='r1'");
  const slot=atStart(await(await get(calendar)).json());expect(Date.parse(slot.endUtc)-Date.parse(slot.startUtc)).toBe(60*60_000);
  const q=(await(await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}`)).json<any>()).data.quote;
  expect(q.staff_id).toBe('r2');
  expect((await post({})).status).toBe(201);
  expect(store.raw.prepare("SELECT staff_id,ends_at FROM bookings WHERE friend_id='f'").get()).toMatchObject({staff_id:'r2',ends_at:'2027-01-10T06:00:00.000Z'});
});

for (const staff of ['v','r1']) test(`FIX6 ${staff}で待った案内を画面の実部屋で見積して受諾しても指名料0`,async()=>{
  setting();invitation('waiting',staff);
  const {promoteBookingWaitlist}=await import('../features/booking/booking-waitlist/index.js');
  occupy('busy','r2');
  expect(await promoteBookingWaitlist(store.db,{lineAccountId:'a',staffId:staff,startsAt:start})).toMatchObject({promoted:true,entry:{staff_id:'r1'}});
  const estimate=await get(`cost-estimate?menu_id=m&staff_id=r1&starts_at=${start}&waitlist_id=waiting`);
  expect(estimate.status).toBe(200);
  const data=(await estimate.json<any>()).data;
  expect(data.quote).toMatchObject({nomination_fee:0,nominated:false});
  expect((await post({staff_id:'r1',waitlist_id:'waiting',expected_quote:data.quote})).status).toBe(201);
  expect(store.raw.prepare("SELECT price_at_booking,nominated,nomination_fee_at_booking,staff_id FROM bookings WHERE friend_id='f'").get()).toEqual({price_at_booking:14000,nominated:0,nomination_fee_at_booking:0,staff_id:'r1'});
});
for (const stopped of ['inactive','no-rooms']) test(`FIX6 ${stopped}の旧部屋未定も暦と見積と申込と待ちをそろえる`,async()=>{
  setting();hotelPlan('old',['r1','r2']);hotelLegacy('legacy','old');
  store.raw.exec(stopped==='inactive'?"UPDATE menus SET is_active=0 WHERE id='old'":"UPDATE staff_menus SET is_offered=0 WHERE menu_id='old'");
  expect(atStart(await(await get(calendar)).json())?.remaining??0).toBe(0);
  expect((await get(`cost-estimate?menu_id=m&staff_id=v&starts_at=${start}`)).status).toBe(409);
  expect((await post({})).status).toBe(409);
  expect((await hotelWait('m')).status).toBe(201);
});
test('FIX6 案内部屋とは違う見積を付けても空室へ移動して受諾しない',async()=>{
  setting();invitation('invited','r1');
  const other=(await(await get(`cost-estimate?menu_id=m&staff_id=r2&starts_at=${start}`)).json<any>()).data.quote;
  other.total_price=58000;other.nomination_fee=0;
  const result=await post({staff_id:'v',waitlist_id:'waiting',expected_quote:other});
  expect(result.status).toBe(409);
  expect(store.raw.prepare("SELECT count(*) n FROM bookings WHERE friend_id='f'").get()).toEqual({n:0});
});
test('FIX6 同じ本人の部屋待ちと衝突するおまかせは飛ばし後ろの人を案内する',async()=>{
  setting();store.raw.exec("UPDATE staff SET is_active=0 WHERE id='r2'");invitation('waiting','v');
  store.raw.exec(`INSERT INTO booking_waitlist(id,line_account_id,friend_id,menu_id,staff_id,identity_key,starts_at,status,created_at)
    VALUES ('conflict','a','f','m','r1','friend:f','2027-01-10T05:00:00Z','waiting','2027-01-01');
    INSERT INTO booking_waitlist(id,line_account_id,friend_id,menu_id,staff_id,identity_key,starts_at,status,created_at)
    VALUES ('next','a','g','m','v','friend:g','2027-01-10T05:00:00Z','waiting','2027-01-02');`);
  const {promoteBookingWaitlist}=await import('../features/booking/booking-waitlist/index.js');
  expect(await promoteBookingWaitlist(store.db,{lineAccountId:'a',staffId:'v',startsAt:start})).toMatchObject({promoted:true,entry:{id:'next',staff_id:'r1'}});
});
test('FIX6 inactiveの旧プランと部屋が重ならないプランは満席にしない',async()=>{
  setting();hotelPlan('old',['r1']);hotelPlan('separate',['r2']);hotelLegacy('legacy','old');
  store.raw.exec("UPDATE menus SET is_active=0 WHERE id='old'");
  const response=await get(calendar.replace('menu_id=m','menu_id=separate'));
  expect(response.status).toBe(200);
  expect(atStart(await response.json()).remaining).toBe(1);
  expect((await get(`cost-estimate?menu_id=separate&staff_id=v&starts_at=${start}`)).status).toBe(200);
  expect((await post({menu_id:'separate'})).status).toBe(201);
});
