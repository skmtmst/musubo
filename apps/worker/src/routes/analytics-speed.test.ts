import type Database from 'better-sqlite3';
import { Hono } from 'hono';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { styles } from './styles.js';
import { initializeAccountStyle } from '../services/style-setup.js';
const access = vi.hoisted(() => ({
  canAccessAllLineAccounts: vi.fn(
    async (_d: unknown, _s: unknown, ids: string[]) =>
      ids.every((id) => id === 'a'),
  ),
  getVisibleLineAccountScope: vi.fn(async () => ({
    accounts: [{ id: 'a' }],
    allowedAccountIds: ['a'],
  })),
}));
vi.mock('../services/account-access.js', () => access);
let raw: Database.Database, db: D1Database, app: Hono<Env>;
let actor = {
  id: 'owner',
  tenantId: 'tenant',
  name: '店長',
  role: 'owner',
  readOnly: false,
  permissionKeys: [] as string[],
  viewPermissionKeys: [] as string[],
};
const root = '/api/dashboard/style';
beforeEach(async () => {
  const fixture = createTestD1();
  raw = fixture.raw;
  db = fixture.db;
  raw.exec(`INSERT INTO tenants(id,name) VALUES('tenant','本部');INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('a','tenant','a','店A','token','secret'),('b','tenant','b','店B','token','secret');
 INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('owner','店長','owner','key','tenant');
 INSERT INTO friends(id,line_user_id,line_account_id,display_name,is_following) VALUES('f','Uf','a','花子',1),('g','Ug','a','太郎',1),('foreign','Ux','b','別の店',1);
 INSERT INTO staff(id,line_account_id,name,display_name,staff_member_id,is_active) VALUES('s','a','担当A','担当A','owner',1),('other','b','担当B','担当B',NULL,1);
 INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('m','a','面談',60,5000);`);
  await initializeAccountStyle(db, 'a', 'tenant', 'owner');
  actor = {
    id: 'owner',
    tenantId: 'tenant',
    name: '店長',
    role: 'owner',
    readOnly: false,
    permissionKeys: [],
    viewPermissionKeys: [],
  };
  app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', actor as Env['Variables']['staff']);
    await next();
  });
  app.route('/', styles);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-15T03:00:00Z'));
});
afterEach(() => {
  raw.close();
  vi.useRealTimers();
});
test('飲食店の分析は既存の結果を保ち読み取りをまとめる', async () => {
 raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='tenant';
 UPDATE account_styles SET style='restaurant' WHERE line_account_id='a';
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','店');
 INSERT INTO rt_stores(id,organization_id,line_account_id,name,code) VALUES('store','org','a','店','STORE');
 INSERT INTO rt_tables(id,store_id,code,label,seat_type,min_capacity,max_capacity) VALUES('table','store','T','T','table',1,4);
 INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,table_id,status,staff_id,allergy_note) VALUES
 ('r1','store','line','花子','Uf',2,'2026-10-15T01:00:00Z','2026-10-15T05:00:00Z','table','confirmed','s','卵'),
 ('r2','store','line','太郎','Ug',2,'2026-10-15T05:00:00Z','2026-10-15T06:00:00Z','table','confirmed','s',NULL),
 ('r3','store','line','予約','unknown',2,'2026-10-15T06:00:00Z','2026-10-15T07:00:00Z','table','confirmed','s',NULL);`);
 raw.exec("UPDATE rt_reservations SET created_at='2026-10-01T00:00:00Z', updated_at='2026-10-01T00:00:00Z' WHERE id IN ('r1','r2','r3')");
 const trace: string[] = [];
 function wrap(statement: D1PreparedStatement, sql: string): D1PreparedStatement { return new Proxy(statement,{get(target,key){
  if(key==='bind') return (...v: unknown[])=>wrap(target.bind(...v),sql);
  if(key==='first'||key==='all'||key==='run'){const f=target[key] as any; const call=(...v:unknown[])=>{trace.push(`${String(key)} ${sql.replace(/\\s+/g,' ').slice(0,100)}`);return f.apply(target,v)}; if(f.sync)Object.assign(call,{sync:f.sync});return call;}
  return Reflect.get(target,key,target);
 }}); }
 const proxied = new Proxy(db,{get(target,key){
  if(key==='prepare')return (sql:string)=>wrap(target.prepare(sql),sql);
  if(key==='batch')return (items:D1PreparedStatement[])=>{trace.push(`batch ${items.length}`);return target.batch(items)};
  return Reflect.get(target,key,target);
 }});
 const response=await app.request(root+'/analytics?account_id=a&style=restaurant',{}, { DB:proxied, RESTAURANT_TEST_ENABLED:'true', DEPLOY_ENV:'test' } as Env['Bindings']);
 const body=await response.json() as any; expect(response.status).toBe(200); body.data.resultId='fixed';
 const expected = JSON.parse((await import('node:fs')).readFileSync(new URL('../test-utils/analytics-speed-expected.json', import.meta.url), 'utf8'));
 // 既存の項目の互換性と、追加した会計集計の両方を確かめる。
 expected.data.analytics.checkout = {
  current: { average: null, enteredGroups: 0, groups: 0, missingGroups: 0, total: 0 },
  previous: { average: null, enteredGroups: 0, groups: 0, missingGroups: 0, total: 0 },
  daily: [{ date: '2026-10-15', total: null }],
 };
 for (const item of expected.data.items) item.checkoutAmount = null;
 expect(body).toEqual(expected);
 // 店舗の判定と、予約・席・確認の返事はそれぞれ1回の読み取りにまとめ、分析の写しの入れ替え（消す・入れる）は1回のまとめ書きにする。
 expect(trace).toHaveLength(27);
 expect(trace.filter(x => x.startsWith('batch '))).toEqual(['batch 3', 'batch 6', 'batch 2', 'batch 1', 'batch 2', 'batch 4', 'batch 4', 'batch 2']);
 // 一致がある場合も両方の注意欄へ残る。空配列の追加だけで試験を通さない。
 raw.exec(`UPDATE rt_reservations SET dining_snapshot_json=json_set(dining_snapshot_json,'$.courseAllergens',json('["卵"]')) WHERE id='r1'`);
 const matched=await app.request(root+'/analytics?account_id=a&style=restaurant',{}, { DB:db, RESTAURANT_TEST_ENABLED:'true', DEPLOY_ENV:'test' } as Env['Bindings']);
 expect(matched.status).toBe(200);
 const matchingBody=await matched.json() as typeof body;
 const expectedAttention=expected.data.sidebar.attention.map((item:Record<string,unknown>)=>({...item,allergenOverlap:['卵']}));
 expect(matchingBody.data.sidebar.attention).toEqual(expectedAttention);
 expect(matchingBody.data.analytics.sidebar.attention).toEqual(expectedAttention);

});
