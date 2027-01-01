import { seedRestaurantFixture as seedRestaurantData } from '../test-utils/restaurant-fixture.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { resolveRestaurantReservationAllergyNotice, seatBoardEntry } from '@line-crm/shared';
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
 it('お店がアレルギーを何度変えても、お客さまの最初の答えを残す',async()=>{
   seed();
   await patch('dining',{guestCount:3});expect(dining()).not.toHaveProperty('customerAnswer');
   await patch('dining',{allergies:[{kind:'option',value:'えび'},{kind:'option',value:'乳'}]});
   expect(dining()).toMatchObject({allergy:'えび、乳',customerAnswer:'えび'});
   await patch('dining',{allergies:[]});expect(dining()).toMatchObject({allergy:null,customerAnswer:'えび'});
   await patch('dining',{guestCount:2});expect(dining()).toMatchObject({customerAnswer:'えび'});
 });
 /** 台帳と同じ読み方で、出どころの行を出す。 */
 const shown=async()=>{
   const response=await app().request('/api/restaurant-test/reservations/day?account_id=account-1&storeId=store-ginza&date=2027-10-01',{headers:{Authorization:'Bearer owner-key'}},env);
   const {data}=await response.json() as {data:{reservations:Array<Record<string,unknown>>}};
   const entry=seatBoardEntry(data.reservations.find(row=>row.id==='dining')!);
   const notice=resolveRestaurantReservationAllergyNotice({allergies:entry.allergies,allergyNote:entry.currentAllergy,customerAnswer:entry.dining?.customerAnswer,customerAnswerUnknown:entry.dining?.customerAnswerUnknown});
   return {items:notice.combinedValues,rows:notice.sources.map(source=>`${source.longLabel}：${source.text}`)};
 };
 /** 最初の答えを残す前の版が書いた予約。最初は卵、今は卵と乳。 */
 const legacy=(lineUid:string|null,first:unknown='卵',saved='卵、乳')=>{
   seed();
   testDb.raw.prepare("UPDATE rt_reservations SET line_uid=?,allergy_note='卵、乳',allergies_json=?,dining_snapshot_json=? WHERE id='dining'").run(lineUid,JSON.stringify([{kind:'option',value:'卵'},{kind:'option',value:'乳'}]),JSON.stringify({allergy:saved,guestCount:2,original:first===null?{raw:null}:{allergy:first}}));
 };
 const addEbi=()=>patch('dining',{allergies:['卵','乳','えび'].map(value=>({kind:'option',value}))});
 it('前の版でお店が足した品目を、お客さまの答えにしない：LINEの予約でなければ最初の答えから戻す',async()=>{
   legacy(null);
   expect(await shown()).toEqual({items:['卵','乳'],rows:['予約で答えた：卵','お店で足した：乳']});
   expect((await addEbi()).status).toBe(200);
   expect(dining()).toMatchObject({customerAnswer:'卵',original:{allergy:'卵'}});
   expect(await shown()).toEqual({items:['卵','乳','えび'],rows:['予約で答えた：卵','お店で足した：乳・えび']});
 });
 it.each([['LINEの予約','Ureview','卵','卵、乳'],['友だち情報から写した控え','Ureview','["卵"]','卵、乳'],['控えを通らない変更が入った予約',null,'卵','卵'],['最初の答えが残っていない予約',null,null,'卵、乳']])('前の版で変わった%sは、出どころを付けずに出し、編集しても付けない',async(_label,lineUid,first,saved)=>{
   legacy(lineUid,first,saved);
   expect(await shown()).toEqual({items:['卵','乳'],rows:[]});
   expect((await addEbi()).status).toBe(200);
   expect(dining()).toMatchObject({customerAnswerUnknown:true});expect(dining()).not.toHaveProperty('customerAnswer');
   expect(await shown()).toEqual({items:['卵','乳','えび'],rows:[]});
   await patch('dining',{allergies:[{kind:'option',value:'卵'}]});
   expect(await shown()).toEqual({items:['卵'],rows:[]});
 });
 it('友だち情報から写した控えを、予約の答えとして残さない',async()=>{
   seed();testDb.raw.exec(`UPDATE rt_reservations SET line_uid='Ureview',allergy_note=NULL,dining_snapshot_json='{"allergy":"[\\"卵\\"]"}' WHERE id='dining'`);
   await patch('dining',{allergies:[{kind:'option',value:'乳'}]});
   expect(dining()).toMatchObject({customerAnswer:null,original:{allergy:'["卵"]'}});
   expect(await shown()).toEqual({items:['乳'],rows:['予約で答えた：未回答','お店で足した：乳']});
 });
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

 function friend(){testDb.raw.exec(`INSERT OR IGNORE INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('account-2','見本','review','fake','fake');
 INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend-review','Ureview','account-2');
 INSERT INTO friend_field_values(friend_id,field_id,value) VALUES('friend-review','fixed-allergy','["えび"]');`)}
 const createFriend=async(allergies?:unknown)=>{
  const response=await app().request('/api/restaurant-test/reservations/manual?account_id=account-1',{method:'POST',headers:{Authorization:'Bearer owner-key','Content-Type':'application/json'},body:JSON.stringify({storeId:'store-ginza',customerName:'見本',lineUid:'Ureview',guestCount:2,startsAt:'2027-10-03T09:00:00Z',courseId:'course-a',...(allergies===undefined?{}:{allergies})})},env);
  expect(response.status).toBe(201);return await response.json() as {data:{id:string;allergyState:string;allergenOverlap:string[];dining:{allergy:string}}};
 };
 it.each([{courseId:'course-b'},{guestCount:3},{startsAt:'2027-10-04T09:00:00Z'}])('友だちから来た現在の注意は未編集なら保持する: %j',async change=>{
  seed();friend();const created=await createFriend();expect(created.data.allergenOverlap).toEqual(['えび']);
  const response=await patch(created.data.id,change);expect(response.status).toBe(200);expect(await response.json()).toMatchObject({data:{allergyState:'present',dining:{allergy:'えび'}}});
  const raw=testDb.raw.prepare('SELECT dining_snapshot_json FROM rt_reservations WHERE id=?').get(created.data.id) as {dining_snapshot_json:string};expect((JSON.parse(raw.dining_snapshot_json).original??JSON.parse(raw.dining_snapshot_json)).allergy).toBe('["えび"]');
 });
 it('作成時の空配列は友だちの注意を使い、明示なしと明示解除は区別する',async()=>{
  seed();friend();const created=await createFriend([]);expect(created.data).toMatchObject({allergyState:'present',allergyNoticeKind:'danger',allergenOverlap:['えび'],dining:{allergy:'えび'}});
  expect(await (await patch(created.data.id,{allergies:[{kind:'option',value:'なし'}]})).json()).toMatchObject({data:{allergyState:'none',allergyNoticeKind:'friend_caution',allergenOverlap:['えび'],dining:{allergy:'なし'}}});
  expect(await (await patch(created.data.id,{allergies:[]})).json()).toMatchObject({data:{allergyState:'present',allergyNoticeKind:'danger',allergenOverlap:['えび'],dining:{allergy:null}}});
  testDb.raw.exec("DELETE FROM friend_field_values WHERE friend_id='friend-review'");
  expect(await (await patch(created.data.id,{guestCount:3})).json()).toMatchObject({data:{allergyState:'unset',allergyNoticeKind:'unset',allergenOverlap:[],dining:{allergy:null}}});
 });
 it('席のみの開始だけの移動は元の60分を保つ',async()=>{
  seed();testDb.raw.exec("UPDATE rt_reservations SET ends_at='2027-10-01T10:00:00Z' WHERE id='dining'");expect((await patch('dining',{startsAt:'2027-10-04T09:00:00Z'})).status).toBe(200);
  const saved=testDb.raw.prepare("SELECT ends_at FROM rt_reservations WHERE id='dining'").get() as {ends_at:string};expect(Date.parse(saved.ends_at)).toBe(Date.parse('2027-10-04T10:00:00Z'));
 });
 it('メニューの作成・変更で明示なしを食材として保存しない',async()=>{
  seed();const response=await app().request('/api/restaurant-test/menu?account_id=account-1',{method:'POST',headers:{Authorization:'Bearer owner-key','Content-Type':'application/json'},body:JSON.stringify({storeId:'store-ginza',kind:'a_la_carte',name:'見本',price:0,allergens:['無し','ナシ','なし']})},env);
  expect(response.status).toBe(201);const {data}=await response.json() as {data:{id:string}};
  const read=()=>JSON.parse((testDb.raw.prepare('SELECT allergens_json FROM rt_menu_items WHERE id=?').get(data.id) as {allergens_json:string}).allergens_json);
  expect(read()).toEqual(['ナシ']);const updated=await app().request(`/api/restaurant-test/menus/${data.id}?account_id=account-1`,{method:'PATCH',headers:{Authorization:'Bearer owner-key','Content-Type':'application/json'},body:JSON.stringify({allergens:['なし','海老','エビ']})},env);expect(updated.status).toBe(200);expect(read()).toEqual(['えび']);
 });

 it('友だちの複数の注意は表示用の文字列へまとめても重なりを失わない',async()=>{
  seed();friend();testDb.raw.exec(`UPDATE friend_field_values SET value='["海老","卵"]' WHERE friend_id='friend-review'; UPDATE rt_menu_items SET allergens_json='["えび","卵"]' WHERE id='course-a'`);
  const created=await createFriend([]);expect(created.data.allergenOverlap).toEqual(['えび','卵']);
 });

});
