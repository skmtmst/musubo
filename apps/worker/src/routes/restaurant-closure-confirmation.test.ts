import { seedRestaurantFixture as seedRestaurantData } from '../test-utils/restaurant-fixture.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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


const seedRestaurantFixture = () => seedRestaurantData(testDb);
function request(path: string, body: unknown) {
  return app().request(path, { method: 'POST', headers: { Authorization: 'Bearer owner-key', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, env);
}
function requestWithMethod(path: string, method: string, body: Record<string, unknown>) {
  const id = path.match(/reservations\/([^/?]+)/)?.[1];
  const expectedVersion = id ? versionOf(id) : undefined;
  return app().request(path, { method, headers: { Authorization: 'Bearer owner-key', 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, expectedVersion }) }, env);
}

describe('休業の確認', () => {
 it('休業の確認後に飲食予約が変われば409、一致なら登録できる',async()=>{
  seedRestaurantFixture();
  testDb.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES('future-confirm','store-ginza','manual','予約',2,'2099-01-01T04:00:00Z','2099-01-01T05:00:00Z','confirmed')").run();
  const input={storeId:'store-ginza',startDate:'2099-01-01',endDate:'2099-01-01',allDay:true,kind:'temporary_closed',tableIds:[]};
  const preview=await request('/api/restaurant-test/closures/preview?account_id=account-1',input);
  expect(preview.status).toBe(200);const first=(await preview.json() as any).data;
  expect(first.reservations).toHaveLength(1);expect(typeof first.confirmationSnapshot).toBe('string');
  expect((await requestWithMethod('/api/restaurant-test/reservations/future-confirm?account_id=account-1','PATCH',{note:'変更'})).status).toBe(200);
  expect((await request('/api/restaurant-test/closures?account_id=account-1',{...input,expectedSnapshot:first.confirmationSnapshot})).status).toBe(409);
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closures WHERE start_date='2099-01-01'").get()).toEqual({n:0});
  const latest=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',input)).json() as any).data;
  expect((await request('/api/restaurant-test/closures?account_id=account-1',{...input,expectedSnapshot:latest.confirmationSnapshot})).status).toBe(201);
 });

 it('休業編集は予約の変更を409で拒み、予約がある範囲の確認省略も409（confirmation_required）で拒む',async()=>{
  seedRestaurantFixture();
  testDb.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES('future-edit','store-ginza','manual','予約',2,'2099-01-02T04:00:00Z','2099-01-02T05:00:00Z','confirmed')").run();
  const input={storeId:'store-ginza',startDate:'2099-01-02',endDate:'2099-01-02',allDay:true,kind:'temporary_closed',tableIds:[]};
  // 予約がある日に expectedSnapshot を省略した直接POSTは 409 confirmation_required で拒否する
  const omittedCreate=await request('/api/restaurant-test/closures?account_id=account-1',input);
  expect(omittedCreate.status).toBe(409);
  expect((await omittedCreate.json() as any).code).toBe('confirmation_required');
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closures WHERE start_date='2099-01-02'").get()).toEqual({n:0});

  const initialSnap=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',input)).json() as any).data.confirmationSnapshot;
  const created=(await (await request('/api/restaurant-test/closures?account_id=account-1',{...input,expectedSnapshot:initialSnap})).json() as any).data.closure;
  const preview=async()=> (await (await request('/api/restaurant-test/closures/preview?account_id=account-1',{...input,excludeId:created.id})).json() as any).data;
  const patch=async(body:unknown)=>app().request(`/api/restaurant-test/closures/${created.id}?account_id=account-1`,{method:'PATCH',headers:{Authorization:'Bearer owner-key','Content-Type':'application/json'},body:JSON.stringify(body)},env);
  const first=await preview();
  expect((await requestWithMethod('/api/restaurant-test/reservations/future-edit?account_id=account-1','PATCH',{note:'変更'})).status).toBe(200);
  expect((await patch({...input,expectedVersion:created.version,expectedSnapshot:first.confirmationSnapshot})).status).toBe(409);
  expect(testDb.raw.prepare('SELECT version FROM rt_closures WHERE id=?').get(created.id)).toEqual({version:created.version});
  const latest=await preview();
  expect((await patch({...input,expectedVersion:created.version,expectedSnapshot:latest.confirmationSnapshot})).status).toBe(200);
  // 編集（PATCH）でも予約がある範囲で expectedSnapshot を省略すると 409 confirmation_required で拒む
  const omittedPatch=await patch({...input,expectedVersion:created.version+1});
  expect(omittedPatch.status).toBe(409);
  expect((await omittedPatch.json() as any).code).toBe('confirmation_required');
  expect(testDb.raw.prepare('SELECT version FROM rt_closures WHERE id=?').get(created.id)).toEqual({version:created.version+1});
 });

 it('予約を編集すると確認専用の版が進む',async()=>{
  seedRestaurantFixture();const url='/api/restaurant-test/reservations/reservation-ginza?account_id=account-1';
  expect((await requestWithMethod(url,'PATCH',{note:'確認用の編集'})).status).toBe(200);
  expect(testDb.raw.prepare("SELECT confirmation_revision FROM rt_reservations WHERE id='reservation-ginza'").get()).toEqual({confirmation_revision:2});
 });

 it('予約0件・同じnotifyMediaならメモ追記で登録でき、日時・卓・種類・notifyMediaが変われば409で拒む',async()=>{
  seedRestaurantFixture();
  const previewInput={storeId:'store-ginza',startDate:'2099-02-01',endDate:'2099-02-01',allDay:true,kind:'temporary_closed',memo:null,tableIds:[],notifyMedia:false};
  const previewRes=await request('/api/restaurant-test/closures/preview?account_id=account-1',previewInput);
  expect(previewRes.status).toBe(200);
  const previewData=(await previewRes.json() as any).data;
  expect(previewData.reservations).toHaveLength(0);
  expect(typeof previewData.confirmationSnapshot).toBe('string');

  // 種類を勝手に変えた保存は409で拒否する
  const changedKindRes=await request('/api/restaurant-test/closures?account_id=account-1',{
   ...previewInput,
   kind:'private_event',
   expectedSnapshot:previewData.confirmationSnapshot,
  });
  expect(changedKindRes.status).toBe(409);

  // 同じnotifyMedia:false・同じ種類のままメモを追記した保存は登録できる
  const createRes=await request('/api/restaurant-test/closures?account_id=account-1',{
   ...previewInput,
   memo:'QA-1221-test-closure',
   expectedSnapshot:previewData.confirmationSnapshot,
  });
  expect(createRes.status).toBe(201);

  // 対象日付や対象卓がpreview時点と異なる場合は409 confirmation_changedで拒否する
  const changedDateRes=await request('/api/restaurant-test/closures?account_id=account-1',{
   ...previewInput,
   startDate:'2099-02-02',
   endDate:'2099-02-02',
   expectedSnapshot:previewData.confirmationSnapshot,
  });
  expect(changedDateRes.status).toBe(409);

  const preview2=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',{...previewInput,startDate:'2099-02-04',endDate:'2099-02-04'})).json() as any).data;
  const mismatchTable=await request('/api/restaurant-test/closures?account_id=account-1',{
   ...previewInput,
   startDate:'2099-02-04',
   endDate:'2099-02-04',
   tableIds:['table-ginza'],
   expectedSnapshot:preview2.confirmationSnapshot,
  });
  expect(mismatchTable.status).toBe(409);
 });

 it('通知オフで事前確認したスナップショットを通知オンの保存・更新へ使い回すと409で拒み、通知タスクを作らない',async()=>{
  seedRestaurantFixture();
  testDb.raw.exec(`
   INSERT INTO rt_media(id,code,name,parser_key,accepts_reservations) VALUES('m-rev','review-media','検証媒体','p',1);
   INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('store-ginza','m-rev',1);
  `);
  const baseInput={storeId:'store-ginza',startDate:'2099-03-01',endDate:'2099-03-01',allDay:true,kind:'temporary_closed',memo:null,tableIds:[]};
  const offPreview=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',{...baseInput,notifyMedia:false})).json() as any).data;
  const escalatedCreate=await request('/api/restaurant-test/closures?account_id=account-1',{
   ...baseInput,
   notifyMedia:true,
   expectedSnapshot:offPreview.confirmationSnapshot,
  });
  expect(escalatedCreate.status).toBe(409);
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closures WHERE start_date='2099-03-01'").get()).toEqual({n:0});
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closure_close_tasks WHERE store_id='store-ginza'").get()).toEqual({n:0});

  // 通知オフで正しく作成した後、編集でも通知オフのpreviewで通知オンへPATCHすることは拒む
  const validOff=await request('/api/restaurant-test/closures?account_id=account-1',{
   ...baseInput,
   notifyMedia:false,
   expectedSnapshot:offPreview.confirmationSnapshot,
  });
  expect(validOff.status).toBe(201);
  const created=(await validOff.json() as any).data.closure;
  const editOffPreview=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',{...baseInput,notifyMedia:false,excludeId:created.id})).json() as any).data;
  const escalatedPatch=await app().request(`/api/restaurant-test/closures/${created.id}?account_id=account-1`,{
   method:'PATCH',
   headers:{Authorization:'Bearer owner-key','Content-Type':'application/json'},
   body:JSON.stringify({...baseInput,notifyMedia:true,expectedVersion:created.version,expectedSnapshot:editOffPreview.confirmationSnapshot}),
  },env);
  expect(escalatedPatch.status).toBe(409);
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closure_close_tasks WHERE store_id='store-ginza'").get()).toEqual({n:0});
 });

 it('通知オンで事前確認した後に通知先サイトや通知先スタッフ設定が変わったら409で拒み、再確認後のみ保存できる',async()=>{
  seedRestaurantFixture();
  testDb.raw.exec(`
   INSERT INTO rt_media(id,code,name,parser_key,accepts_reservations) VALUES('m-a','media-a','媒体A','pa',1),('m-b','media-b','媒体B','pb',1);
   INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('store-ginza','m-a',1),('store-ginza','m-b',0);
   INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,line_uid,status)
     VALUES('mgr-1','org-fixture','store-ginza','店長1','store_manager','U-mgr-1','active'),
           ('mgr-2','org-fixture','store-ginza','店長2','staff','U-mgr-2','active');
  `);
  const input={storeId:'store-ginza',startDate:'2099-03-10',endDate:'2099-03-10',allDay:true,kind:'temporary_closed',memo:null,tableIds:[],notifyMedia:true};

  // 1) preview後に閉じる知らせ対象サイト（close_on_booking）が増えた場合は409
  const snapBeforeMediaAdd=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',input)).json() as any).data;
  testDb.raw.prepare("UPDATE rt_store_media_links SET close_on_booking=1 WHERE store_id='store-ginza' AND media_id='m-b'").run();
  const afterMediaAdd=await request('/api/restaurant-test/closures?account_id=account-1',{
   ...input,
   expectedSnapshot:snapBeforeMediaAdd.confirmationSnapshot,
  });
  expect(afterMediaAdd.status).toBe(409);
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closure_close_tasks WHERE store_id='store-ginza'").get()).toEqual({n:0});

  // 2) preview後に通知先スタッフ設定（rt_close_notification_settings）が変わった場合も409
  const snapBeforeRecipientChange=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',input)).json() as any).data;
  testDb.raw.prepare("INSERT INTO rt_close_notification_settings(store_id,notify_reopen,recipient_mode,membership_ids_json,version) VALUES('store-ginza',1,'selected','[\"mgr-2\"]',1)").run();
  const afterRecipientChange=await request('/api/restaurant-test/closures?account_id=account-1',{
   ...input,
   expectedSnapshot:snapBeforeRecipientChange.confirmationSnapshot,
  });
  expect(afterRecipientChange.status).toBe(409);
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closure_close_tasks WHERE store_id='store-ginza'").get()).toEqual({n:0});

  // 3) preview後に自動通知の有効フラグ（rt_inventory_rules.notify）がオフ→オンに変わった場合も409
  testDb.raw.prepare("INSERT INTO rt_inventory_rules(store_id,stop_line,stop_same_day,threshold,notify) VALUES('store-ginza',0,0,2,0) ON CONFLICT(store_id) DO UPDATE SET notify=0").run();
  const snapWhileRuleMuted=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',input)).json() as any).data;
  testDb.raw.prepare("UPDATE rt_inventory_rules SET notify=1 WHERE store_id='store-ginza'").run();
  const afterRuleUnmuted=await request('/api/restaurant-test/closures?account_id=account-1',{
   ...input,
   expectedSnapshot:snapWhileRuleMuted.confirmationSnapshot,
  });
  expect(afterRuleUnmuted.status).toBe(409);
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closure_close_tasks WHERE store_id='store-ginza'").get()).toEqual({n:0});

  // 4) preview後に通知先スタッフのLINE送り先（line_uid）が変わった場合も409
  const snapBeforeUidChange=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',input)).json() as any).data;
  testDb.raw.prepare("UPDATE rt_memberships SET line_uid='U-mgr-2-new' WHERE id='mgr-2'").run();
  const afterUidChange=await request('/api/restaurant-test/closures?account_id=account-1',{
   ...input,
   expectedSnapshot:snapBeforeUidChange.confirmationSnapshot,
  });
  expect(afterUidChange.status).toBe(409);
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closure_close_tasks WHERE store_id='store-ginza'").get()).toEqual({n:0});

  // 5) 最新の通知先状態でpreviewし直せば201で保存でき、確認した2媒体分の通知タスクが作られる
  const confirmedSnap=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',input)).json() as any).data;
  const confirmedRes=await request('/api/restaurant-test/closures?account_id=account-1',{
   ...input,
   memo:'確認後のメモ追記は通る',
   expectedSnapshot:confirmedSnap.confirmationSnapshot,
  });
  expect(confirmedRes.status).toBe(201);
  expect(testDb.raw.prepare("SELECT channel,status FROM rt_closure_close_tasks WHERE store_id='store-ginza' ORDER BY channel").all()).toEqual([
   {channel:'media-a',status:'close'},
   {channel:'media-b',status:'close'},
  ]);
 });

 it('JS照合通過後・db.batch直前に通知先担当者のidやline_uidが並行変更された場合もSQLガードで409とし、通知タスクを1件も作らない',async()=>{
  seedRestaurantFixture();
  testDb.raw.exec(`
   INSERT INTO rt_media(id,code,name,parser_key,accepts_reservations) VALUES('m-race','race-media','競合媒体','pr',1);
   INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('store-ginza','m-race',1);
   INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,line_uid,status)
     VALUES('mgr-race','org-fixture','store-ginza','店長','store_manager','U-old','active');
  `);
  const input={storeId:'store-ginza',startDate:'2099-04-01',endDate:'2099-04-01',allDay:true,kind:'temporary_closed',memo:null,tableIds:[],notifyMedia:true};
  const snap1=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',input)).json() as any).data;

  // 1) POST の db.batch 実行直前に担当者の line_uid が U-old -> U-new に変わる競合
  const realBatch=testDb.db.batch.bind(testDb.db);
  const spy1=vi.spyOn(testDb.db,'batch').mockImplementationOnce(async(stmts)=>{
   testDb.raw.prepare("UPDATE rt_memberships SET line_uid='U-new' WHERE id='mgr-race'").run();
   return realBatch(stmts);
  });
  const raceUidRes=await request('/api/restaurant-test/closures?account_id=account-1',{
   ...input,
   expectedSnapshot:snap1.confirmationSnapshot,
  });
  spy1.mockRestore();
  expect(raceUidRes.status).toBe(409);
  expect((await raceUidRes.json() as any).code).toBe('confirmation_changed');
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closures WHERE start_date='2099-04-01'").get()).toEqual({n:0});
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closure_close_tasks WHERE store_id='store-ginza'").get()).toEqual({n:0});

  // 2) POST の db.batch 実行直前に新しい通知対象担当者（id）が追加される競合
  const snap2=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',input)).json() as any).data;
  const spy2=vi.spyOn(testDb.db,'batch').mockImplementationOnce(async(stmts)=>{
   testDb.raw.prepare("INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,line_uid,status) VALUES('mgr-race-2','org-fixture','store-ginza','副店長','store_manager','U-sub','active')").run();
   return realBatch(stmts);
  });
  const raceMemberRes=await request('/api/restaurant-test/closures?account_id=account-1',{
   ...input,
   expectedSnapshot:snap2.confirmationSnapshot,
  });
  spy2.mockRestore();
  expect(raceMemberRes.status).toBe(409);
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closures WHERE start_date='2099-04-01'").get()).toEqual({n:0});
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closure_close_tasks WHERE store_id='store-ginza'").get()).toEqual({n:0});

  // 3) PATCH の db.batch 実行直前に担当者の line_uid が変わる競合も409で拒み、タスクを作らない
  const offSnap=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',{...input,notifyMedia:false})).json() as any).data;
  const createdOff=(await (await request('/api/restaurant-test/closures?account_id=account-1',{...input,notifyMedia:false,expectedSnapshot:offSnap.confirmationSnapshot})).json() as any).data.closure;
  const patchSnap=(await (await request('/api/restaurant-test/closures/preview?account_id=account-1',{...input,notifyMedia:true,excludeId:createdOff.id})).json() as any).data;
  const spy3=vi.spyOn(testDb.db,'batch').mockImplementationOnce(async(stmts)=>{
   testDb.raw.prepare("UPDATE rt_memberships SET line_uid='U-newer' WHERE id='mgr-race'").run();
   return realBatch(stmts);
  });
  const racePatchRes=await app().request(`/api/restaurant-test/closures/${createdOff.id}?account_id=account-1`,{
   method:'PATCH',
   headers:{Authorization:'Bearer owner-key','Content-Type':'application/json'},
   body:JSON.stringify({...input,notifyMedia:true,expectedVersion:createdOff.version,expectedSnapshot:patchSnap.confirmationSnapshot}),
  },env);
  spy3.mockRestore();
  expect(racePatchRes.status).toBe(409);
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closure_close_tasks WHERE store_id='store-ginza'").get()).toEqual({n:0});
 });

 it('expectedSnapshot省略時は予約0件なら通すが、db.batch直前に予約が入った場合は409（confirmation_required）で拒む',async()=>{
  seedRestaurantFixture();
  const input={storeId:'store-ginza',startDate:'2099-04-10',endDate:'2099-04-10',allDay:true,kind:'temporary_closed',tableIds:[],notifyMedia:false};

  // db.batch 直前に予約が入る競合では 409 confirmation_required
  const realBatch=testDb.db.batch.bind(testDb.db);
  const spy=vi.spyOn(testDb.db,'batch').mockImplementationOnce(async(stmts)=>{
   testDb.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES('race-booking','store-ginza','manual','直前予約',2,'2099-04-10T04:00:00Z','2099-04-10T05:00:00Z','confirmed')").run();
   return realBatch(stmts);
  });
  const blocked=await request('/api/restaurant-test/closures?account_id=account-1',input);
  spy.mockRestore();
  expect(blocked.status).toBe(409);
  expect((await blocked.json() as any).code).toBe('confirmation_required');
  expect(testDb.raw.prepare("SELECT COUNT(*) n FROM rt_closures WHERE start_date='2099-04-10'").get()).toEqual({n:0});

  // 予約が0件の別日は expectedSnapshot 省略でも 201・200 で通る
  const zeroDayInput={...input,startDate:'2099-04-11',endDate:'2099-04-11'};
  const okCreate=await request('/api/restaurant-test/closures?account_id=account-1',zeroDayInput);
  expect(okCreate.status).toBe(201);
  const created=(await okCreate.json() as any).data.closure;
  const okPatch=await app().request(`/api/restaurant-test/closures/${created.id}?account_id=account-1`,{
   method:'PATCH',
   headers:{Authorization:'Bearer owner-key','Content-Type':'application/json'},
   body:JSON.stringify({...zeroDayInput,memo:'予約0件の変更',expectedVersion:created.version}),
  },env);
  expect(okPatch.status).toBe(200);
 });

});
