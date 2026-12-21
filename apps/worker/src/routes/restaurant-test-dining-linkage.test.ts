import { seedRestaurantFixture as seedRestaurantData } from '../test-utils/restaurant-fixture.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

const authMocks = vi.hoisted(() => ({
  getPlatformSetting: async () => 'false',
  getStaffByApiKey: vi.fn(async (): Promise<null> => null),
  getStaffByAdminSession: vi.fn(async (): Promise<null> => null),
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
type Env = import('../index.js').Env;

const here = dirname(fileURLToPath(import.meta.url));
let testDb: SqliteD1;
let env: Env['Bindings'];
function app() {
  const instance = new Hono<Env>();
  instance.use('*', authMiddleware);
  instance.route('/', restaurantTest);
  return instance;
}
const versionOf = (id: string) => (testDb.raw.prepare(
  'SELECT customer_version FROM rt_reservations WHERE id=?').get(id) as { customer_version: number }).customer_version;
const patch = (id: string, body: Record<string, unknown>) => app().request(
  `/api/restaurant-test/reservations/${id}?account_id=account-1`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedVersion: versionOf(id), ...body }),
  }, env);
afterEach(() => testDb.raw.close());

beforeEach(() => {
  authMocks.lineAccounts = [
    { id: 'account-1', name: '統括', is_active: 1, channel_access_token: 'token-1' },
    { id: 'account-2', name: '店舗A', is_active: 1, channel_access_token: 'token-2' },
    { id: 'account-3', name: '店舗B', is_active: 1, channel_access_token: 'token-3' },
    { id: 'account-4', name: '予備', is_active: 1, channel_access_token: 'token-4' },
  ];
  testDb = createTestD1({ loginPolicy: 'off' });
  testDb.raw.exec(readFileSync(join(here, '../../../../packages/db/migrations/168_restaurant_test_foundation.sql'), 'utf8'));
  testDb.raw.exec(readFileSync(join(here, '../../../../packages/db/migrations/175_restaurant_terms_agreement.sql'), 'utf8'));
  testDb.raw.prepare(`UPDATE tenants SET feature_packs = '["restaurant"]' WHERE id = '00000000-0000-4000-8000-000000000001'`).run();
  env = {
    DB: testDb.db,
    API_KEY: 'owner-key',
    IMAGES: {} as R2Bucket,
    RAW_MAIL: {} as R2Bucket,
    ASSETS: {} as Fetcher,
    RESTAURANT_INTAKE_DOMAIN: 'intake.example.test',
    DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true',
    LINE_CHANNEL_SECRET: 'unused', LINE_CHANNEL_ACCESS_TOKEN: 'unused',
    LIFF_URL: 'https://example.test', LINE_CHANNEL_ID: 'unused',
    LINE_LOGIN_CHANNEL_ID: 'unused', LINE_LOGIN_CHANNEL_SECRET: 'unused',
    WORKER_URL: 'https://worker.example.test',
    LINE_CREDENTIAL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  };
});

describe('予約の食事情報の現在値と履歴',()=>{
 function seed(){seedRestaurantData(testDb);testDb.raw.exec(`INSERT INTO rt_menu_items(id,store_id,kind,name,price,duration_minutes,allergens_json,status) VALUES('course-a','store-ginza','course','見本A',0,90,'["えび"]','active'),('course-b','store-ginza','course','見本B',0,120,'["卵"]','active');
 INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,allergy_note,created_at) VALUES('dining','store-ginza','phone','見本',2,'2027-10-01T09:00:00Z','2027-10-01T11:00:00Z','confirmed','えび','2026-01-01 00:00:00');`)}
 const dining=()=>JSON.parse((testDb.raw.prepare("SELECT dining_snapshot_json FROM rt_reservations WHERE id='dining'").get() as {dining_snapshot_json:string}).dining_snapshot_json);
 it('コースの追加・変更・解除で現在値を更新し、最初の情報を残す',async()=>{seed();const original=dining();expect((await patch('dining',{courseId:'course-a'})).status).toBe(200);expect(dining()).toMatchObject({courseId:'course-a',courseAllergens:['えび'],original});expect(dining().currentCapturedAt).toEqual(expect.any(String));expect((await patch('dining',{courseId:'course-b'})).status).toBe(200);expect(dining()).toMatchObject({courseId:'course-b',courseAllergens:['卵'],original});expect((await patch('dining',{courseId:null})).status).toBe(200);expect(dining()).toMatchObject({courseId:null,courseAllergens:[],original})});
 it('アレルギーの変更・解除、人数でも現在の写しを更新する',async()=>{seed();const original=dining();await patch('dining',{allergies:[{kind:'option',value:'卵'}],guestCount:3});expect(dining()).toMatchObject({allergy:'卵',guestCount:3,original});await patch('dining',{allergies:[]});expect(dining()).toMatchObject({allergy:null,guestCount:3,original});});
 it('古い版・別店舗のコースは写しも変えない',async()=>{seed();const before=dining();expect((await app().request('/api/restaurant-test/reservations/dining?account_id=account-1',{method:'PATCH',headers:{Authorization:'Bearer owner-key','Content-Type':'application/json'},body:JSON.stringify({expectedVersion:99,courseId:'course-a'})},env)).status).toBe(409);expect(dining()).toEqual(before);});
 it('重なりを作成・変更の応答と注意データに返し、解除で消す',async()=>{
   seed(); let response=await patch('dining',{courseId:'course-a',allergies:[{kind:'other',value:'海老'}]});
   expect(await response.json()).toMatchObject({data:{allergenOverlap:['えび'],allergyState:'present'}});
   response=await patch('dining',{allergyNote:'無し'});
   expect(await response.json()).toMatchObject({data:{allergenOverlap:[],allergyState:'none',allergies:null}});
   response=await app().request('/api/restaurant-test/reservations/manual?account_id=account-1',{method:'POST',headers:{Authorization:'Bearer owner-key','Content-Type':'application/json'},body:JSON.stringify({storeId:'store-ginza',customerName:'見本',guestCount:2,startsAt:'2027-10-02T09:00:00Z',courseId:'course-a',allergies:[{kind:'other',value:'ｴﾋﾞ'}]})},env);
   expect(response.status).toBe(201);const created=await response.json() as {data:{id:string}};expect(created).toMatchObject({data:{allergenOverlap:['えび']}});const saved=testDb.raw.prepare('SELECT starts_at,ends_at FROM rt_reservations WHERE id=?').get(created.data.id) as {starts_at:string;ends_at:string};expect((Date.parse(saved.ends_at)-Date.parse(saved.starts_at))/60000).toBe(90);
 });
 it('終了時刻の省略だけコース時間を使い、明示値を尊重する',async()=>{
   seed();expect((await patch('dining',{courseId:'course-a'})).status).toBe(200);
   const end=()=> (testDb.raw.prepare("SELECT ends_at FROM rt_reservations WHERE id='dining'").get() as {ends_at:string}).ends_at;
   expect(Date.parse(end())).toBe(Date.parse('2027-10-01T10:30:00Z'));
   await patch('dining',{courseId:'course-b'});expect(Date.parse(end())).toBe(Date.parse('2027-10-01T11:00:00Z'));
   await patch('dining',{courseId:'course-a',startsAt:'2027-10-01T09:00:00Z',endsAt:'2027-10-01T10:00:00Z'});expect(Date.parse(end())).toBe(Date.parse('2027-10-01T10:00:00Z'));
 });
 it('これまでの来店から今回を除外し、取消も数えない',async()=>{
   seed(); testDb.raw.exec("UPDATE rt_reservations SET customer_phone='09000000000',status='visited' WHERE id='dining'");
   const history=async()=>{const response=await app().request('/api/restaurant-test/customers/history?account_id=account-1&storeId=store-ginza&phone=09000000000&excludeReservationId=dining',{headers:{Authorization:'Bearer owner-key'}},env);return response.json()};
   expect(await history()).toMatchObject({data:{visitCount:0,visits:[]}});
   for(const status of ['visited','seated','confirmed','cancelled']){testDb.raw.prepare("UPDATE rt_reservations SET status=?,departed_at=NULL WHERE id='dining'").run(status);expect(await history()).toMatchObject({data:{visitCount:0}});}
   testDb.raw.exec("INSERT INTO rt_seat_visit_marks(id,reservation_id,store_id,kind,marked_at) VALUES('arrived','dining','store-ginza','visited','2027-10-01T09:00:00Z'); UPDATE rt_reservations SET status='visited',departed_at='2027-10-01T11:00:00Z' WHERE id='dining'");expect(await history()).toMatchObject({data:{visitCount:0}});
   testDb.raw.exec("INSERT INTO rt_reservations(id,store_id,source,customer_name,customer_phone,guest_count,starts_at,ends_at,status) VALUES('past','store-ginza','phone','見本','09000000000',2,'2027-09-01T09:00:00Z','2027-09-01T11:00:00Z','visited')");
   expect(await history()).toMatchObject({data:{visitCount:1}});
   testDb.raw.exec("UPDATE rt_reservations SET status='cancelled' WHERE id='past'");expect(await history()).toMatchObject({data:{visitCount:0}});
 });

});
