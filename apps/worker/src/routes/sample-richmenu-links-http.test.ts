import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { ACCOUNT_STYLES, RESTAURANT_GUIDE_MENU_IDS } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { styles } from './styles.js';

vi.mock('../services/account-access.js', () => ({
  getVisibleLineAccountScope: async () => ({ accounts:[{id:'a'}],allowedAccountIds:['a'],canSeeUnassigned:false }),
  canAccessAllLineAccounts: async (_db:unknown,_staff:unknown,ids:string[]) => ids.every(id=>id==='a'),
}));
let sql: SqliteD1;
beforeEach(()=>{
  sql=createTestD1({foreignKeys:true});
  sql.raw.exec(`INSERT INTO tenants(id,name) VALUES('tenant','QA-1209-本部');
    INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret,liff_id) VALUES('a','tenant','channel','QA-1209-店','fixture','fixture','shop-liff');
    INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('owner','QA-1209-担当','owner','fixture','tenant');
    INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','QA-1209-本部');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','QA-1209-店','shop','a');`);
});
afterEach(()=>sql.raw.close());
async function request(path:string,method='GET',body?:unknown){
  const app=new Hono<Env>();
  app.use('*',async(c,next)=>{c.set('staff',{id:'owner',name:'QA-1209-担当',tenantId:'tenant',role:'owner',readOnly:false} as Env['Variables']['staff']);await next()});
  app.route('/',styles);
  return app.request(path,{method,headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})},{DB:sql.db,DEPLOY_ENV:'test',WORKER_URL:'https://worker.example.test'} as Env['Bindings']);
}
function areas(){return sql.raw.prepare(`SELECT a.action_type,a.action_data,a.label FROM rich_menu_areas a JOIN rich_menu_pages p ON p.id=a.page_id JOIN rich_menu_groups g ON g.id=p.group_id WHERE g.account_id='a' ORDER BY a.id`).all() as Array<{action_type:string;action_data:string;label:string}>}
function expectCustomerLinks(){
  const rows=areas();expect(rows.length).toBeGreaterThan(0);
  for(const row of rows){
    if(row.action_type!=='uri')continue;
    const uri=JSON.parse(row.action_data).uri as string;
    if(!uri){expect(uri).toBe('');continue}
    const url=new URL(uri);expect(url.hostname).toBe('liff.line.me');expect(url.pathname.split('/')[1]).toBe('shop-liff');
  }
}
it.each(ACCOUNT_STYLES)('%sの標準見本を実APIで新規作成すると顧客用LIFFまたは未設定になる',async style=>{
  sql.raw.prepare("INSERT INTO account_styles(line_account_id,style,version,updated_at) VALUES('a',?,0,'now')").run(style);
  const r=await request('/api/dashboard/style?account_id=a','PUT',{expectedVersion:0,style,answers:{image:{mode:'configured',value:'simple'}}});
  expect(r.status,JSON.stringify(await r.clone().json())).toBe(200);expectCustomerLinks();
});
it.each(RESTAURANT_GUIDE_MENU_IDS)('飲食店の%sの新規見本も管理画面へ向けない',async preset=>{
  const r=await request('/api/dashboard/style?account_id=a','PUT',{expectedVersion:0,style:'restaurant',confirmInitialMenu:true,answers:{image:{mode:'configured',value:'simple'},restaurantMenuPreset:{mode:'configured',value:preset}}});
  expect(r.status,JSON.stringify(await r.clone().json())).toBe(200);expectCustomerLinks();
  for(const coupon of areas().filter(area=>area.label==='クーポン')) expect(JSON.parse(coupon.action_data).uri).toBe('https://liff.line.me/shop-liff/?page=coupons');
});
it('保存済みの初期セット定義の管理画面URLを新しい見本のクーポン一覧へ置き換える',async()=>{
  const definition={items:[{key:'menu',kind:'rich_menu',name:'お店のメニュー',buttons:[{label:'クーポン',feature:'coupons',actionType:'uri',actionData:'https://stg-admin.musubo.jp/'}]}]};
  const saved=await request('/api/hq/style-starter-sets/restaurant','PUT',{expectedVersion:0,definition,autoInsert:true});
  expect(await saved.clone().json()).toMatchObject({success:true});expect(saved.status).toBe(200);
  const preview=await request('/api/dashboard/style/starter-set?style=restaurant&account_id=a');
  expect(preview.status).toBe(200);
  expect((await preview.json() as {data:{preview:Array<{buttons:Array<{actionData:string}>}>}}).data.preview[0].buttons[0].actionData).toBe('https://liff.line.me/shop-liff/?page=coupons');
  const r=await request('/api/dashboard/style?account_id=a','PUT',{expectedVersion:0,style:'restaurant',answers:{image:{mode:'configured'},content:{mode:'configured',value:true},coupons:{mode:'configured',value:true}}});
  expect(await r.clone().json()).toMatchObject({success:true});expect(r.status).toBe(200);
  expect(areas()).toHaveLength(1);
  expect(JSON.parse(areas()[0].action_data).uri).toBe('https://liff.line.me/shop-liff/?page=coupons');
});
it.each([null,'shop-liff'])('LIFF=%sで、新しい見本の行き先を解決できない場合は空欄にし、保存済みの見本を変えない',async liffId=>{
  sql.raw.prepare("UPDATE line_accounts SET liff_id=? WHERE id='a'").run(liffId);
  sql.raw.exec(`INSERT INTO rich_menu_groups(id,account_id,name,chat_bar_text,size,status,default_page_id) VALUES('old','a','【見本】保存済み','メニュー','large','draft','old-page');
    INSERT INTO rich_menu_pages(id,group_id,order_index,name,alias_id) VALUES('old-page','old',0,'メニュー','old-page');
    INSERT INTO rich_menu_areas(id,page_id,bounds_x,bounds_y,bounds_width,bounds_height,action_type,action_data,label) VALUES('old-area','old-page',0,0,100,100,'uri','{"uri":"https://admin.musubo.jp/"}','保存済み');`);
  const before=sql.raw.prepare("SELECT * FROM rich_menu_areas WHERE id='old-area'").get();
  const definition={items:[{key:'menu',kind:'rich_menu',name:'お店のメニュー',buttons:[
    {label:'クーポン',feature:'coupons',actionType:'uri',actionData:'https://admin.musubo.jp/'},
    {label:'未指定の案内',feature:'content',actionType:'uri',actionData:'https://STG-ADMIN.musubo.jp.:443/templates'},
    {label:'店のサイト',feature:'content',actionType:'uri',actionData:'https://shop.example.test/menu'},
    {label:'別のドメイン',feature:'content',actionType:'uri',actionData:'https://admin.musubo.jp.example.test/menu'},
  ]}]};
  expect((await request('/api/hq/style-starter-sets/restaurant','PUT',{expectedVersion:0,definition,autoInsert:true})).status).toBe(200);
  const r=await request('/api/dashboard/style?account_id=a','PUT',{expectedVersion:0,style:'restaurant',answers:{image:{mode:'configured'},content:{mode:'configured',value:true},coupons:{mode:'configured',value:true}}});
  expect(r.status,JSON.stringify(await r.clone().json())).toBe(200);
  const rows=areas().filter(a=>a.label!=='保存済み');
  expect(rows).toHaveLength(4);
  expect(JSON.parse(rows.find(a=>a.label==='クーポン')!.action_data).uri).toBe(liffId?'https://liff.line.me/shop-liff/?page=coupons':'');
  expect(JSON.parse(rows.find(a=>a.label==='未指定の案内')!.action_data).uri).toBe('');
  expect(JSON.parse(rows.find(a=>a.label==='店のサイト')!.action_data).uri).toBe('https://shop.example.test/menu');
  expect(JSON.parse(rows.find(a=>a.label==='別のドメイン')!.action_data).uri).toBe('https://admin.musubo.jp.example.test/menu');
  expect(sql.raw.prepare("SELECT * FROM rich_menu_areas WHERE id='old-area'").get()).toEqual(before);
  expect(sql.raw.prepare("SELECT definition_json FROM style_starter_sets WHERE tenant_id='tenant'").get()).toEqual({definition_json:JSON.stringify(definition)});
});
it('新規の標準クーポンもLINEページが未設定なら空欄にする',async()=>{
  sql.raw.exec("UPDATE line_accounts SET liff_id=NULL WHERE id='a'");
  const r=await request('/api/dashboard/style?account_id=a','PUT',{expectedVersion:0,style:'restaurant',confirmInitialMenu:true,answers:{image:{mode:'configured',value:'simple'},restaurantMenuPreset:{mode:'configured',value:'natural'}}});
  expect(r.status,JSON.stringify(await r.clone().json())).toBe(200);
  const coupon=areas().find(a=>a.label==='クーポン');expect(coupon).toBeDefined();expect(JSON.parse(coupon!.action_data).uri).toBe('');
});
it('新しく作ったクーポンの顧客リンクは、回答を保存し直しても保つ',async()=>{
  const input={style:'restaurant',confirmInitialMenu:true,answers:{image:{mode:'configured',value:'simple'},restaurantMenuPreset:{mode:'configured',value:'natural'}}};
  for(const expectedVersion of [0,1]) {
    const r=await request('/api/dashboard/style?account_id=a','PUT',{...input,expectedVersion});
    expect(r.status,JSON.stringify(await r.clone().json())).toBe(200);
    expect(JSON.parse(areas().find(a=>a.label==='クーポン')!.action_data).uri).toBe('https://liff.line.me/shop-liff/?page=coupons');
  }
});
it.each(['standard','restaurant'] as const)('%sの旧定義の未指定クーポンも自店LIFFへ解決する',async style=>{
  sql.raw.prepare("INSERT INTO account_styles(line_account_id,style,version,updated_at) VALUES('a',?,0,'now')").run(style);
  const definition={items:[{key:'menu',kind:'rich_menu',name:'ご案内',buttons:[{label:'クーポン',feature:'coupons'}]}]};
  expect((await request(`/api/hq/style-starter-sets/${style}`,'PUT',{expectedVersion:0,definition,autoInsert:true})).status).toBe(200);
  const r=await request('/api/dashboard/style?account_id=a','PUT',{expectedVersion:0,style,answers:{image:{mode:'configured'},content:{mode:'configured',value:true},coupons:{mode:'configured',value:true}}});
  expect(r.status,JSON.stringify(await r.clone().json())).toBe(200);
  expect(areas()).toHaveLength(1);expect(JSON.parse(areas()[0].action_data).uri).toBe('https://liff.line.me/shop-liff/?page=coupons');
});
it('管理画面の予約・履歴・スタンプも同じ店の既存の行き先へ解決する',async()=>{
  sql.raw.exec("INSERT INTO rt_reservation_links(store_id,token) VALUES('store','own-token')");
  const definition={items:[{key:'menu',kind:'rich_menu',name:'お店のメニュー',buttons:[
    {label:'予約',feature:'booking',actionType:'uri',actionData:'https://admin.musubo.jp/booking'},
    {label:'履歴',feature:'booking',actionType:'uri',actionData:'https://stg-admin.musubo.jp/booking/history'},
    {label:'スタンプ',feature:'stamps',actionType:'uri',actionData:'https://admin.musubo.jp/visit-stamps'},
  ]}]};
  expect((await request('/api/hq/style-starter-sets/restaurant','PUT',{expectedVersion:0,definition,autoInsert:true})).status).toBe(200);
  const r=await request('/api/dashboard/style?account_id=a','PUT',{expectedVersion:0,style:'restaurant',answers:{image:{mode:'configured'},content:{mode:'configured',value:true},booking:{mode:'configured',value:true},stamps:{mode:'configured',value:true}}});
  expect(r.status,JSON.stringify(await r.clone().json())).toBe(200);
  expectCustomerLinks();
  expect(new URL(JSON.parse(areas().find(a=>a.label==='予約')!.action_data).uri).searchParams.get('token')).toBe('own-token');
  expect(new URL(JSON.parse(areas().find(a=>a.label==='履歴')!.action_data).uri).searchParams.get('view')).toBe('mine');
  expect(new URL(JSON.parse(areas().find(a=>a.label==='スタンプ')!.action_data).uri).searchParams.get('page')).toBe('visit-stamps');
});
it('統括が未編集の既存見本へ新版を配る時も、管理画面URIと暗黙クーポンを顧客用へ解決する',async()=>{
  const hq='/api/hq/style-starter-sets/restaurant';
  const definition={items:[{key:'menu',kind:'rich_menu',name:'お店のメニュー',buttons:[{label:'クーポン',feature:'coupons',actionType:'uri',actionData:'https://liff.line.me/shop-liff/?page=coupons'}]}]};
  expect((await request(hq,'PUT',{expectedVersion:0,definition,autoInsert:true})).status).toBe(200);
  const created=await request('/api/dashboard/style?account_id=a','PUT',{expectedVersion:0,style:'restaurant',answers:{image:{mode:'configured'},content:{mode:'configured',value:true},coupons:{mode:'configured',value:true}}});
  expect(created.status,JSON.stringify(await created.clone().json())).toBe(200);
  const before=sql.raw.prepare("SELECT target_id FROM style_starter_items WHERE line_account_id='a' AND item_key='menu'").get();
  const next={items:[{key:'menu',kind:'rich_menu',name:'お店の新しいメニュー',buttons:[
    {label:'クーポン',feature:'coupons',actionType:'uri',actionData:'https://stg-admin.musubo.jp/'},
    {label:'クーポン一覧',feature:'coupons'},
    {label:'未指定の案内',feature:'content',actionType:'uri',actionData:'https://admin.musubo.jp/templates'},
  ]}]};
  expect((await request(hq,'PUT',{expectedVersion:1,definition:next,autoInsert:true})).status).toBe(200);
  const plan=await request(hq+'/preflight','POST',{expectedVersion:2,target:{accountIds:['a']}});
  expect(plan.status,JSON.stringify(await plan.clone().json())).toBe(200);
  const {data}=await plan.json() as {data:{token:string;editedCount:number}};
  expect(data.editedCount).toBe(0);
  const applied=await request(hq+'/distribute','POST',{expectedVersion:2,target:{accountIds:['a']},token:data.token,confirmed:true});
  expect(applied.status,JSON.stringify(await applied.clone().json())).toBe(200);
  expect(sql.raw.prepare("SELECT target_id FROM style_starter_items WHERE line_account_id='a' AND item_key='menu'").get()).toEqual(before);
  expect(sql.raw.prepare("SELECT COUNT(*) n FROM rich_menu_groups WHERE account_id='a'").get()).toEqual({n:1});
  expect(areas()).toHaveLength(3);
  for(const label of ['クーポン','クーポン一覧']) expect(JSON.parse(areas().find(area=>area.label===label)!.action_data).uri).toBe('https://liff.line.me/shop-liff/?page=coupons');
  expect(JSON.parse(areas().find(area=>area.label==='未指定の案内')!.action_data).uri).toBe('');
});

it.each(['standard','restaurant'] as const)('%sの新しい見本：お問い合わせは次にすることまで送り、お店が決めた文・クーポンの行き先は保つ',async style=>{
  sql.raw.prepare("INSERT INTO account_styles(line_account_id,style,version,updated_at) VALUES('a',?,0,'now')").run(style);
  const definition={items:[{key:'menu',kind:'rich_menu',name:'ご案内',buttons:[
    {label:'お問い合わせ',feature:'contact'},
    {label:'クーポン',feature:'coupons',actionType:'message',actionData:'クーポン'},
  ]}]};
  expect((await request(`/api/hq/style-starter-sets/${style}`,'PUT',{expectedVersion:0,definition,autoInsert:true})).status).toBe(200);
  const r=await request('/api/dashboard/style?account_id=a','PUT',{expectedVersion:0,style,answers:{image:{mode:'configured'},content:{mode:'configured',value:true},coupons:{mode:'configured',value:true}}});
  expect(r.status,JSON.stringify(await r.clone().json())).toBe(200);
  const contact=areas().find(a=>a.label==='お問い合わせ')!;
  expect(contact.action_type).toBe('message');
  expect(JSON.parse(contact.action_data).text).toBe('お問い合わせ（このトークに、聞きたいことを続けて送ってください）');
  expect(JSON.parse(areas().find(a=>a.label==='クーポン')!.action_data).uri).toBe('https://liff.line.me/shop-liff/?page=coupons');
});
it('お問い合わせの文をお店が決めている時は、その文のまま作る',async()=>{
  const definition={items:[{key:'menu',kind:'rich_menu',name:'ご案内',buttons:[{label:'お問い合わせ',feature:'contact',actionType:'message',actionData:'スタッフを呼ぶ'}]}]};
  expect((await request('/api/hq/style-starter-sets/restaurant','PUT',{expectedVersion:0,definition,autoInsert:true})).status).toBe(200);
  const r=await request('/api/dashboard/style?account_id=a','PUT',{expectedVersion:0,style:'restaurant',answers:{image:{mode:'configured'},content:{mode:'configured',value:true}}});
  expect(r.status,JSON.stringify(await r.clone().json())).toBe(200);
  expect(JSON.parse(areas()[0].action_data).text).toBe('スタッフを呼ぶ');
});
