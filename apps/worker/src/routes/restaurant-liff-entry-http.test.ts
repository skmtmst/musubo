import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../index.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
let sql: SqliteD1;
let env: Env['Bindings'];
beforeEach(() => {
  sql = createTestD1();
  sql.raw.exec(`
    UPDATE tenants SET feature_packs='["restaurant"]';
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id)
      VALUES('account','channel','QA-1209-店','','','login','liff');
    INSERT INTO users(id,display_name) VALUES('user','QA-1209-本人');
    INSERT INTO friends(id,line_user_id,line_account_id,display_name,user_id)
      VALUES('friend','Ufixture','account','QA-1209-本人','user');
    INSERT INTO rt_organizations(id,account_id,name) VALUES('org','account','QA-1209-店');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','QA-1209-店','store','account');
    INSERT INTO rt_reservation_links(store_id,token) VALUES('store','entry');
    INSERT INTO rt_menu_items(id,store_id,name,kind,price,status,duration_minutes,description)
      VALUES('course','store','QA-1209-コース','course',3000,'active',90,'旬の料理');
  `);
  env = { DB: sql.db, LINE_LOGIN_CHANNEL_ID: 'login', DEPLOY_ENV:'test', RESTAURANT_TEST_ENABLED:'true' } as Env['Bindings'];
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({sub:'Ufixture',aud:'login',exp:Math.floor(Date.now()/1000)+3600})));
});
afterEach(() => {sql.raw.close();vi.unstubAllGlobals();});
const token='fixture.eyJhdWQiOiJsb2dpbiJ9.signature';
const get = (path:string, auth=true) => app.request(path + (path.includes('?')?'&':'?')+'liffId=liff', {headers:auth?{Authorization:`Bearer ${token}`} : {}}, env);
describe('飲食店LIFFの実Worker入口', () => {
  it('初回の保存UUIDがnullでも本人を結び付ける', async () => {
    const response=await app.request('/api/liff/link?liffId=liff',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken:token,existingUuid:null})},env);
    expect(await response.clone().json()).toMatchObject({success:true,data:{userId:'user'}});
    expect(response.status).toBe(200);
  });
  it('未連携の本人もnullのUUIDから新しく結び付け、不正な型は拒否する', async () => {
    sql.raw.exec("UPDATE friends SET user_id=NULL WHERE id='friend'");
    const send = (existingUuid: unknown) => app.request('/api/liff/link?liffId=liff', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken:token,existingUuid})},env);
    const response = await send(null);
    expect(response.status).toBe(200);
    const body = await response.json() as {data:{userId:string}};
    expect(sql.raw.prepare('SELECT user_id FROM friends WHERE id=?').get('friend')).toEqual({user_id:body.data.userId});
    expect((await send(123)).status).toBe(400);
  });
  it('LINE本人確認を通してリンク・コース・メニューを読み、未認証は拒否する', async () => {
    for(const path of ['/api/liff/restaurant/link/entry','/api/liff/restaurant/courses?storeId=store','/api/liff/restaurant/menu?storeId=store']) {
      const response=await get(path);
      expect(await response.clone().json()).toMatchObject({success:true});
      expect(response.status).toBe(200);
      expect((await get(path,false)).status).toBe(401);
    }
  });
});
