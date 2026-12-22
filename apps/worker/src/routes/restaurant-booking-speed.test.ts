import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { seedRestaurantFixture } from '../test-utils/restaurant-fixture.js';
import { writeFileSync } from 'node:fs';
import { countD1Calls } from '../test-utils/d1-call-counter.js';
import { localRestaurantD1 } from '../test-utils/restaurant-speed-d1.js';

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

let testDb: SqliteD1;
let env: Env['Bindings'];

function app() {
  const instance = new Hono<Env>();
  instance.use('*', authMiddleware);
  instance.route('/', restaurantTest);
  return instance;
}

function requestAs(path: string, token: string, method = 'GET', body?: unknown) {
  const instance=fullWorker?{request:(path:string,options:RequestInit,bindings:Env['Bindings'])=>fullWorker.fetch(new Request('http://localhost'+path,options),bindings,{waitUntil:()=>{},passThroughOnException:()=>{},props:{}} as ExecutionContext)}:app();
  return instance.request(
    path,
    {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );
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


const measurements: Array<{operation: string; ms: number; queries: number; inventoryQueries: number; d1Calls:number}> = [];
const from = '2099-06-01T04:00:00.000Z';
const to = '2099-06-01T05:30:00.000Z';
let runtime:Awaited<ReturnType<typeof localRestaurantD1>>['runtime']|undefined;
afterEach(async () => {testDb.raw.close();vi.restoreAllMocks();await runtime?.dispose();runtime=undefined;});

async function inventoryMatchesReservations() {
  const rows = (await testDb.db.prepare(`SELECT i.id,i.reserved_count,
    COALESCE((SELECT SUM(r.guest_count) FROM rt_reservations r
      WHERE r.store_id=i.store_id AND r.status NOT IN ('cancelled','no_show') AND r.departed_at IS NULL
      AND (r.status<>'pending' OR r.hold_expires_at IS NULL OR datetime(r.hold_expires_at)>datetime('now'))
      AND datetime(r.starts_at)<datetime(i.starts_at,'+'||i.slot_minutes||' minutes')
      AND datetime(r.ends_at)>datetime(i.starts_at)),0) expected
    FROM rt_inventory_slots i WHERE i.store_id='store-ginza'`).all<{id:string;reserved_count:number;expected:number}>()).results;
  expect(rows.filter(row => row.reserved_count !== row.expected)).toEqual([]);
  return rows;
}

it('期限切れの仮押さえと同時刻の隔離メールを手で取り込んでも、在庫は正本と同じ人数になる', async () => {
  testDb.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret) VALUES
    ('account-1','統括','import-1','synthetic','synthetic'),('account-2','見本店','import-2','synthetic','synthetic'),('account-3','別店','import-3','synthetic','synthetic');
    INSERT INTO rt_media(id,code,name,parser_key) VALUES('import-media','hotpepper','見本媒体','hotpepper');
    INSERT INTO rt_inbound_emails(id,message_id,store_id,media_id,status,quarantine_reason)
      VALUES('import-email','import-message','store-ginza','import-media','quarantined','kind_unknown');
    INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,hold_expires_at)
      VALUES('expired-import-hold','store-ginza','manual','期限切れの仮押さえ',3,'${from}','${to}','pending',datetime('now','-10 minutes'));`);
  for (let n=0;n<3;n++) testDb.raw.prepare(`INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,slot_minutes)
    VALUES(?,'store-ginza',?,10,30)`).run('import-slot-'+n,new Date(Date.parse(from)+n*1800000).toISOString());
  if(process.env.RESTAURANT_SPEED_D1) {const local=await localRestaurantD1(testDb);runtime=local.runtime;testDb.db=local.db;env.DB=local.db;}
  const path='/api/restaurant-test/inbound-emails/import-email/manual-import?account_id=account-1';
  const input={customerName:'取り込む予約',guestCount:2,startsAt:from,endsAt:to};
  const first=await requestAs(path,'owner-key','POST',input);
  expect(first.status,await first.clone().text()).toBe(201);
  const actual=await testDb.db.prepare(`SELECT id,reserved_count,guest_count FROM rt_inventory_occupancy
    WHERE id LIKE 'import-slot-%' ORDER BY id`).all();
  expect(actual.results).toEqual([0,1,2].map(n=>({id:'import-slot-'+n,reserved_count:2,guest_count:2})));
  expect(await testDb.db.prepare("SELECT status FROM rt_reservations WHERE id='expired-import-hold'").first()).toEqual({status:'pending'});
  const repeated=await requestAs(path,'owner-key','POST',input);
  expect(repeated.status).toBe(200);
  expect(await repeated.json()).toMatchObject({data:{duplicate:true}});
  expect((await testDb.db.prepare(`SELECT reserved_count FROM rt_inventory_slots WHERE id LIKE 'import-slot-%'`).all()).results)
    .toEqual([{reserved_count:2},{reserved_count:2},{reserved_count:2}]);
},60000);

it('保存直後に在庫と予約を読めて、作成・配席・人数・日時・来店・取消は無関係の未来枠を更新しない', async () => {
  testDb.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret) VALUES
    ('account-1','統括','speed-1','synthetic','synthetic'),('account-2','見本店','speed-2','synthetic','synthetic'),('account-3','別店','speed-3','synthetic','synthetic');
    INSERT INTO rt_tables(id,store_id,code,label,seat_type,min_capacity,max_capacity)
    VALUES('table-second','store-ginza','T-02','テーブル2','table',1,6);
    INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store-ginza','{}','speed-test');`);
  const add=testDb.raw.prepare(`INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity,line_capacity,same_day_capacity,slot_minutes)
    VALUES(?,'store-ginza',?,10,8,2,30)`);
  testDb.raw.transaction(() => { for(let n=0;n<1000;n++) add.run('speed-'+n,new Date(Date.parse('2099-06-01T00:00:00Z')+n*1800000).toISOString()); })();
  testDb.raw.exec(`INSERT INTO rt_inventory_rules(store_id,threshold,stop_line,stop_same_day,notify) VALUES('store-ginza',1,1,1,0);
    DELETE FROM rt_inventory_rule_queue; DELETE FROM rt_inventory_rule_source_events;
    CREATE TABLE speed_slot_writes(slot_id TEXT);
    CREATE TRIGGER speed_observe AFTER UPDATE OF reserved_count ON rt_inventory_slots BEGIN INSERT INTO speed_slot_writes VALUES(NEW.id); END;`);
  expect(testDb.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  if(process.env.RESTAURANT_SPEED_CLEAN_EVENTS)testDb.raw.exec("UPDATE rt_reservation_event_receipts SET status='succeeded'");
  if(process.env.RESTAURANT_SPEED_D1) {const local=await localRestaurantD1(testDb);runtime=local.runtime;testDb.db=local.db;env.DB=local.db;}
  const counter=countD1Calls(testDb.db);testDb.db=counter.db;env.DB=counter.db;
  const spy=vi.spyOn(testDb.db,'prepare');
  let id='',version=1;
  const perform = async (operation:string,method:string,path:string,body:unknown,expectedStatus=200) => {
    spy.mockClear();await testDb.db.prepare('DELETE FROM speed_slot_writes').run();counter.reset();
    const before=performance.now();const response=await requestAs(path+'?account_id=account-1','owner-key',method,body);
    measurements.push({operation,ms:performance.now()-before,queries:spy.mock.calls.length,d1Calls:counter.count,inventoryQueries:spy.mock.calls.filter(([sql])=>/rt_inventory_occupancy|rt_channel_close_tasks|rt_inventory_rule_source_events/.test(sql)).length});
    const result=await response.json() as {data?:{id:string;version?:number};error?:string};
    expect(response.status,JSON.stringify({operation,result})).toBe(expectedStatus);
    const state=await inventoryMatchesReservations();
    const touched=(await testDb.db.prepare('SELECT DISTINCT slot_id FROM speed_slot_writes').all<{slot_id:string}>()).results;
    const related=new Set(state.filter(row=>row.expected>0).map(row=>row.id));
    // Both the old and the new interval are affected when moving or cancelling.
    for(let n=8;n<14;n++) related.add('speed-'+n);
    if(!process.env.RESTAURANT_SPEED_BASELINE) {
      expect(touched.filter(row=>!related.has(row.slot_id))).toEqual([]);
      expect(measurements.at(-1)!.inventoryQueries).toBeLessThan(30);
      expect(measurements.at(-1)!.d1Calls,operation+' D1 binding executions').toBeLessThanOrEqual(25);
    }
    return result;
  };
  const created=await perform('create','POST','/api/restaurant-test/reservations/manual',{
    storeId:'store-ginza',customerName:'速度試験用',guestCount:2,source:'phone',startsAt:from,endsAt:to,tableId:'table-ginza',notifyLine:false,
  },201);id=created.data!.id;
  const edit = async (operation:string,fields:Record<string,unknown>) => {
    const result=await perform(operation,'PATCH','/api/restaurant-test/reservations/'+id,{...fields,expectedVersion:version});version=result.data!.version!;
  };
  await edit('table',{tableId:'table-second'});
  await edit('guests',{guestCount:3});
  await edit('time',{startsAt:'2099-06-01T05:00:00Z',endsAt:'2099-06-01T07:00:00Z'});
  await perform('attendance','POST',`/api/restaurant-test/reservations/${id}/attendance`,{action:'visited',expectedVersion:version,requestId:crypto.randomUUID()});
  version=(await testDb.db.prepare('SELECT customer_version n FROM rt_reservations WHERE id=?').bind(id).first<{n:number}>())!.n;
  await edit('cancel',{status:'cancelled',cancellationReason:'速度試験の後片付け'});
  expect((await inventoryMatchesReservations()).every(row=>row.reserved_count===0)).toBe(true);
  const snapshot=await requestAs('/api/restaurant-test/snapshot?account_id=account-1','owner-key');
  const day=await requestAs('/api/restaurant-test/reservations/day?account_id=account-1&storeId=store-ginza&date=2099-06-01','owner-key');
  expect(snapshot.status).toBe(200);expect(day.status).toBe(200);
  expect(JSON.stringify(await day.json())).toContain(id);
  if(process.env.RESTAURANT_SPEED_REPORT) writeFileSync(process.env.RESTAURANT_SPEED_REPORT,JSON.stringify(measurements,null,2));
},120000);
