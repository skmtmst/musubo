import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@line-crm/shared/server';
import { jstDateOffset } from '@line-crm/shared';
import { app } from '../index.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { resetVerifiedTokensForTest } from './restaurant-customer-identity.js';
import type { Env } from '../worker-env.js';
let db:SqliteD1;
let env:Env['Bindings'];
const date=jstDateOffset(10);
const paths=[`/api/liff/restaurant/availability?date=${date}`,`/api/liff/restaurant/availability/week?dates=${date}`];
const request=(path:string,options:{token?:string|null;store?:string;ip?:string}={})=>app.request(`${path}&liffId=liff1&storeId=${options.store??'store'}&guestCount=2`,{headers:{...(options.token===null?{}:{Authorization:`Bearer ${options.token??'one'}`}), 'cf-connecting-ip':options.ip??'198.51.100.60'}},env);
beforeEach(()=>{
 db=createTestD1();resetVerifiedTokensForTest();
 db.raw.exec(`INSERT INTO tenants(id,name,feature_packs) VALUES('t1','Fixture','["restaurant"]'),('t2','Fixture','["restaurant"]');
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id,tenant_id) VALUES
 ('a1','c1','Fixture','','','login1','liff1','t1'),('a2','c2','Fixture','','','login2','liff2','t1'),('a3','c3','Fixture','','','login3','liff3','t2');
 INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('f1','Uone','a1','Fixture');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a1','Fixture'),('org2','a2','Fixture'),('org3','a3','Fixture');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','Fixture','s','a1'),('sibling','org2','Fixture','s','a2'),('foreign','org3','Fixture','s','a3');
 INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('table','store','1','Fixture','table',4);
 INSERT INTO booking_settings(id,line_account_id,booking_window_days,cutoff_minutes_before,cancel_deadline_minutes_before) VALUES('bs','a1',365,0,0);`);
 db.raw.prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store',?,'fixture')").run(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'12:00',closesAt:'18:00'}]}))));
 env={DB:db.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings'];
 vi.stubGlobal('fetch',vi.fn(async(_url:unknown,init?:RequestInit)=>{
  const form=new URLSearchParams(String(init?.body));
  return Response.json({sub:'U'+form.get('id_token'),aud:form.get('client_id'),exp:Math.floor(Date.now()/1000)+3600});
 }));
 vi.spyOn(logger,'info').mockImplementation(()=>{});
});
afterEach(()=>{db.raw.close();vi.restoreAllMocks();vi.unstubAllGlobals();});
describe.each(paths)('%s は同じ本人・店・アカウントの守りを通す',path=>{
 it('本人の店なら空きを返す',async()=>{
  const response=await request(path);expect(response.status).toBe(200);
  const {data}=await response.json() as {data:unknown};expect(Array.isArray(data)?data[0]:data).toMatchObject({storeId:'store',date,guestCount:2});
 });
 it('本人確認なし・LINE検証の拒否・異なるaud・期限切れを通さない',async()=>{
  expect((await request(path,{token:null})).status).toBe(401);
  for(const payload of [null,{sub:'Uone',aud:'wrong',exp:Date.now()/1000+3600},{sub:'Uone',aud:'login1',exp:1}]){
   resetVerifiedTokensForTest();vi.mocked(fetch).mockResolvedValueOnce(payload?Response.json(payload):Response.json({}, {status:401}));
   expect((await request(path)).status).toBe(401);
  }
 });
 it('友だち未追加・未登録を通さない',async()=>{
  db.raw.exec("UPDATE friends SET is_following=0 WHERE id='f1'");expect((await request(path)).status).toBe(403);
  expect((await request(path,{token:'unknown'})).status).toBe(403);
 });
 it('同じ統括の別アカウント・別統括の店を通さない',async()=>{
  for(const store of ['sibling','foreign'])expect((await request(path,{store})).status).toBe(404);
 });
 it('停止したアカウント・無効な機能・環境不明を通さない。本番は通す',async()=>{
  db.raw.exec("UPDATE line_accounts SET is_active=0 WHERE id='a1'");expect((await request(path)).status).toBe(404);
  db.raw.exec("UPDATE line_accounts SET is_active=1 WHERE id='a1';INSERT INTO account_settings(id,line_account_id,key,value) VALUES('disabled','a1','feature.restaurant_test','false')");expect((await request(path)).status).toBe(404);
  db.raw.exec("DELETE FROM account_settings WHERE id='disabled'");
  for(const DEPLOY_ENV of [undefined,'prod']){env={...env,DEPLOY_ENV};expect((await request(path)).status).toBe(404);}
  env={...env,DEPLOY_ENV:'production',RESTAURANT_TEST_ENABLED:'false'};expect((await request(path)).status).toBe(404);
  env={...env,DEPLOY_ENV:'production',RESTAURANT_TEST_ENABLED:'true'};
  db.raw.exec("DELETE FROM account_styles WHERE line_account_id='a1'");expect((await request(path)).status).toBe(404);
  db.raw.exec("INSERT INTO account_styles(line_account_id,style,selection_mode,selected_at,updated_at) VALUES('a1','restaurant','configured','2026-12-23T00:00:00Z','2026-12-23T00:00:00Z')");expect((await request(path)).status).toBe(200);
 });
});
it.each([0,1])('空き照会のIP予算を使い切ったら別の照会口も429（向き%s）',async direction=>{
 const ip=`198.51.100.${70+direction}`;
 for(let i=0;i<3000;i++)expect((await request(paths[direction],{token:null,ip})).status).toBe(401);
 for(const path of [paths[1-direction],paths[direction]]){
  const response=await request(path,{ip});expect(response.status).toBe(429);expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
 }
},30_000);
