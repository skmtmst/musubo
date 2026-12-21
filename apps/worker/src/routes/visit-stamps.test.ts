import {featureEnforcementMiddleware} from '../middleware/feature-enforcement.js';
import {Hono} from 'hono';import {describe,it,expect,beforeEach,afterEach,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';import {visitStamps} from './visit-stamps.js';import type { Env } from '../worker-env.js';import {saveStampCard,grantStamps,requestPaperStamps} from '../services/visit-stamps.js';
const tenant='00000000-0000-4000-8000-000000000001';let f:SqliteD1;let card:string;let app:Hono<Env>;let readonly=false;
beforeEach(async()=>{f=createTestD1();for(const a of ['shop','other'])f.raw.prepare('INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id,login_channel_id) VALUES(?,?,?,\'unused\',\'token\',?,?)').run(a,a,a,tenant,'login-'+a);
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-mine','shop'),('other-friend','U-other','other');");f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','unused',?)").run(tenant);
 card=(await saveStampCard(f.db,tenant,{name:'カード',accountIds:['shop'],active:true,expectedVersion:0,settings:{mode:'amount',amountUnit:1000,maxPerVisit:5,firstVisitBonus:0,expiryMonths:null,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'reward',name:'特典',stamps:1}]}})).id;
 readonly=false;app=new Hono<Env>();app.use('/api/visit-stamps/*',async(c,next)=>{c.set('staff',{id:'staff',name:'店員',role:'admin',readOnly:readonly,tenantId:tenant});await next();});app.use('/api/visit-stamps/*',featureEnforcementMiddleware);app.route('/',visitStamps);
 vi.stubGlobal('fetch',vi.fn(async(_url,init)=>{const p=new URLSearchParams(init.body);return p.get('id_token')==='valid'&&p.get('client_id')==='login-shop'?new Response(JSON.stringify({sub:'U-mine'}),{status:200}):new Response('{}',{status:401});}));
});afterEach(()=>{f.raw.close();vi.unstubAllGlobals();});
function call(path:string,method='GET',body?:unknown,token='valid'){return app.request(`https://localhost${path}`,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})},{DB:f.db} as Env['Bindings']);}
describe('スタンプAPIの本人・店舗・権限',()=>{
 it('LIFFは指定店舗のIDトークンでだけ本人のカードを読む',async()=>{
  expect((await call('/api/liff/visit-stamps/cards?accountId=shop')).status).toBe(200);
  expect((await call('/api/liff/visit-stamps/cards?accountId=shop','GET',undefined,'invalid')).status).toBe(401);
  expect((await call('/api/liff/visit-stamps/cards?accountId=other')).status).toBe(401);
 });
 it('カード一覧は別店舗のカードを含まず、URL指定で店舗の範囲を変えない',async()=>{
  const otherCard=await saveStampCard(f.db,tenant,{name:'別店舗のカード',accountIds:['other'],active:true,expectedVersion:0,settings:{mode:'visit',amountUnit:1000,maxPerVisit:1,firstVisitBonus:0,expiryMonths:null,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'other-reward',name:'別店舗の特典',stamps:1}]}});
  for(const wanted of [card,otherCard.id,'missing-card']){
   const res=await call(`/api/liff/visit-stamps/cards?accountId=shop&card=${wanted}`);
   expect(res.status).toBe(200);
   const body=await res.json() as {data:Array<{card:{id:string}}>};
   expect(body.data.map(x=>x.card.id)).toEqual([card]);
  }
 });
 it('LIFFの特典選択では使用済みにならず、PINなしの使用を拒否する',async()=>{
  await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:2,reason:'試験',actorId:'staff',requestId:'grant',kind:'manual'});
  const r=await call(`/api/liff/visit-stamps/cards/${card}/rewards?accountId=shop`,'POST',{rewardId:'reward',requestId:'request'});expect(r.status).toBe(201);
  const id=(await r.json() as any).data.id;
  expect((await call(`/api/liff/visit-stamps/redemptions/${id}/use?accountId=shop`,'POST',{staffId:'staff'})).status).toBe(400);
  expect(f.raw.prepare('SELECT status FROM visit_stamp_redemptions').get()).toEqual({status:'offered'});
 });
 it('会計を後から記録すると金額で押し、再送でも押印数を増やさない',async()=>{
  f.raw.exec("INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','試験');INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','店','STORE','shop');INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES('visit','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-mine')");
  const url='/api/visit-stamps/visits/restaurant/visit/checkout';expect((await call(url,'POST',{amount:3500})).status).toBe(200);expect((await call(url,'POST',{amount:3500})).status).toBe(200);
  expect(f.raw.prepare('SELECT balance FROM visit_stamp_wallets').get()).toEqual({balance:3});expect((await call(url,'POST',{amount:4500})).status).toBe(409);
 });
 it('閲覧のみは押印・設定を変更できず、別店舗の友だちも押せない',async()=>{
  const input={accountId:'shop',friendId:'other-friend',count:1,reason:'試験',requestId:'wrong'};
  expect((await call(`/api/visit-stamps/cards/${card}/grants`,'POST',input)).status).toBe(403);
  readonly=true;expect((await call(`/api/visit-stamps/cards/${card}/grants`,'POST',{...input,friendId:'friend'})).status).toBe(403);
 });
});

it('LIFFはスタッフIDを送らずPINだけで使用し、店員名を受け取る',async()=>{
 const {setStampPin}=await import('../services/visit-stamps.js');await setStampPin(f.db,'shop','staff','1234');
 await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:2,reason:'試験',actorId:'staff',requestId:'pin-grant',kind:'manual'});
 const offered=await call(`/api/liff/visit-stamps/cards/${card}/rewards?accountId=shop`,'POST',{rewardId:'reward',requestId:'pin-offer'});const id=(await offered.json() as any).data.id;
 const result=await call(`/api/liff/visit-stamps/redemptions/${id}/use?accountId=shop`,'POST',{pin:'1234'});expect(result.status).toBe(200);expect((await result.json() as any).data).toMatchObject({staffName:'店員',staffId:'staff'});
});
it('店全体の記録を期間・友だち・種類で絞ってページ送りし、他店を混ぜない',async()=>{
 for(let i=0;i<3;i++)await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:1,reason:'試験',actorId:'staff',requestId:'list-'+i,kind:'manual'});
 const first=await call('/api/visit-stamps/entries?accountId=shop&kind=manual&friendId=friend&page=1&pageSize=2');expect(first.status).toBe(200);const a=(await first.json() as any).data;expect(a.total).toBe(3);expect(a.items).toHaveLength(2);
 const b=(await (await call('/api/visit-stamps/entries?accountId=shop&kind=manual&page=2&pageSize=2')).json() as any).data;expect(b.items).toHaveLength(1);expect(a.items.map((r:any)=>r.id)).not.toContain(b.items[0].id);
 expect((await (await call('/api/visit-stamps/entries?accountId=shop&from=2099-01-01')).json() as any).data.items).toEqual([]);
 expect((await call('/api/visit-stamps/entries?accountId=shop&pageSize=201')).status).toBe(400);
 expect((await (await call('/api/visit-stamps/entries?accountId=other')).json() as any).data.items).toEqual([]);
});
 it('紙のカードは店で手入力だけ。お客さまの写真と申請は受け付けず、残っている申請は確かめられる',async()=>{
  const bucket={put:vi.fn(),get:vi.fn(async()=>null),delete:vi.fn()};
  const body=new FormData();body.append('file',new File([Uint8Array.from([137,80,78,71,13,10,26,10])],'paper.png',{type:'image/png'}));
  const photo=await app.request(`https://localhost/api/liff/visit-stamps/cards/${card}/paper-photos?accountId=shop`,{method:'POST',headers:{Authorization:'Bearer valid'},body},{DB:f.db,IMAGES:bucket} as unknown as Env['Bindings']);
  expect(photo.status).toBe(409);expect(bucket.put).not.toHaveBeenCalled();
  const submit=await call(`/api/liff/visit-stamps/cards/${card}/paper-requests?accountId=shop`,'POST',{photoUrl:'https://localhost/api/liff/visit-stamps/paper-photos/x',stamps:3});
  expect(submit.status).toBe(409);expect((await submit.json() as any).error).toContain('お店');
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM visit_stamp_paper_requests').get()).toEqual({n:0});
  // 切り替え前に届いていた申請は、店が承認・却下でき、本人も結果を見られる。
  const left=await requestPaperStamps(f.db,card,'friend','shop','https://photos.test/paper.png',3);
  const list=`/api/liff/visit-stamps/cards/${card}/paper-requests?accountId=shop`;expect((await (await call(list)).json() as any).data[0].status).toBe('pending');
  expect((await call(`/api/visit-stamps/paper-requests/${left.id}/review`,'POST',{action:'reject',reason:'写真が不鮮明です'})).status).toBe(200);
  expect((await (await call(list)).json() as any).data[0]).toMatchObject({status:'rejected',reason:'写真が不鮮明です'});
 });
it('専用キーを止めるとLIFFも手動押印も拒み、予約キー停止ではLIFFカードが読める',async()=>{
 f.raw.exec("INSERT INTO account_settings(line_account_id,key,value) VALUES('shop','feature.booking','false')");expect((await call('/api/liff/visit-stamps/cards?accountId=shop')).status).toBe(200);
 f.raw.exec("INSERT INTO account_settings(line_account_id,key,value) VALUES('shop','feature.visit_stamps','false')");expect((await call('/api/liff/visit-stamps/cards?accountId=shop')).status).toBe(403);
 expect((await call(`/api/visit-stamps/cards/${card}/grants`,'POST',{accountId:'shop',friendId:'friend',count:1,reason:'試験',requestId:'disabled'})).status).toBe(403);
});

it('背景は既存の画像置き場のJPG・PNGだけ保存し、3MB超・外部URL・閲覧のみを拒む',async()=>{
 const old=await (await call('/api/visit-stamps/cards')).json() as any;
 const original=old.data.find((x:any)=>x.id===card);
 const input={name:original.name,accountIds:original.accountIds,active:true,expectedVersion:original.version,settings:{...original.settings,backgroundImageUrl:'https://localhost/images/card.png'}};
 const head=vi.fn(async()=>({size:3*1024*1024,httpMetadata:{contentType:'image/png'}}));
 const update=()=>app.request(`https://localhost/api/visit-stamps/cards/${card}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)},{DB:f.db,IMAGES:{head}} as unknown as Env['Bindings']);
 head.mockResolvedValueOnce({size:3*1024*1024+1,httpMetadata:{contentType:'image/png'}});expect((await update()).status).toBe(400);
 input.settings.backgroundImageUrl='https://outside.test/images/card.png';expect((await update()).status).toBe(400);
 input.settings.backgroundImageUrl='https://localhost/images/card.png';head.mockResolvedValueOnce({size:20,httpMetadata:{contentType:'image/webp'}});expect((await update()).status).toBe(400);
 readonly=true;expect((await update()).status).toBe(403);readonly=false;
 const saved=await update();expect(saved.status).toBe(200);expect((await saved.json() as any).data.settings.backgroundImageUrl).toBe(input.settings.backgroundImageUrl);
});
it('LIFFはゴール特典の使用前には次のカードを受け取れず、使用後は次の財布を読める',async()=>{
 const {readStampCard,stampCard,setStampPin}=await import('../services/visit-stamps.js');
 const original=await readStampCard(f.db,await stampCard(f.db,card));
 const next=await saveStampCard(f.db,tenant,{name:'ゴールド',accountIds:['shop'],active:true,expectedVersion:0,settings:{...original.settings,receiptBonus:2}});
 await saveStampCard(f.db,tenant,{...original,expectedVersion:original.version,settings:{...original.settings,completion:'next_card',nextCardId:next.id}},card);
 const list=()=>call('/api/liff/visit-stamps/cards?accountId=shop');
 expect((await (await list()).json() as any).data.map((x:any)=>x.card.id)).toEqual([card]);
 expect((await call(`/api/liff/visit-stamps/cards/${next.id}?accountId=shop`)).status).toBe(409);
 await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:1,reason:'試験',actorId:'staff',requestId:'level-up',kind:'manual'});
 const offered=await call(`/api/liff/visit-stamps/cards/${card}/rewards?accountId=shop`,'POST',{rewardId:'reward',requestId:'level-offer'});const id=(await offered.json() as any).data.id;
 expect((await (await list()).json() as any).data).toHaveLength(1);
 await setStampPin(f.db,'shop','staff','1234');const used=await call(`/api/liff/visit-stamps/redemptions/${id}/use?accountId=shop`,'POST',{pin:'1234'});
 expect((await used.json() as any).data.nextCardId).toBe(next.id);
 for(let i=0;i<2;i++){const cards=(await (await list()).json() as any).data;expect(cards.find((x:any)=>x.card.id===next.id).wallet.balance).toBe(2);}
});
