import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { readFileSync } from 'node:fs';
import { DEFAULT_TENANT_ID, emptyHoursWorkspace } from '@line-crm/shared';
import { createStyleScheduleFixture } from '../test-utils/style-schedule-fixture.js';
import { ADMIN_SESSION_BEARER_PREFIX, authMiddleware } from '../middleware/auth.js';
import type { Env } from '../worker-env.js';
import { restaurantTest } from './restaurant-test.js';
import { restaurantGoogle } from './restaurant-google.js';
import { restaurantGoogleProfile } from './restaurant-google-profile.js';
import { restaurantGooglePosts } from './restaurant-google-posts.js';
import { restaurantGooglePerformance } from './restaurant-google-performance.js';

let fixture: ReturnType<typeof createStyleScheduleFixture>;
let app: Hono<Env>;
const migration = () => readFileSync(new URL('../../../../packages/db/migrations/832_restaurant_scope_items.sql', import.meta.url), 'utf8');
const googleDraftActions: Array<[string,string]> = [
  ['POST','google/reviews/sync'], ['POST','google/profile/sync'], ['POST','google/posts/sync'], ['POST','google/performance/sync'],
  ['POST','google/reviews/missing/draft/generate'], ['PUT','google/reviews/missing/draft'],
  ['POST','google/hours/propose'], ['POST','google/hours/from-closure'], ['POST','google/profile/propose'], ['POST','google/changes/missing/cancel'],
  ['POST','google/posts'], ['PUT','google/posts/missing'], ['POST','google/posts/missing/cancel'],
];
const env = () => ({ DB:fixture.db, DEPLOY_ENV:'test', RESTAURANT_TEST_ENABLED:'true', GOOGLE_BUSINESS_ENABLED:'true', GOOGLE_BUSINESS_WRITE_ENABLED:'true' }) as Env['Bindings'];
const req = (path:string,method='GET',body:unknown={}) => app.request(`/api/restaurant-test/${path}${path.includes('?')?'&':'?'}account_id=a`, {
  method,headers:{Authorization:`Bearer ${ADMIN_SESSION_BEARER_PREFIX}scope-operator-session`,'Content-Type':'application/json'},
  ...(['GET','HEAD'].includes(method)?{}:{body:JSON.stringify(body)}),
},env());
function grant(edit:string[],view:string[]=[],readOnly=false) {
  fixture.raw.prepare("UPDATE staff_members SET permission_keys=?,view_permission_keys=?,access_level=? WHERE id='operator'")
    .run(JSON.stringify(edit),JSON.stringify(view),readOnly?'read_only':'full');
}
beforeEach(async()=>{
  fixture=createStyleScheduleFixture();
  fixture.raw.prepare('UPDATE rt_organizations SET tenant_id=?').run(DEFAULT_TENANT_ID);
  fixture.raw.exec(`UPDATE tenants SET feature_packs='["restaurant"]';
    INSERT INTO rt_inventory_slots(id,store_id,starts_at,total_capacity) VALUES('slot','store','2098-01-10T09:00:00Z',8);
    INSERT INTO rt_channel_close_tasks(id,store_id,slot_id,channel,status,reason,remaining_seats) VALUES('task','store','slot','hotpepper','close','full',0),('reopened-task','store','slot','tabelog','reopen','limited',1);`);
  fixture.raw.prepare(`INSERT INTO staff_members(id,name,role,api_key,tenant_id,role_bundle,permission_keys,view_permission_keys,account_scope)
    VALUES('operator','運用','staff','scope-operator-key',?,'operations','[]','[]','all')`).run(DEFAULT_TENANT_ID);
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('scope-operator-session')))).map(b=>b.toString(16).padStart(2,'0')).join('');
  fixture.raw.prepare("INSERT INTO admin_sessions(token_hash,staff_id,expires_at) VALUES(?,'operator','2099-01-01T00:00:00Z')").run(hash);
  app=new Hono<Env>();app.use('*',authMiddleware);
  for(const router of [restaurantTest,restaurantGoogle,restaurantGoogleProfile,restaurantGooglePosts,restaurantGooglePerformance])app.route('/',router);
  vi.stubGlobal('fetch',vi.fn(()=>{throw Error('unexpected external call');}));
});
afterEach(()=>{fixture.raw.close();vi.unstubAllGlobals();});

describe('運用を広げ、受付の他サイト作業だけを予約の鍵でも許す',()=>{
  it('移行済みoperationsはGoogleの13操作の鍵検査を通り、受付・見るだけは13操作を拒否する',async()=>{
    fixture.raw.exec(migration());
    for(const [method,path] of googleDraftActions)expect((await req(path,method)).status,path).not.toBe(403);
    for(const bundle of ['reception','view_only']){
      fixture.raw.prepare("UPDATE staff_members SET role_bundle=?,permission_keys='[]',view_permission_keys='[]' WHERE id='operator'").run(bundle);
      fixture.raw.exec(migration());
      for(const [method,path] of googleDraftActions)expect((await req(path,method)).status,`${bundle} ${path}`).toBe(403);
    }
  });
  it('Googleの営業時間の保存と案の確認も、Google編集鍵で入力検査まで進める',async()=>{
    grant(['/restaurant-test/google']);
    // 不正入力は400。管理者限定による403で止めない。
    expect((await req('google/hours/workspace','PUT')).status).toBe(400);
    const saved=await req('google/hours/workspace','PUT',{expectedVersion:0,data:emptyHoursWorkspace()});
    expect(saved.status,await saved.clone().text()).toBe(200);
    expect(fixture.raw.prepare("SELECT json_extract(value,'$.version') AS version FROM account_settings WHERE key='google.hours.store'").get()).toEqual({version:1});
    const review=await req('google/hours/review','POST');
    expect(review.status,await review.clone().text()).not.toBe(403);
  });
  it('予約editだけで媒体作業の一覧・開いた・完了を操作でき、休業は操作できない',async()=>{
    grant(['/restaurant-test/reservations']);
    expect((await req('channel-close-tasks')).status).toBe(200);
    expect((await req('channel-close-tasks/reopened-task/opened','POST',{expectedGeneration:1})).status).toBe(200);
    expect((await req('channel-close-tasks/task/done','POST',{})).status).toBe(200);
    expect(fixture.raw.prepare("SELECT status FROM rt_channel_close_tasks WHERE id='task'").get()).toEqual({status:'done'});
    for(const [method,path] of [['POST','closures'],['PATCH','closures/missing'],['DELETE','closures/missing']] as const)
      expect((await req(path,method)).status).toBe(403);
  });
  it('入口の予約鍵の例外は媒体作業だけで、休業や在庫数には広がらない',async()=>{
    grant(['/restaurant-test/reservations']);
    const boundary=new Hono<Env>();boundary.use('*',authMiddleware);
    boundary.all('/api/restaurant-test/*',c=>c.json({success:true}));
    for(const [method,path,status] of [
      ['GET','channel-close-tasks',200],['POST','channel-close-tasks/task/opened',200],['POST','channel-close-tasks/task/done',200],
      ['POST','closures',403],['PATCH','closures/task',403],['DELETE','closures/task',403],['PUT','inventory/slot',403],
      ['POST','channel-close-tasks/task/other',403],['POST','channel-close-tasks/task/opened/other',403],
    ] as const){
      const response=await boundary.request(`/api/restaurant-test/${path}`,{method,headers:{Authorization:`Bearer ${ADMIN_SESSION_BEARER_PREFIX}scope-operator-session`}},env());
      expect(response.status,path).toBe(status);
    }
  });
  it.each(['none','view','read_only'] as const)('%sは予約の例外で媒体作業を書き換えられない',async mode=>{
    grant(mode==='read_only'?['/restaurant-test/reservations']:[],mode==='view'?['/restaurant-test/reservations']:[],mode==='read_only');
    for(const action of ['opened','done'])expect((await req(`channel-close-tasks/task/${action}`,'POST',{expectedGeneration:1})).status).toBe(403);
    expect(fixture.raw.prepare("SELECT status FROM rt_channel_close_tasks WHERE id='task'").get()).toEqual({status:'close'});
  });
  it('編集鍵があっても、Googleの接続・本公開とフォローの送信・開始は管理者だけ',async()=>{
    grant(['/restaurant-test/google','/restaurant-test/line-followup']);
    for(const [method,path] of [
      ['POST','google/connect/start'],['POST','google/connect/select-location'],['POST','google/disconnect'],
      ['POST','google/reviews/missing/reply'],['POST','google/changes/missing/send'],['POST','google/posts/missing/publish'],['POST','google/posts/missing/remove'],
      ['POST','followups/store/engines/reservation_created/test-send'],['POST','followups/store/engines/reservation_created/start'],['POST','followups/store/request-start'],
    ] as const)expect((await req(path,method)).status,path).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });
});

const serviceBoundary=(method='GET',body?:unknown)=>app.request('/api/restaurant-test/service-period-boundary?account_id=a&storeId=store',{
 method,headers:{Authorization:`Bearer ${ADMIN_SESSION_BEARER_PREFIX}scope-operator-session`,'Content-Type':'application/json'},
 ...(body===undefined?{}:{body:JSON.stringify(body)}),
},env());
it.each(['operations','reception','view_only'] as const)('%sはディナー開始と営業時間を読めるが、保存は管理者だけ',async bundle=>{
 fixture.raw.prepare("UPDATE staff_members SET role_bundle=?,access_level=? WHERE id='operator'").run(bundle,bundle==='view_only'?'read_only':'full');
 fixture.raw.exec(migration());
 expect((await serviceBoundary()).status).toBe(200);
 const saved=await serviceBoundary('PUT',{storeId:'store',dinnerFromMinute:1050,expectedRevision:0});
 expect(saved.status,await saved.clone().text()).toBe(403);
 const rows=fixture.raw.prepare("SELECT value FROM account_settings WHERE key='restaurant.service_period_boundary:store'").all();
 expect(rows.length).toBe(0);
 expect((await req('opening-hours?storeId=store')).status).toBe(200);
 expect((await req('opening-hours','PUT',{storeId:'store',hours:[],expectedVersion:0})).status).toBe(403);
});
it.each(['none','view','other','read_only'] as const)('%sはディナー開始設定を書き換えられない',async level=>{
 grant(level==='other'?['/restaurant-test/menu']:level==='read_only'?['/restaurant-test/inventory']:[],level==='view'?['/restaurant-test/inventory']:[],level==='read_only');
 expect((await serviceBoundary()).status).toBe(level==='view'||level==='read_only'?200:403);
 expect((await serviceBoundary('PUT',{storeId:'store',dinnerFromMinute:1050,expectedRevision:0})).status).toBe(403);
 expect(fixture.raw.prepare("SELECT COUNT(*) n FROM account_settings WHERE key='restaurant.service_period_boundary:store'").get()).toEqual({n:0});
 expect(fetch).not.toHaveBeenCalled();
});

it.each(['owner','admin'] as const)('%sは営業時間とディナー開始の両方を保存できる',async role=>{
 fixture.raw.prepare("UPDATE staff_members SET role=? WHERE id='operator'").run(role);
 const hours=Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'12:00',closesAt:'18:00'}]}));
 expect((await req('opening-hours','PUT',{storeId:'store',hours,expectedVersion:0})).status).toBe(200);
 expect((await serviceBoundary('PUT',{storeId:'store',dinnerFromMinute:1050,expectedRevision:0})).status).toBe(200);
 expect(await(await serviceBoundary()).json()).toMatchObject({data:{dinnerFromMinute:1050,revision:1}});
});
