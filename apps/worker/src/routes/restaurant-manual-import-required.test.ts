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



const path='/api/restaurant-test/inbound-emails/email/manual-import?account_id=account-1';
const valid={customerName:'取り込み確認',guestCount:2,startsAt:'2026-10-15T19:00:00+09:00'};
beforeEach(()=>{
  seedRestaurantData(testDb);
  testDb.raw.exec(`INSERT INTO rt_inbound_emails(id,message_id,store_id,status,quarantine_reason)
    VALUES('email','message','store-ginza','quarantined','media_unknown');
    INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity) VALUES('import-slot','store-ginza','2026-10-15T10:00:00.000Z',4)`);
});
function request(body:Record<string,unknown>,account='account-1'){
  return app().request(path.replace('account-1',account),{method:'POST',headers:{Authorization:'Bearer owner-key','Content-Type':'application/json'},body:JSON.stringify(body)},env);
}
function state(){
  return {
    count:testDb.raw.prepare("SELECT COUNT(*) AS n FROM rt_reservations WHERE inbound_email_id='email'").get(),
    email:testDb.raw.prepare("SELECT status,quarantine_reason FROM rt_inbound_emails WHERE id='email'").get(),
    inventory:testDb.raw.prepare("SELECT reserved_count FROM rt_inventory_slots WHERE id='import-slot'").get(),
  };
}
describe('隔離メールの手動取り込みの来店日時',()=>{
  it.each([undefined,null,'','   ',123,true,'not-a-date'])('日時%sを断り、メール・予約・在庫を変更しない',async startsAt=>{
    const before=state();
    const response=await request({...valid,startsAt});
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({success:false,error:'来店の日時を入れてください。',fields:{startsAt:'来店の日時を入れてください。'}});
    expect(state()).toEqual(before);
  });
  it('日時ありは一度だけ取り込み、再送でも日時なしは断る',async()=>{
    const first=await request(valid);expect(first.status).toBe(201);
    const data=await first.json() as {data:{id:string}};
    const repeated=await request(valid);expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({data:{id:data.data.id,duplicate:true}});
    const before=state();
    expect((await request({...valid,startsAt:undefined})).status).toBe(400);
    expect(state()).toEqual(before);
    expect(before.count).toEqual({n:1});
    expect(before.email).toEqual({status:'received',quarantine_reason:null});
    expect(before.inventory).toEqual({reserved_count:2});
  });
  it('存在しないアカウントでは日時を入れても取り込めない',async()=>{
    const before=state();
    expect((await request(valid,'account-missing')).status).toBeGreaterThanOrEqual(400);
    expect(state()).toEqual(before);
  });
});
