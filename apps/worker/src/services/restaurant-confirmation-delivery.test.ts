import { afterEach, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { prepareRestaurantConfirmation, processRestaurantConfirmationDeliveries } from './restaurant-confirmation-delivery.js';
import type { Env } from '../worker-env.js';

vi.mock('./feature-enforcement.js', () => ({
  featureJobCanRun: vi.fn(async () => true),
  accountFeatureAvailability: vi.fn(async () => ({ featureId: 'restaurant_test', contractAvailable: true, companyEnabled: true,
    dependenciesEnabled: true, effectiveEnabled: true, reason: null, message: null, disabledDependencies: [] })),
}));
let t: SqliteD1 | undefined;
afterEach(() => { t?.raw.close(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('標準確認も既存Harnessを通ってチャットの送信履歴へ1件だけ残り、manualを名乗らない', async () => {
  t = createTestD1();
  const uid = 'U' + '1'.repeat(32);
  t.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id) VALUES('a','a','店','test-only-token','test-only-secret','liff-test');
    INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES('f','a','${uid}','確認用');
    INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','店');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('s','org','THE SHED','S','a');
    INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,status,hold_expires_at)
      VALUES('r','s','line','確認用','${uid}',5,'2027-12-28T10:00:00Z','2027-12-28T12:00:00Z','pending','2027-12-28T09:00:00Z');`);
  const requests: Headers[] = [], bodies: Array<{ messages: Array<Record<string, unknown>> }> = [];
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    requests.push(new Headers(init?.headers));bodies.push(JSON.parse(String(init?.body)));
    return new Response('{}', { status: 200, headers: { 'x-line-request-id': 'test-line-request' } });
  });
  vi.stubGlobal('fetch', fetch);
  const plan = await prepareRestaurantConfirmation(t.db, { accountId: 'a', storeId: 's', storeName: 'THE SHED', timezone: 'Asia/Tokyo',
    reservationId: 'r', version: 2, startsAt: '2027-12-28T10:00:00Z', guestCount: 5, to: uid, courseName: '冬のおまかせ' });
  await t.db.batch([t.db.prepare("UPDATE rt_reservations SET status='confirmed',customer_version=2 WHERE id='r'"), plan]);
  const env = { DB: t.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true', WORKER_URL: 'https://worker.invalid' } as Env['Bindings'];
  expect(await processRestaurantConfirmationDeliveries(env)).toBe(1);
  expect(await processRestaurantConfirmationDeliveries(env)).toBe(0);
  expect(fetch).toHaveBeenCalledTimes(1);
  const [message] = bodies[0]!.messages, shown = JSON.stringify(message);
  expect(bodies[0]!.messages).toHaveLength(1);
  expect(message).toMatchObject({ type: 'flex', altText: 'ご予約が確定しました 12月28日（火）19時から5名さま' });
  for (const text of ['12月28日（火）19時から', '5名さま', '冬のおまかせ', 'THE SHED', '予約の内容を見る・変更する', 'view=mine']) expect(shown).toContain(text);
  expect(shown).not.toContain('{{');
  expect(requests[0]!.get('X-Line-Harness-Source')).toBeNull();
  expect(requests[0]!.get('X-Line-Retry-Key')).toMatch(/^[a-f0-9-]{36}$/);
  expect(t.raw.prepare('SELECT source,content,line_account_id FROM messages_log').all()).toEqual([
    { source: 'external', content: expect.stringContaining('THE SHED'), line_account_id: 'a' },
  ]);
  expect(t.raw.prepare("SELECT status,attempt_count FROM workflow_steps WHERE process_kind='booking_line_delivery'").get()).toEqual({ status: 'succeeded', attempt_count: 1 });
});

it('トークン未設定でLINEを呼ばなかった確認はpendingに戻り、設定後に履歴も1件だけ残す',async()=>{
  t=createTestD1();const uid='U'+'2'.repeat(32);
  t.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id) VALUES('a','a','店','','test-only-secret','liff-test');
    INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES('f','a','${uid}','確認用');
    INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','店');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('s','org','THE SHED','S','a');
    INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,status,hold_expires_at)
    VALUES('r','s','line','確認用','${uid}',5,'2027-12-28T10:00:00Z','2027-12-28T12:00:00Z','pending','2027-12-28T09:00:00Z');`);
  const fetch=vi.fn(async()=>new Response('{}',{status:200}));vi.stubGlobal('fetch',fetch);
  const plan=await prepareRestaurantConfirmation(t.db,{accountId:'a',storeId:'s',storeName:'THE SHED',timezone:'Asia/Tokyo',reservationId:'r',version:2,startsAt:'2027-12-28T10:00:00Z',guestCount:5,to:uid});
  await t.db.batch([t.db.prepare("UPDATE rt_reservations SET status='confirmed',customer_version=2 WHERE id='r'"),plan]);
  const env={DB:t.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true',WORKER_URL:'https://worker.invalid'} as Env['Bindings'];
  expect(await processRestaurantConfirmationDeliveries(env)).toBe(0);expect(fetch).not.toHaveBeenCalled();
  const read=()=>t!.raw.prepare("SELECT status,attempt_count,retry_key FROM workflow_steps WHERE process_kind='booking_line_delivery'").get() as {status:string;attempt_count:number;retry_key:string};
  const first=read();expect(first).toMatchObject({status:'pending',attempt_count:1});
  t.raw.exec("UPDATE line_accounts SET channel_access_token='test-only-token' WHERE id='a'");
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(Date.now()+120000);
  expect(await processRestaurantConfirmationDeliveries(env)).toBe(1);expect(await processRestaurantConfirmationDeliveries(env)).toBe(0);
  expect(fetch).toHaveBeenCalledTimes(1);expect(read()).toEqual({status:'succeeded',attempt_count:2,retry_key:first.retry_key});
  expect(t.raw.prepare('SELECT COUNT(*) n FROM messages_log').get()).toEqual({n:1});
});

it('カードにする前に作られた送信待ちは、保存した文字のまま1通だけ送る',async()=>{
  t=createTestD1();const uid='U'+'3'.repeat(32);
  t.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id) VALUES('a','a','店','test-only-token','test-only-secret','liff-test');
    INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES('f','a','${uid}','確認用');
    INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','店');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('s','org','THE SHED','S','a');
    INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,status,hold_expires_at)
    VALUES('r','s','line','確認用','${uid}',5,'2027-12-28T10:00:00Z','2027-12-28T12:00:00Z','pending','2027-12-28T09:00:00Z');`);
  const bodies:unknown[]=[];const fetch=vi.fn(async(_url:unknown,init?:RequestInit)=>{bodies.push(JSON.parse(String(init?.body)).messages);return new Response('{}',{status:200});});vi.stubGlobal('fetch',fetch);
  const plan=await prepareRestaurantConfirmation(t.db,{accountId:'a',storeId:'s',storeName:'THE SHED',timezone:'Asia/Tokyo',reservationId:'r',version:2,startsAt:'2027-12-28T10:00:00Z',guestCount:5,to:uid});
  await t.db.batch([t.db.prepare("UPDATE rt_reservations SET status='confirmed',customer_version=2 WHERE id='r'"),plan]);
  t.raw.exec("UPDATE workflow_steps SET input_json=json_remove(input_json,'$.snapshot.messages') WHERE process_kind='booking_line_delivery'");
  const env={DB:t.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true',WORKER_URL:'https://worker.invalid'} as Env['Bindings'];
  expect(await processRestaurantConfirmationDeliveries(env)).toBe(1);expect(await processRestaurantConfirmationDeliveries(env)).toBe(0);
  expect(bodies).toEqual([[{type:'text',text:expect.stringContaining('ご予約を承りました。')}]]);
});
