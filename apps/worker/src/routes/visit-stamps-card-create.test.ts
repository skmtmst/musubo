import {Hono} from 'hono';import {describe,it,expect,beforeEach,afterEach} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';import {visitStamps} from './visit-stamps.js';import type {Env} from '../worker-env.js';
import {saveStampCard} from '../services/visit-stamps.js';
import {findCreatedStampCard,saveStampCardWithNextTier} from '../services/visit-stamp-definition-save.js';
import type {VisitStampSettings} from '@line-crm/shared';

/*
 * カードを作る保存の二重防止（サーバー側）。
 * - 次の種類の口：元カードの版を条件に、次の種類の作成と元カードの保存を1つの batch で書く。版が違えば何も書かない。
 * - 新しいカード：送信の鍵（UUID）をカードの id に使い、同じ鍵なら作らずに今の内容を返す。
 */
const tenant='00000000-0000-4000-8000-000000000001';
const base:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:1,firstVisitBonus:0,expiryMonths:null,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'reward',name:'特典',stamps:1}]};
const parentSettings:VisitStampSettings={...base,tier:'normal',completion:'next_card',nextCardId:null,upgradeAfterGoals:1};
const nextSettings:VisitStampSettings={...base,tier:'silver',completion:'repeat',nextCardId:null};
const KEY='5f2b8c1e-3d4a-4b6c-9e8f-0a1b2c3d4e5f';
let f:SqliteD1;let app:Hono<Env>;
const count=()=>(f.raw.prepare('SELECT COUNT(*) AS n FROM visit_stamp_cards').get() as {n:number}).n;
const row=(id:string)=>f.raw.prepare('SELECT name,version,settings_json FROM visit_stamp_cards WHERE id=?').get(id) as {name:string;version:number;settings_json:string};
const accountsOf=(id:string)=>(f.raw.prepare('SELECT line_account_id AS a FROM visit_stamp_card_accounts WHERE card_id=? ORDER BY a').all(id) as Array<{a:string}>).map(r=>r.a);
function call(path:string,method='GET',body?:unknown){return app.request(`https://localhost${path}`,{method,headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})},{DB:f.db} as Env['Bindings']);}
const shops=(n:number)=>Array.from({length:n},(_,i)=>i===0?'shop':i===1?'other':`shop-${i}`);
function addShops(ids:string[]){for(const a of ids)f.raw.prepare('INSERT OR IGNORE INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id,login_channel_id) VALUES(?,?,?,\'unused\',\'token\',?,?)').run(a,a,a,tenant,'login-'+a);}
async function parentCard(accountIds:string[]){return saveStampCard(f.db,tenant,{name:'カード',accountIds,active:true,expectedVersion:0,settings:base});}
const nextTierBody=(accountIds:string[],expectedVersion:number)=>({card:{name:'カード',accountIds,active:true,expectedVersion,settings:parentSettings},next:{name:'カード（シルバー）',accountIds,active:true,expectedVersion:0,settings:nextSettings}});
const createBody=(over:Record<string,unknown>={})=>({name:'新しいカード',accountIds:['shop'],active:true,expectedVersion:0,settings:base,requestId:KEY,...over});

beforeEach(()=>{
 f=createTestD1({now:()=>new Date()});addShops(['shop','other']);
 f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','unused',?)").run(tenant);
 app=new Hono<Env>();app.use('/api/visit-stamps/*',async(c,next)=>{c.set('staff',{id:'staff',name:'店員',role:'admin',readOnly:false,tenantId:tenant});await next();});app.route('/',visitStamps);
});
afterEach(()=>{f.raw.close();});
/** 今の人が見られる店を shop だけにする。 */
function scopeToShop(){f.raw.exec("UPDATE staff_members SET account_scope='accounts' WHERE id='staff';INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('staff','shop','now')");}

describe('次の種類の口（元カードの版を条件に1つの batch）',()=>{
 it('成功すると次の種類を1枚作り、元カードがそれを指し、版が1つ進む',async()=>{
  const parent=await parentCard(['shop']);const before=count();
  const res=await call(`/api/visit-stamps/cards/${parent.id}/next-tier`,'POST',nextTierBody(['shop'],parent.version));
  expect(res.status).toBe(201);const data=(await res.json() as any).data;
  expect(count()).toBe(before+1);expect(data.card.id).toBe(parent.id);expect(data.card.settings.nextCardId).toBe(data.nextCard.id);
  expect(row(parent.id).version).toBe(parent.version+1);expect(accountsOf(data.nextCard.id)).toEqual(['shop']);
 });
 it('成功の後に同じ内容をもう一度送っても、版が進んでいるので 409 で何も書かない（2枚目を作らない）',async()=>{
  const parent=await parentCard(['shop']);const body=nextTierBody(['shop'],parent.version);
  expect((await call(`/api/visit-stamps/cards/${parent.id}/next-tier`,'POST',body)).status).toBe(201);
  const afterFirst={n:count(),parent:row(parent.id)};
  const again=await call(`/api/visit-stamps/cards/${parent.id}/next-tier`,'POST',body);
  expect(again.status).toBe(409);expect((await again.json() as any).error).toBe('ほかで変わりました。画面を読み直してください');
  expect(count()).toBe(afterFirst.n);expect(row(parent.id)).toEqual(afterFirst.parent);
 });
 it('古い版のままでは、元カードの店の行も期限も変えず、次の種類もその店の行も作らない',async()=>{
  const parent=await parentCard(['shop']);
  f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-mine','shop')");
  f.raw.prepare("INSERT INTO visit_stamp_wallets(card_id,friend_id,balance,expires_at) VALUES(?,'friend',1,'2027-01-31T15:00:00Z')").run(parent.id);
  await saveStampCard(f.db,tenant,{name:'ほかで変えた',accountIds:['shop'],active:true,expectedVersion:parent.version,settings:base},parent.id);
  const before={n:count(),parent:row(parent.id),accounts:accountsOf(parent.id)};
  // 古い版で、店を「other」だけに替え、期限を無しにする保存。どれも入ってはいけない。
  const stale=nextTierBody(['other'],parent.version);
  const res=await call(`/api/visit-stamps/cards/${parent.id}/next-tier`,'POST',{...stale,card:{...stale.card,settings:{...parentSettings,expiryBasis:'none'}}});
  expect(res.status).toBe(409);
  expect(count()).toBe(before.n);expect(row(parent.id)).toEqual(before.parent);expect(accountsOf(parent.id)).toEqual(before.accounts);
  expect(f.raw.prepare('SELECT expires_at FROM visit_stamp_wallets WHERE card_id=?').get(parent.id)).toEqual({expires_at:'2027-01-31T15:00:00Z'});
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM visit_stamp_card_accounts WHERE card_id NOT IN (SELECT id FROM visit_stamp_cards)').get()).toEqual({n:0});
 });
 it('確かめの後・batch の前に版が進んでも、元カードの店の行も期限も変えず、次の種類もその店の行も作らない',async()=>{
  const parent=await parentCard(['shop']);
  f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-mine','shop')");
  f.raw.prepare("INSERT INTO visit_stamp_wallets(card_id,friend_id,balance,expires_at) VALUES(?,'friend',1,'2027-01-31T15:00:00Z')").run(parent.id);
  let before={n:0,parent:row(parent.id),accounts:accountsOf(parent.id)};
  const db=interrupting(async()=>{
   await saveStampCard(f.db,tenant,{name:'ほかで変えた',accountIds:['shop'],active:true,expectedVersion:parent.version,settings:base},parent.id);
   before={n:count(),parent:row(parent.id),accounts:accountsOf(parent.id)};
  });
  // 確かめの時は今の版。店を「other」だけに替え、期限を無しにする保存。割り込みの後なので、どれも入ってはいけない。
  const body=nextTierBody(['other'],parent.version);
  await expect(saveStampCardWithNextTier(db,tenant,{id:parent.id},{...body.card,settings:{...parentSettings,expiryBasis:'none'}},body.next)).rejects.toMatchObject({status:409});
  expect(count()).toBe(before.n);expect(row(parent.id)).toEqual(before.parent);expect(accountsOf(parent.id)).toEqual(before.accounts);
  expect(f.raw.prepare('SELECT expires_at FROM visit_stamp_wallets WHERE card_id=?').get(parent.id)).toEqual({expires_at:'2027-01-31T15:00:00Z'});
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM visit_stamp_card_accounts WHERE card_id NOT IN (SELECT id FROM visit_stamp_cards)').get()).toEqual({n:0});
 });
 it('次の種類が元カードへ戻る鎖（循環）は、何も書かずに断る',async()=>{
  const parent=await parentCard(['shop']);const before={n:count(),parent:row(parent.id)};
  const body=nextTierBody(['shop'],parent.version);
  const res=await call(`/api/visit-stamps/cards/${parent.id}/next-tier`,'POST',{...body,next:{...body.next,settings:{...nextSettings,completion:'next_card',nextCardId:parent.id}}});
  expect(res.status).toBe(400);expect(count()).toBe(before.n);expect(row(parent.id)).toEqual(before.parent);
 });
 it('共通カード（2つの店）を A と B から同じ版で送っても、次の種類は1枚だけ',async()=>{
  const parent=await parentCard(['shop','other']);const before=count();
  const [a,b]=await Promise.all([call(`/api/visit-stamps/cards/${parent.id}/next-tier`,'POST',nextTierBody(['shop','other'],parent.version)),call(`/api/visit-stamps/cards/${parent.id}/next-tier`,'POST',nextTierBody(['shop','other'],parent.version))]);
  expect([a.status,b.status].sort()).toEqual([201,409]);expect(count()).toBe(before+1);
 });
 it('元カードの店を今の人が見られない時は、何も書かずに断る',async()=>{
  const parent=await parentCard(['shop','other']);scopeToShop();const before={n:count(),parent:row(parent.id)};
  const res=await call(`/api/visit-stamps/cards/${parent.id}/next-tier`,'POST',nextTierBody(['shop'],parent.version));
  expect(res.status).toBe(403);expect(count()).toBe(before.n);expect(row(parent.id)).toEqual(before.parent);
 });
 it('次の種類の入力が誤っていれば、元カードも書かない',async()=>{
  const parent=await parentCard(['shop']);const before={n:count(),parent:row(parent.id)};
  const body=nextTierBody(['shop'],parent.version);
  const res=await call(`/api/visit-stamps/cards/${parent.id}/next-tier`,'POST',{...body,next:{...body.next,name:''}});
  expect(res.status).toBe(400);expect(count()).toBe(before.n);expect(row(parent.id)).toEqual(before.parent);
 });
 it('先頭の UPDATE が当たった後に後ろの INSERT が失敗すると、batch 全体が戻る（元カードの版も内容も元のまま）',async()=>{
  const parent=await parentCard(['shop']);const before={n:count(),parent:row(parent.id),accounts:accountsOf(parent.id)};
  f.raw.exec(`CREATE TRIGGER fail_next_accounts BEFORE INSERT ON visit_stamp_card_accounts WHEN NEW.card_id<>'${parent.id}' BEGIN SELECT RAISE(ABORT,'test failure'); END`);
  const res=await call(`/api/visit-stamps/cards/${parent.id}/next-tier`,'POST',nextTierBody(['shop'],parent.version));
  expect(res.status).toBeGreaterThanOrEqual(500);
  expect(count()).toBe(before.n);expect(row(parent.id)).toEqual(before.parent);expect(accountsOf(parent.id)).toEqual(before.accounts);
  f.raw.exec('DROP TRIGGER fail_next_accounts');
  expect((await call(`/api/visit-stamps/cards/${parent.id}/next-tier`,'POST',nextTierBody(['shop'],parent.version))).status).toBe(201);
 });
 it('店が100の共通カードでも、1文の bind は100を超えない（試験の D1 は100を超えると落ちる）',async()=>{
  const ids=shops(100);addShops(ids);const parent=await parentCard(ids);
  const res=await call(`/api/visit-stamps/cards/${parent.id}/next-tier`,'POST',nextTierBody(ids,parent.version));
  expect(res.status).toBe(201);const data=(await res.json() as any).data;expect(accountsOf(data.nextCard.id)).toHaveLength(100);expect(accountsOf(parent.id)).toHaveLength(100);
 });
});

describe('新しいカードの送信の鍵',()=>{
 it('同じ鍵・同じ内容の再送は作らずに今の内容を返す',async()=>{
  const first=await call('/api/visit-stamps/cards','POST',createBody());expect(first.status).toBe(201);
  const id=(await first.json() as any).data.id;expect(id).toBe(KEY);const n=count();
  const again=await call('/api/visit-stamps/cards','POST',createBody());expect(again.status).toBe(200);
  expect(await again.json()).toMatchObject({success:true,data:{id:KEY},alreadyCreated:true,sameInput:true});expect(count()).toBe(n);
 });
 it('同じ鍵で中身が違う再送は、作らず・書き換えず、今の内容と「すでに作られている」印を返す',async()=>{
  expect((await call('/api/visit-stamps/cards','POST',createBody())).status).toBe(201);const n=count();
  const again=await call('/api/visit-stamps/cards','POST',createBody({name:'変えた名前'}));
  expect(await again.json()).toMatchObject({data:{id:KEY,name:'新しいカード'},alreadyCreated:true,sameInput:false});
  expect(count()).toBe(n);expect(row(KEY).name).toBe('新しいカード');
 });
 it('鍵が UUID の形でなければ（null・空も）400 で作らない',async()=>{
  const n=count();for(const requestId of ['abc','5f2b8c1e3d4a4b6c9e8f0a1b2c3d4e5f',42,null,'']){
   expect((await call('/api/visit-stamps/cards','POST',createBody({requestId}))).status).toBe(400);}
  expect(count()).toBe(n);
 });
 it('鍵の無い前の版の呼び方でも、変わらず作れる',async()=>{
  const {requestId:_omit,...old}=createBody();const res=await call('/api/visit-stamps/cards','POST',old);
  expect(res.status).toBe(201);expect((await res.json() as any).data.id).not.toBe(KEY);
 });
 it('別のテナントの同じ id と、見られない店のカードの同じ id は、どちらも同じ 409 で中身も有無も言わない',async()=>{
  f.raw.exec('PRAGMA foreign_keys=OFF');
  f.raw.prepare("INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json) VALUES(?,'other-tenant','よそのカード','{}')").run(KEY);
  f.raw.exec('PRAGMA foreign_keys=ON');
  const foreign=await call('/api/visit-stamps/cards','POST',createBody());const foreignBody=await foreign.json();
  f.raw.prepare('DELETE FROM visit_stamp_cards WHERE id=?').run(KEY);
  await saveStampCard(f.db,tenant,{name:'見えない店のカード',accountIds:['other'],active:true,expectedVersion:0,settings:base},undefined,KEY);
  scopeToShop();const n=count();
  const hidden=await call('/api/visit-stamps/cards','POST',createBody());const hiddenBody=await hidden.json();
  expect(foreign.status).toBe(409);expect(hidden.status).toBe(409);expect(hiddenBody).toEqual(foreignBody);
  expect(JSON.stringify(hiddenBody)).not.toContain('見えない店のカード');expect(count()).toBe(n);
 });
 it('同じ id のカードは、今の人が見られる店に付いていなければ、送った店に付いていても 409（見られる範囲は一覧と同じ判定）',async()=>{
  await saveStampCard(f.db,tenant,{name:'見えない店のカード',accountIds:['other'],active:true,expectedVersion:0,settings:base},undefined,KEY);
  const input={name:'見えない店のカード',accountIds:['other'],active:true,expectedVersion:0,settings:base};
  await expect(findCreatedStampCard(f.db,tenant,KEY,input,['shop'])).rejects.toMatchObject({status:409,message:'ほかで変わりました。画面を読み直してください'});
  await expect(findCreatedStampCard(f.db,tenant,KEY,input,['shop','other'])).resolves.toMatchObject({sameInput:true,card:{id:KEY}});
 });
 it('見られる店でも、送った店に付いていないカードの同じ id は 409',async()=>{
  await saveStampCard(f.db,tenant,{name:'別の店のカード',accountIds:['other'],active:true,expectedVersion:0,settings:base},undefined,KEY);
  const res=await call('/api/visit-stamps/cards','POST',createBody());expect(res.status).toBe(409);
 });
 it('次の種類と一緒に作る時も、同じ鍵の再送で増えない（2枚作った後は 0 枚）',async()=>{
  const body=createBody({settings:parentSettings,next:{name:'新しいカード（シルバー）',accountIds:['shop'],active:true,expectedVersion:0,settings:nextSettings}});
  const n=count();const first=await call('/api/visit-stamps/cards','POST',body);expect(first.status).toBe(201);
  const created=await first.json() as any;expect(created.data.id).toBe(KEY);expect(created.data.settings.nextCardId).toBe(created.nextCard.id);expect(count()).toBe(n+2);
  const again=await call('/api/visit-stamps/cards','POST',body);
  expect(await again.json()).toMatchObject({alreadyCreated:true,sameInput:true,data:{id:KEY}});expect(count()).toBe(n+2);
 });
});

/** 検査の後・batch の前に、別のカードを書き換える（割り込み）。 */
function interrupting(before:()=>Promise<unknown>):D1Database{
 let done=false;
 return new Proxy(f.db,{get(target,key){
  if(key==='batch')return async(statements:D1PreparedStatement[])=>{if(!done){done=true;await before();}return target.batch(statements);};
  const value=(target as unknown as Record<PropertyKey,unknown>)[key];return typeof value==='function'?(value as (...x:unknown[])=>unknown).bind(target):value;
 }});
}
const linkTo=(next:string):VisitStampSettings=>({...base,completion:'next_card',nextCardId:next});

describe('次のカードの鎖（検査の後に別のカードが変わっても循環させない）',()=>{
 it('次の種類の口：検査の後に C を「次は A」に変えると、A→新しい B→C→A になるので何も書かずに 409',async()=>{
  const a=await parentCard(['shop']);const c=await parentCard(['shop']);
  const db=interrupting(()=>saveStampCard(f.db,tenant,{name:'C',accountIds:['shop'],active:true,expectedVersion:c.version,settings:linkTo(a.id)},c.id));
  const before={n:count(),a:row(a.id)};
  await expect(saveStampCardWithNextTier(db,tenant,{id:a.id},{name:'A',accountIds:['shop'],active:true,expectedVersion:a.version,settings:parentSettings},
   {name:'B',accountIds:['shop'],active:true,expectedVersion:0,settings:{...nextSettings,completion:'next_card',nextCardId:c.id}})).rejects.toMatchObject({status:409});
  expect(count()).toBe(before.n);expect(row(a.id)).toEqual(before.a);
 });
 it('次の種類と一緒に作る新しいカード：鎖の先が割り込みで自分へ戻ることは無いので、作れる（条件が新しいカードを止めすぎない）',async()=>{
  const c=await parentCard(['shop']);const n=count();
  const saved=await saveStampCardWithNextTier(f.db,tenant,{newId:KEY},{name:'A',accountIds:['shop'],active:true,expectedVersion:0,settings:parentSettings},
   {name:'B',accountIds:['shop'],active:true,expectedVersion:0,settings:{...nextSettings,completion:'next_card',nextCardId:c.id}});
  expect(saved.card.id).toBe(KEY);expect(count()).toBe(n+2);
 });
 it('ふだんの保存（PUT）：A を「次は C」にする検査の後に C を「次は A」に変えると、何も書かずに 409',async()=>{
  const a=await parentCard(['shop']);const c=await parentCard(['shop']);
  const db=interrupting(()=>saveStampCard(f.db,tenant,{name:'C',accountIds:['shop'],active:true,expectedVersion:c.version,settings:linkTo(a.id)},c.id));
  const before=row(a.id);
  await expect(saveStampCard(db,tenant,{name:'A',accountIds:['shop'],active:true,expectedVersion:a.version,settings:linkTo(c.id)},a.id)).rejects.toMatchObject({status:409});
  expect(row(a.id)).toEqual(before);
 });
 it('紙のカードの決まりの保存も：検査の後に C を「次は A」に変えると、何も書かずに 409',async()=>{
  const ms:VisitStampSettings={...base,slotCount:10};
  const save=(name:string,settings:VisitStampSettings,expectedVersion=0,id?:string)=>saveStampCard(f.db,tenant,{rewardRule:'milestone',name,accountIds:['shop'],active:true,expectedVersion,settings},id);
  const a=await save('A',ms);const c=await save('C',ms);
  const db=interrupting(()=>save('C',{...ms,completion:'next_card',nextCardId:a.id},c.version,c.id));
  const before=count();
  await expect(saveStampCard(db,tenant,{rewardRule:'milestone',name:'A',accountIds:['shop'],active:true,expectedVersion:a.version,settings:{...ms,completion:'next_card',nextCardId:c.id}},a.id)).rejects.toMatchObject({status:409});
  // C の新しい版（割り込み）だけが増え、A は今の版のまま。
  expect(count()).toBe(before+1);
  expect(f.raw.prepare("SELECT COUNT(*) AS n FROM visit_stamp_cards WHERE COALESCE(series_id,id)=? AND is_current=1 AND json_extract(settings_json,'$.completion')='next_card'").get(a.id)).toEqual({n:0});
 });
 it('割り込みが無ければ、同じ保存は通る（対照）',async()=>{
  const a=await parentCard(['shop']);const c=await parentCard(['shop']);
  await expect(saveStampCard(f.db,tenant,{name:'A',accountIds:['shop'],active:true,expectedVersion:a.version,settings:linkTo(c.id)},a.id)).resolves.toMatchObject({id:a.id});
 });
});

describe('同じ鍵の中身の比較（元カードと次のカードを同じ関数で）',()=>{
 const withNext=(over:Record<string,unknown>={},next:Record<string,unknown>={})=>createBody({settings:parentSettings,next:{name:'新しいカード（シルバー）',accountIds:['shop'],active:true,expectedVersion:0,settings:nextSettings,...next},...over});
 it('次のカードの名前だけ違う再送は sameInput:false',async()=>{
  expect((await call('/api/visit-stamps/cards','POST',withNext())).status).toBe(201);
  expect(await (await call('/api/visit-stamps/cards','POST',withNext({},{name:'変えた次のカード'}))).json()).toMatchObject({alreadyCreated:true,sameInput:false});
 });
 it('作った後に次のカードが変わってから元の組を再送しても sameInput:false',async()=>{
  const created=await (await call('/api/visit-stamps/cards','POST',withNext())).json() as any;
  const next=row(created.nextCard.id);
  await saveStampCard(f.db,tenant,{name:'ほかで変えた次のカード',accountIds:['shop'],active:true,expectedVersion:next.version,settings:nextSettings},created.nextCard.id);
  expect(await (await call('/api/visit-stamps/cards','POST',withNext())).json()).toMatchObject({alreadyCreated:true,sameInput:false});
 });
 it('決まり（rewardRule）が違う再送は sameInput:false',async()=>{
  expect((await call('/api/visit-stamps/cards','POST',createBody())).status).toBe(201);
  const {requestId:_key,...input}=createBody();
  await expect(findCreatedStampCard(f.db,tenant,KEY,{...input,rewardRule:'milestone'},['shop'])).resolves.toMatchObject({sameInput:false});
  await expect(findCreatedStampCard(f.db,tenant,KEY,input,['shop'])).resolves.toMatchObject({sameInput:true});
 });
});
