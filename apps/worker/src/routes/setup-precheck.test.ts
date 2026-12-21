import { afterEach, beforeEach, expect, test } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite';
import { authMiddleware } from '../middleware/auth';
import { accountSettings } from './account-settings';
import type { Env } from '../worker-env';
let f: SqliteD1, app: Hono<Env>;
beforeEach(()=>{
  f=createTestD1({ loginPolicy: 'off',foreignKeys:true});
  for (const id of ['a','b']) f.raw.prepare('INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES(?,?,?,\'token\',\'secret\',?)').run(id,id,id,DEFAULT_TENANT_ID);
  f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope,permission_keys) VALUES('owner','店長','owner','owner-key',?,'all','[]'),('staff','担当','admin','staff-key',?,'accounts','[]'),('viewer','閲覧','staff','viewer-key',?,'all','[]')").run(DEFAULT_TENANT_ID,DEFAULT_TENANT_ID,DEFAULT_TENANT_ID);
  f.raw.exec("INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('staff','a','2026-10-11')");
  app=new Hono<Env>();app.use('*',authMiddleware);app.route('/',accountSettings);
});
afterEach(()=>f.raw.close());
const request=(accountId:string,method='GET',body?:unknown,key='owner-key')=>app.request('/api/account-settings/setup-precheck?accountId='+accountId,{method,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})},{DB:f.db} as Env['Bindings']);
const all = { coupons: true, visitStamps: false, bookingSites: true, googleBusiness: false };
test('まだ答えていない店は answers が null。4つ答えると店別に保存し、読み直しても残る',async()=>{
  expect(await (await request('a')).json()).toMatchObject({success:true,data:{version:0,answers:null}});
  const saved=await request('a','PUT',{accountId:'a',expectedVersion:0,answers:all});
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({data:{version:1,answers:all}});
  expect(await (await request('a')).json()).toMatchObject({data:{version:1,answers:all}});
  expect(await (await request('b')).json()).toMatchObject({data:{version:0,answers:null}});
  // 答えを変えると版が進む。
  expect((await request('a','PUT',{accountId:'a',expectedVersion:1,answers:{...all,coupons:false}})).status).toBe(200);
  expect(await (await request('a')).json()).toMatchObject({data:{version:2,answers:{...all,coupons:false}}});
});
test('旧い版・担当外・閲覧のみ・4つそろわない答え・知らない項目を拒む',async()=>{
  expect((await request('a','PUT',{accountId:'a',expectedVersion:0,answers:all})).status).toBe(200);
  expect((await request('a','PUT',{accountId:'a',expectedVersion:0,answers:all})).status).toBe(409);
  expect((await request('b','PUT',{accountId:'b',expectedVersion:0,answers:all},'staff-key')).status).toBe(403);
  expect((await request('a','PUT',{accountId:'a',expectedVersion:1,answers:all},'viewer-key')).status).toBe(403);
  expect((await request('a','PUT',{accountId:'a',expectedVersion:1,answers:{coupons:true,visitStamps:true,bookingSites:true}})).status).toBe(422);
  expect((await request('a','PUT',{accountId:'a',expectedVersion:1,answers:{...all,googleBusiness:'yes'}})).status).toBe(422);
  expect((await request('a','PUT',{accountId:'a',expectedVersion:1,answers:{...all,extra:true}})).status).toBe(422);
  expect((await request('b','GET',undefined,'staff-key')).status).toBe(403);
  expect(await (await request('a')).json()).toMatchObject({data:{version:1,answers:all}});
});
test('左メニューや機能のオン・オフの設定には書かない',async()=>{
  await request('a','PUT',{accountId:'a',expectedVersion:0,answers:{coupons:false,visitStamps:false,bookingSites:false,googleBusiness:false}});
  const keys=f.raw.prepare("SELECT key FROM account_settings WHERE line_account_id='a'").all().map((row:any)=>row.key);
  expect(keys).toEqual(['guide.setup_precheck_v1']);
});
