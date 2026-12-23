import { AsyncLocalStorage } from 'node:async_hooks';
import * as backgroundService from '../services/restaurant-background.js';
import * as attendanceService from '../services/restaurant-attendance.js';
import * as stampService from '../services/visit-stamps.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { seedRestaurantFixture } from '../test-utils/restaurant-fixture.js';
import { writeFileSync } from 'node:fs';
import { countRestaurantAdminD1Calls } from '../test-utils/restaurant-admin-speed-d1.js';
import { saveStampCard } from '../services/visit-stamps.js';
import type { VisitStampSettings } from '@line-crm/shared';

type MockStaff = {
  id: string;
  name: string;
  role: 'owner' | 'admin' | 'staff';
  access_level: 'full' | 'read_only';
  permission_keys: string;
  assigned_line_account_id: string | null;
  can_access_descendant_accounts: number;
  tenant_id?: string | null;
};

const authMocks = vi.hoisted(() => ({
  getStaffByApiKey: vi.fn(async (): Promise<MockStaff | null> => null),
  getStaffByAdminSession: vi.fn(async (): Promise<MockStaff | null> => null),
  lineAccounts: [] as Array<Record<string, unknown>>,
}));

vi.mock('@line-crm/db', async () => {
  const actual = await vi.importActual<typeof import('@line-crm/db')>('@line-crm/db');
  return {
    ...actual,
    getStaffByApiKey: authMocks.getStaffByApiKey,
    getStaffByAdminSession: authMocks.getStaffByAdminSession,
    getLineAccounts: vi.fn(async () => authMocks.lineAccounts),
    getLineAccountScopeEntries: vi.fn(async () => authMocks.lineAccounts),
  };
});

const { authMiddleware } = await import('../middleware/auth.js');
const { restaurantTest } = await import('./restaurant-test.js');
const fullWorker=process.env.RESTAURANT_SPEED_FULL_WORKER ? (await import('../index.js')).default : null;
type Env = import('../index.js').Env;

const phases=new AsyncLocalStorage<'foreground'|'background'>();
const stages=new AsyncLocalStorage<'save'|'stamp'>();
const stageMs:Record<string,number>={};
const setAttendance=attendanceService.setRestaurantAttendance,processStamps=stampService.processVisitStampQueue;
async function timedStage<T>(name:'save'|'stamp',work:()=>Promise<T>):Promise<T> {
  if(phases.getStore()==='background')return work();
  const started=performance.now();
  try{return await stages.run(name,work);}finally{stageMs[name]=(stageMs[name]??0)+performance.now()-started;}
}
const dispatch=backgroundService.restaurantBackground;
let testDb: SqliteD1;
let env: Env['Bindings'];
const background: Promise<unknown>[] = [];

function app() {
  const instance = new Hono<Env>();
  instance.use('*', authMiddleware);
  instance.route('/', restaurantTest);
  return instance;
}

function requestAs(path: string, token: string, method = 'GET', body?: unknown) {
  const options: RequestInit = {
    method,
    headers: {Authorization: `Bearer ${token}`, ...(body === undefined ? {} : {'Content-Type':'application/json'})},
    body: body === undefined ? undefined : JSON.stringify(body),
  };
  const execution = {waitUntil(task:Promise<unknown>) {background.push(task)}, passThroughOnException() {}, props:{}} as ExecutionContext;
  return fullWorker
    ? fullWorker.fetch(new Request('http://localhost'+path,options),env,execution)
    : app().request(path,options,env,execution);
}

beforeEach(() => {
  authMocks.getStaffByApiKey.mockReset();
  authMocks.getStaffByApiKey.mockResolvedValue(null);
  authMocks.getStaffByAdminSession.mockReset();
  authMocks.getStaffByAdminSession.mockResolvedValue(null);
  authMocks.lineAccounts = [
    { id: 'account-1', name: '統括', is_active: 1, channel_access_token: 'token-1' },
    { id: 'account-2', name: '店舗A', is_active: 1, channel_access_token: 'token-2' },
  ];
  vi.spyOn(backgroundService,'restaurantBackground').mockImplementation((c,work)=>dispatch(c,()=>phases.run('background',work)));
  vi.spyOn(attendanceService,'setRestaurantAttendance').mockImplementation((...args)=>timedStage('save',()=>setAttendance(...args)));
  vi.spyOn(stampService,'processVisitStampQueue').mockImplementation((...args)=>timedStage('stamp',()=>processStamps(...args)));
  background.length = 0;
  testDb = createTestD1({ loginPolicy: 'off' });
  testDb.raw.prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = '00000000-0000-4000-8000-000000000001'`).run();
  seedRestaurantFixture(testDb);
  env = {
    DB: testDb.db,
    API_KEY: 'owner-key',
    IMAGES: {} as R2Bucket,
    RAW_MAIL: {} as R2Bucket,
    ASSETS: {} as Fetcher,
    RESTAURANT_INTAKE_DOMAIN: 'intake.example.test',
    DEPLOY_ENV: 'test',
    RESTAURANT_TEST_ENABLED: 'true',
    LINE_CHANNEL_SECRET: 'unused',
    LINE_CHANNEL_ACCESS_TOKEN: 'unused',
    LIFF_URL: 'https://example.test',
    LINE_CHANNEL_ID: 'unused',
    LINE_LOGIN_CHANNEL_ID: 'unused',
    LINE_LOGIN_CHANNEL_SECRET: 'unused',
    WORKER_URL: 'https://worker.example.test',
    LINE_CREDENTIAL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  };
});



const from = '2099-06-01T04:00:00Z', to = '2099-06-01T05:30:00Z';
const measurements: unknown[] = [];
afterEach(async () => {
  for (let n=0;n<background.length;n++) await background[n];
  testDb.raw.close(); vi.restoreAllMocks();
  if(process.env.ADMIN_SPEED_REPORT) writeFileSync(process.env.ADMIN_SPEED_REPORT, JSON.stringify(measurements,null,2));
},120000);

async function seed() {
  testDb.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret) VALUES
    ('account-1','統括','admin-1','synthetic','synthetic'),('account-2','見本店','admin-2','synthetic','synthetic'),('account-3','別店','admin-3','synthetic','synthetic');
    UPDATE line_accounts SET tenant_id='00000000-0000-4000-8000-000000000001';
    INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store-ginza','{}','speed-test');
    INSERT INTO rt_media(id,code,name,parser_key) VALUES('speed-media','sample','見本媒体','test');
    INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('store-ginza','speed-media',1);
    INSERT INTO rt_inventory_rules(store_id,threshold,stop_line,stop_same_day,notify) VALUES('store-ginza',1,1,1,1);
    INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES('speed-friend','account-2','speed-uid','見本');`);
  const settings:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10,firstVisitBonus:0,expiryMonths:6,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'reward',name:'見本特典',stamps:10}]};
  await saveStampCard(testDb.db,'00000000-0000-4000-8000-000000000001',{name:'見本カード',active:true,settings,accountIds:['account-2'],expectedVersion:0});
  // 当日も別日も、予約なし・在庫枠未生成の状態から測る。
  for(let n=0;n<8;n++) testDb.raw.prepare(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status)
    VALUES(?,'store-ginza','phone','見本予約',1,?,?,'confirmed')`).run('backlog-'+n,`2099-07-${String(n+1).padStart(2,'0')}T04:00:00Z`,`2099-07-${String(n+1).padStart(2,'0')}T05:00:00Z`);
}

async function measure(operation:string,method:string,path:string,body:unknown,status=200) {
  for(let n=0;n<background.length;n++)await background[n];
  for(const name of Object.keys(stageMs))delete stageMs[name];
  const calls:Array<{phase:string;stage:string;sql:string;method:string}>=[];
  const counter=countRestaurantAdminD1Calls(testDb.db,Number(process.env.ADMIN_SPEED_LATENCY_MS??1),(sql,method)=>{calls.push({phase:phases.getStore()??'foreground',stage:stages.getStore()??'other',sql,method})}); env.DB=counter.db;
  const start=performance.now();
  const res=await requestAs(path+'?account_id=account-1','owner-key',method,body);
  const elapsed=performance.now()-start;
  const foreground=calls.filter(call=>call.phase==='foreground').length;
  measurements.push({operation,foreground,atResponse:counter.count,elapsedMs:elapsed,goalMet:elapsed<=2000&&foreground<=30,
    stages:Object.fromEntries(['save','stamp','other'].map(stage=>[stage,{calls:calls.filter(call=>call.phase==='foreground'&&call.stage===stage).length,ms:stage==='other'?Math.max(0,elapsed-(stageMs.save??0)-(stageMs.stamp??0)):stageMs[stage]??0}])),calls});
  expect(res.status,await res.clone().text()).toBe(status);
  // 応答後の処理と混ぜず、到達した同期往復数そのものを回帰の上限にする。
  const ceilings:Record<string,number>={'cold-create':15,visited:20,'visited-retry':9,'undo-visit':17,'table-stop':8,'menu-save':7};
  const entranceCalls=fullWorker?(['visited','visited-retry','undo-visit'].includes(operation)?3:8):0;
  // 旧方式の押印・取消の後に、カードの公開版と会員方式の変更を1回照合する。
  const stampEditionCheckCalls=operation==='visited'||operation==='undo-visit'?1:0;
  expect(foreground,operation+' 同期D1往復').toBeLessThanOrEqual(ceilings[operation]+entranceCalls+stampEditionCheckCalls);
  if(process.env.ADMIN_SPEED_LATENCY_MS&&['cold-create','visited','table-stop','menu-save'].includes(operation))
    expect(elapsed,operation+' 応答は2秒以内').toBeLessThanOrEqual(2000);
  return res;
}

it('別日初回の予約作成は未処理連携の件数に依存せず30往復以内',async()=>{
  await seed();
  const res=await measure('cold-create','POST','/api/restaurant-test/reservations/manual',{
    storeId:'store-ginza',customerName:'別日初回',guestCount:2,source:'phone',startsAt:from,endsAt:to,tableId:'table-ginza',notifyLine:false,
  },201);
  const {data}=await res.json() as {data:{id:string}};
  expect(testDb.raw.prepare('SELECT status FROM rt_reservations WHERE id=?').get(data.id)).toEqual({status:'confirmed'});
  for(let n=0;n<background.length;n++)await background[n];
  expect(testDb.raw.prepare('SELECT status FROM rt_reservation_close_tasks WHERE reservation_id=?').all(data.id)).toEqual([{status:'close'}]);
  expect(testDb.raw.prepare('SELECT COUNT(*) n FROM rt_inventory_rule_queue').get()).toEqual({n:0});
  expect(testDb.raw.prepare('SELECT DISTINCT status FROM rt_reservation_event_receipts r JOIN rt_reservation_events e ON e.id=r.event_id WHERE e.reservation_id=?').all(data.id)).toEqual([{status:'succeeded'}]);
},120000);
it('来店の同期往復数を固定し、押印済みの結果を返して再送は1回だけ・取り消すと戻る',async()=>{
  await seed();
  testDb.raw.exec(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,line_uid,status)
    VALUES('speed-booking','store-ginza','phone','見本',2,'${from}','${to}','table-ginza','speed-uid','confirmed')`);
  const arrived=await measure('visited','POST','/api/restaurant-test/reservations/speed-booking/attendance',{action:'visited',expectedVersion:1,requestId:'arrive'});
  expect(await arrived.json()).toMatchObject({data:{customer_version:2,stamp:{status:'recorded',count:1}}});
  for(let n=0;n<background.length;n++) await background[n];
  expect(testDb.raw.prepare("SELECT SUM(delta) n FROM visit_stamp_entries WHERE visit_key='restaurant:speed-booking'").get()).toEqual({n:1});
  await measure('visited-retry','POST','/api/restaurant-test/reservations/speed-booking/attendance',{action:'visited',expectedVersion:1,requestId:'arrive'});
  expect(testDb.raw.prepare("SELECT SUM(delta) n FROM visit_stamp_entries WHERE visit_key='restaurant:speed-booking'").get()).toEqual({n:1});
  const undone=await measure('undo-visit','POST','/api/restaurant-test/reservations/speed-booking/attendance',{action:'undo_visit',expectedVersion:2,requestId:'undo'});
  expect(await undone.json()).toMatchObject({data:{customer_version:3,stamp:{status:'pending_or_unavailable',count:0}}});
  for(let n=0;n<background.length;n++) await background[n];
  expect(testDb.raw.prepare("SELECT SUM(delta) n FROM visit_stamp_entries WHERE visit_key='restaurant:speed-booking'").get()).toEqual({n:0});
},120000);
it('卓の停止は未処理連携の件数に依存せず30往復以内',async()=>{
  await seed();
  const row=testDb.raw.prepare("SELECT confirmation_revision n FROM rt_tables WHERE id='table-ginza'").get() as {n:number};
  await measure('table-stop','POST','/api/restaurant-test/tables/table-ginza/stop',{storeId:'store-ginza',expectedTableRevision:row.n,reservations:[]});
  expect(testDb.raw.prepare("SELECT is_active FROM rt_tables WHERE id='table-ginza'").get()).toEqual({is_active:0});
});
it('メニュー保存は未処理連携の件数に依存せず30往復以内',async()=>{
  await seed();
  await measure('menu-save','PATCH','/api/restaurant-test/menu/menu-ginza',{allergens:['えび']});
  expect(testDb.raw.prepare("SELECT allergens_json FROM rt_menu_items WHERE id='menu-ginza'").get()).toEqual({allergens_json:'["えび"]'});
});

function reservationState() {
  return ['rt_reservations','rt_seat_visit_marks','rt_reservation_departures','visit_stamp_wallets','visit_stamp_entries','visit_stamp_visit_queue','rt_reservation_events'].map(table => testDb.raw.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
}

it('来店の不正入力と古い版の拒否で予約・印・スタンプ・キューを変更しない', async () => {
  await seed();
  testDb.raw.exec(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,line_uid,status,customer_version)
    VALUES('guard-booking','store-ginza','phone','見本',2,'${from}','${to}','table-ginza','speed-uid','confirmed',2)`);
  const path='/api/restaurant-test/reservations/guard-booking/attendance?account_id=account-1';
  const before=reservationState();
  const invalid=await requestAs(path,'owner-key','POST',{action:'visited',expectedVersion:0,requestId:'invalid'});
  expect(invalid.status).toBe(400);
  expect(reservationState()).toEqual(before);
  const stale=await requestAs(path,'owner-key','POST',{action:'visited',expectedVersion:1,requestId:'stale'});
  expect(stale.status).toBe(409);
  expect(reservationState()).toEqual(before);
});

it('同じ予約への同時操作は一方だけ成功し、同じ友だちの別予約は各一度ずつ押印する', async () => {
  await seed();
  testDb.raw.exec(`UPDATE visit_stamp_cards SET settings_json=json_set(settings_json,'$.firstVisitBonus',2);
    INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,line_uid,status) VALUES
    ('concurrent-a','store-ginza','phone','見本',2,'${from}','${to}','table-ginza','speed-uid','confirmed'),
    ('concurrent-b','store-ginza','phone','見本',2,'2099-06-02T04:00:00Z','2099-06-02T05:30:00Z','table-ginza','speed-uid','confirmed');`);
  const visit=(id:string,key:string)=>requestAs(`/api/restaurant-test/reservations/${id}/attendance?account_id=account-1`,'owner-key','POST',{action:'visited',expectedVersion:1,requestId:key});
  const results=await Promise.all([visit('concurrent-a','a1'),visit('concurrent-a','a2'),visit('concurrent-b','b1')]);
  expect(results.map(res=>res.status).sort()).toEqual([200,200,409]);
  for(let n=0;n<background.length;n++)await background[n];
  expect(testDb.raw.prepare("SELECT count(*) n FROM rt_seat_visit_marks WHERE reservation_id IN('concurrent-a','concurrent-b')").get()).toEqual({n:2});
  expect(testDb.raw.prepare("SELECT delta FROM visit_stamp_entries WHERE visit_key IN('restaurant:concurrent-a','restaurant:concurrent-b') AND kind='visit' ORDER BY delta").all()).toEqual([{delta:1},{delta:3}]);
  expect(testDb.raw.prepare('SELECT balance FROM visit_stamp_wallets').all()).toEqual([{balance:4}]);
},120000);
