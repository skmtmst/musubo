import {featureEnforcementMiddleware} from '../middleware/feature-enforcement.js';
import {Hono} from 'hono';import {describe,it,expect,beforeEach,afterEach,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';import {visitStamps} from './visit-stamps.js';import type { Env } from '../worker-env.js';import {saveStampCard,grantStamps,requestPaperStamps} from '../services/visit-stamps.js';
const tenant='00000000-0000-4000-8000-000000000001';let f:SqliteD1;let card:string;let app:Hono<Env>;let readonly=false;
beforeEach(async()=>{f=createTestD1({now:()=>new Date()});for(const a of ['shop','other'])f.raw.prepare('INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id,login_channel_id) VALUES(?,?,?,\'unused\',\'token\',?,?)').run(a,a,a,tenant,'login-'+a);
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
async function saveA(){const row=f.raw.prepare('SELECT settings_json,version FROM visit_stamp_cards WHERE id=?').get(card) as {settings_json:string;version:number};return saveStampCard(f.db,tenant,{name:'新カード',accountIds:['shop'],active:true,expectedVersion:row.version,settings:{...JSON.parse(row.settings_json),slotCount:20,receiptBonus:4},rewardRule:'milestone'},card);}
function contractCall(path:string,method='GET',body?:unknown,enabled?:string,contract='milestone-v1'){return app.request(`https://localhost${path}`,{method,headers:{Authorization:'Bearer valid','Content-Type':'application/json',...(contract?{'X-Visit-Stamp-Contract':contract}:{})},...(body?{body:JSON.stringify(body)}:{})},{DB:f.db,VISIT_STAMP_MILESTONE_ENABLED:enabled} as Env['Bindings']);}
it('案A保存は公開許可と新契約の両方が必要で、旧クライアントにカードを発行しない',async()=>{
 const b={name:'案A',accountIds:['shop'],active:true,expectedVersion:0,settings:{mode:'visit',amountUnit:1000,maxPerVisit:1,firstVisitBonus:0,expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'r',name:'特典',stamps:5}]},rewardRule:'milestone'};
 expect((await contractCall('/api/visit-stamps/cards','POST',b)).status).toBe(409);
 expect((await contractCall('/api/visit-stamps/cards','POST',b,'true','')).status).toBe(409);
 expect((await contractCall('/api/visit-stamps/cards','POST',b,'true')).status).toBe(201);
 await saveA();const n=f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_series_members').get();
 expect((await call(`/api/liff/visit-stamps/cards/${card}?accountId=shop`)).status).toBe(409);expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_series_members').get()).toEqual(n);
 const r=await contractCall(`/api/liff/visit-stamps/cards/${card}?accountId=shop`);expect(r.status).toBe(200);expect((await r.json() as any).data.wallet.progress).toBe(4);
});
it('旧カードの利用者は新契約の初回読取で残高を位置として引き継ぎ、旧契約の読取は再読込を求め、一覧で版を重複させない',async()=>{
 await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:2,reason:'旧',actorId:'staff',requestId:'old',kind:'manual'});await saveA();
 expect((await call(`/api/liff/visit-stamps/cards/${card}?accountId=shop`)).status).toBe(409);
 expect((await (await call('/api/liff/visit-stamps/cards?accountId=shop')).json() as any).data).toEqual([]);
 const r=await contractCall(`/api/liff/visit-stamps/cards/${card}?accountId=shop`);expect(r.status).toBe(200);
 const data=(await r.json() as any).data;expect(data.wallet.rewardRule).toBe('milestone');expect(data.wallet.progress).toBe(2);expect(data.wallet.balance).toBe(2);
 const list=(await (await contractCall('/api/liff/visit-stamps/cards?accountId=shop')).json() as any).data;expect(list).toHaveLength(1);expect(list[0].wallet.rewardRule).toBe('milestone');expect(list[0].wallet.progress).toBe(2);
});
it('案Aの発行IDを指定して特典を使い、更新済みのカードを返す。別人の履歴や操作は読めない',async()=>{
 const {setStampPin}=await import('../services/visit-stamps.js');await setStampPin(f.db,'shop','staff','1234');await saveA();
 const detail=(await (await contractCall(`/api/liff/visit-stamps/cards/${card}?accountId=shop`)).json() as any).data;
 const r=await contractCall(`/api/liff/visit-stamps/cards/${card}/rewards?accountId=shop`,'POST',{rewardId:'reward',requestId:'new-offer',issuedCardId:detail.wallet.issuedCardId});expect(r.status).toBe(201);
 const id=(await r.json() as any).data.id;const use=await contractCall(`/api/liff/visit-stamps/redemptions/${id}/use?accountId=shop`,'POST',{pin:'1234'});expect(use.status).toBe(200);expect((await use.json() as any).data.wallet.progress).toBe(4);
 expect((await contractCall(`/api/liff/visit-stamps/cards/${card}/issues?accountId=shop`)).status).toBe(200);
 expect((await contractCall(`/api/visit-stamps/cards/${card}/issues?accountId=other&friendId=other-friend`)).status).toBe(403);
 const operation=f.raw.prepare('SELECT id FROM visit_stamp_award_operations LIMIT 1').get() as {id:string};
 expect((await contractCall(`/api/liff/visit-stamps/cards/${card}/operations/${operation.id}?accountId=shop`)).status).toBe(200);
});

it('旧訂正分の期限切れは、店へ日本語と機械判定できる分類を返す',async()=>{
 const {setStampPin,offerStampReward,useStampReward,reverseStampEntry}=await import('../services/visit-stamps.js');await setStampPin(f.db,'shop','staff','1234');await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:2,reason:'旧来店',actorId:'staff',requestId:'old',kind:'manual'});
 const offered=await offerStampReward(f.db,card,'friend','shop','reward','old-use');await useStampReward(f.db,offered.id,'friend','shop','staff','1234');await saveA();
 await import('../services/visit-stamps.js').then(x=>x.stampWallet(f.db,card,'friend','shop'));
 const used=f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE idempotency_key=?').get('redeem:'+offered.id) as {id:string};await reverseStampEntry(f.db,used.id,tenant,'staff','旧特典の取消');const refundEntryId=(f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(used.id) as {id:string}).id;
 f.raw.prepare("UPDATE visit_stamp_wallets SET expires_at='2000-01-01T00:00:00Z' WHERE card_id=?").run(card);
 const response=await contractCall(`/api/visit-stamps/cards/${card}/legacy-corrections`,'POST',{accountId:'shop',friendId:'friend',refundEntryId,count:1,reason:'返却分を移行'});expect(response.status).toBe(409);expect(await response.json()).toMatchObject({success:false,code:'legacy_correction_expired',error:'期限が切れているため移せません'});
});

it('店の操作応答は、期限切れで使えない復元余りの理由と量を分類して返す',async()=>{
 vi.useFakeTimers({toFake:['Date']});try{
 vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
 const {stampWallet,reverseStampEntry}=await import('../services/visit-stamps.js');const {restoreMilestoneEntry}=await import('../services/visit-stamp-corrections.js');
 const a=await saveStampCard(f.db,tenant,{name:'新カード',active:true,accountIds:['shop'],expectedVersion:1,rewardRule:'milestone',settings:{mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,expiryBasis:'first_visit',expiryMonths:1,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'goal',name:'20個',stamps:20}]}},card);
 const grant=(key:string,count:number)=>grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count,reason:'来店',kind:'manual',actorId:'staff',requestId:key});
 await grant('old15',15);const original=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='old15'").get() as {id:string};await reverseStampEntry(f.db,original.id,tenant,'staff','取消');
 vi.setSystemTime(new Date('2027-01-15T00:00:00Z'));await grant('fill20',20);vi.setSystemTime(new Date('2027-01-16T00:00:00Z'));await grant('current',1);vi.setSystemTime(new Date('2027-02-10T00:00:00Z'));
 const inverse=f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(original.id) as {id:string};const restored=await restoreMilestoneEntry(f.db,inverse.id);
 const response=await call(`/api/visit-stamps/cards/${card}/operations/${restored!.id}?accountId=shop&friendId=friend`);expect(response.status).toBe(200);expect(await response.json()).toMatchObject({success:true,data:{status:'completed',unavailable:[{code:'source_card_expired',quantity:15}]}});
 expect((await stampWallet(f.db,card,'friend','shop')).balance).toBe(1);
 }finally{vi.useRealTimers();}
});

it('保留中の操作や来店取消の反映待ちがあっても読む口は成功し、書く口は本人の操作IDだけを添えて止める',async()=>{
 const otherCard=await saveStampCard(f.db,tenant,{name:'別店新カード',active:true,accountIds:['other'],expectedVersion:0,rewardRule:'milestone',settings:{mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:1,multipliers:[],rankMultipliers:[],rewards:[{id:'one',name:'1個',stamps:1}]}});
 await expect(grantStamps(f.db,{cardId:otherCard.id,friendId:'other-friend',accountId:'other',count:100,reason:'別店大量',kind:'manual',actorId:'staff',requestId:'other-many'})).rejects.toMatchObject({status:409});
 const otherOp=(f.raw.prepare("SELECT id FROM visit_stamp_award_operations WHERE operation_key='other-many'").get() as {id:string}).id;

 const row=f.raw.prepare('SELECT version FROM visit_stamp_cards WHERE id=?').get(card) as {version:number};
 await saveStampCard(f.db,tenant,{name:'1マス新カード',active:true,accountIds:['shop'],expectedVersion:row.version,rewardRule:'milestone',settings:{mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:1,multipliers:[],rankMultipliers:[],rewards:[{id:'one',name:'1個',stamps:1}]}},card);
 const firstGrant=await contractCall(`/api/visit-stamps/cards/${card}/grants`,'POST',{accountId:'shop',friendId:'friend',count:100,reason:'大量押印',requestId:'many-100'});
 expect(firstGrant.status).toBe(409);
 const firstBody=await firstGrant.json() as {code?:string;operationId?:string;error?:string};
 const myOp=(f.raw.prepare("SELECT id FROM visit_stamp_award_operations WHERE operation_key='many-100'").get() as {id:string}).id;
 expect(firstBody).toMatchObject({code:'operation_pending',operationId:myOp});
 expect(JSON.stringify(firstBody)).not.toContain(otherOp);
 expect(JSON.stringify(firstBody)).not.toContain('other-friend');

 for(const readRes of [
  await contractCall(`/api/visit-stamps/cards/${card}/wallet?accountId=shop&friendId=friend`),
  await contractCall(`/api/visit-stamps/cards/${card}/current?accountId=shop&friendId=friend`),
  await contractCall(`/api/visit-stamps/cards/${card}/issues?accountId=shop&friendId=friend`),
  await contractCall('/api/liff/visit-stamps/cards?accountId=shop'),
  await contractCall(`/api/liff/visit-stamps/cards/${card}?accountId=shop`),
  await contractCall(`/api/liff/visit-stamps/cards/${card}/issues?accountId=shop`),
  await contractCall(`/api/liff/visit-stamps/cards/${card}/paper-requests?accountId=shop`),
 ])expect(readRes.status).toBe(200);
 const reading=(await (await contractCall(`/api/liff/visit-stamps/cards/${card}?accountId=shop`)).json() as any).data.wallet;
 expect(reading.rewardGroups?.[0].status).toBe('unreached');

 const partialIssue=(f.raw.prepare('SELECT id FROM visit_stamp_issued_cards WHERE progress=1 LIMIT 1').get() as {id:string}).id;
 const sourceEntry=(f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='many-100'").get() as {id:string}).id;
 for(const writeRes of [
  await contractCall(`/api/visit-stamps/cards/${card}/grants`,'POST',{accountId:'shop',friendId:'friend',count:1,reason:'別押印',requestId:'another-grant'}),
  await contractCall(`/api/liff/visit-stamps/cards/${card}/rewards?accountId=shop`,'POST',{rewardId:'one',requestId:'blocked-offer',issuedCardId:partialIssue}),
  await contractCall(`/api/visit-stamps/cards/${card}/wallets/friend/revoke`,'POST',{accountId:'shop',requestId:'blocked-revoke',issuedCardId:partialIssue}),
  await contractCall(`/api/visit-stamps/entries/${sourceEntry}/reverse`,'POST',{reason:'途中取消'}),
 ]){
  expect(writeRes.status).toBe(409);
  const body=await writeRes.json() as {code?:string;operationId?:string};
  expect(body).toMatchObject({code:'operation_pending',operationId:myOp});
  expect(JSON.stringify(body)).not.toContain(otherOp);
 }

 for(let i=0;i<10;i++){
  const resumed=await contractCall(`/api/visit-stamps/cards/${card}/operations/${myOp}/resume`,'POST',{accountId:'shop',friendId:'friend'});
  expect(resumed.status).toBe(200);
  if(((await resumed.json()) as any).data.status==='completed')break;
 }
 const settled=(await (await contractCall(`/api/liff/visit-stamps/cards/${card}?accountId=shop`)).json() as any).data.wallet;
 expect(settled.ordinal).toBe(100);expect(settled.rewardGroups?.[0].status).toBe('available');

 f.raw.exec("INSERT INTO rt_organizations(id,account_id,name) VALUES('org-c','shop','試験');INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store-c','org-c','店','STOREC','shop');INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES('visit-c','store-c','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-mine')");
 const {reconcileStampVisit}=await import('../services/visit-stamps.js');await reconcileStampVisit(f.db,'restaurant','visit-c');
 f.raw.exec("UPDATE rt_reservations SET status='confirmed' WHERE id='visit-c'");
 expect((await contractCall(`/api/visit-stamps/cards/${card}/wallet?accountId=shop&friendId=friend`)).status).toBe(200);
 expect((await contractCall(`/api/liff/visit-stamps/cards/${card}?accountId=shop`)).status).toBe(200);
 expect((await contractCall(`/api/visit-stamps/cards/${card}/issues?accountId=shop&friendId=friend`)).status).toBe(200);
 expect((await contractCall(`/api/liff/visit-stamps/cards/${card}/rewards?accountId=shop`,'POST',{rewardId:'one',requestId:'cancel-gap',issuedCardId:settled.issuedCardId})).status).toBe(409);
});

it('旧契約の一覧では案Aだけを飛ばし、旧カードを表示する',async()=>{
 const legacy=await saveStampCard(f.db,tenant,{name:'旧カード',accountIds:['shop'],active:true,expectedVersion:0,settings:{mode:'visit',amountUnit:1000,maxPerVisit:1,firstVisitBonus:0,expiryMonths:null,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'r',name:'特典',stamps:1}]}});
 await saveA();
 const result=await call('/api/liff/visit-stamps/cards?accountId=shop');
 expect(result.status).toBe(200);
 expect((await result.json() as any).data.map((x:any)=>x.card.id)).toEqual([legacy.id]);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_series_members').get()).toEqual({n:0});
});

it('切替前後の押印と使用履歴を本人の詳細・管理財布で読める',async()=>{
 const {setStampPin,offerStampReward,useStampReward,stampWallet}=await import('../services/visit-stamps.js');
 await setStampPin(f.db,'shop','staff','1234');
 const grant=(requestId:string,reason:string)=>grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:2,reason,actorId:'staff',requestId,kind:'manual'});
 await grant('old-history','旧押印');
 const offer=await offerStampReward(f.db,card,'friend','shop','reward','old-reward');
 await useStampReward(f.db,offer.id,'friend','shop','staff','1234');
 await saveA();
 const wallet=await stampWallet(f.db,card,'friend','shop');await grant('new-history','新押印');
 const selected=await offerStampReward(f.db,card,'friend','shop','reward','new-reward',wallet.issuedCardId);
 await useStampReward(f.db,selected.id,'friend','shop','staff','1234');
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('another-friend','U-another','shop')");
 await grantStamps(f.db,{cardId:card,friendId:'another-friend',accountId:'shop',count:1,reason:'別の人の押印',actorId:'staff',requestId:'another-history',kind:'manual'});
 for(const path of [`/api/liff/visit-stamps/cards/${card}?accountId=shop`,`/api/visit-stamps/cards/${card}/wallet?accountId=shop&friendId=friend`]){
  const response=await contractCall(path);expect(response.status).toBe(200);
  const entries=(await response.json() as any).data.entries;
  expect(entries.map((e:any)=>e.reason)).toEqual(expect.arrayContaining(['旧押印','新押印']));
  expect(entries.some((e:any)=>e.kind==='redeem'&&e.delta===0)).toBe(true);
  expect(entries.map((e:any)=>e.reason)).not.toContain('別の人の押印');
 }
});

describe('LIFFの種類の公開中ルール（latestRule）',()=>{
 const baseSettings={mode:'visit' as const,amountUnit:1000,maxPerVisit:5,firstVisitBonus:0,expiryMonths:null,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'reward',name:'特典',stamps:1}]};
 it('発行済みの版を保持中に新しい版が公開されても、見た目は最新、特典とマス数は発行時の版のまま返し、旧残高の人も初回読取で移す',async()=>{
  const row0=f.raw.prepare('SELECT settings_json,version FROM visit_stamp_cards WHERE id=?').get(card) as {settings_json:string;version:number};
  const v1=await saveStampCard(f.db,tenant,{name:'初版のカード名',accountIds:['shop'],active:true,expectedVersion:row0.version,rewardRule:'milestone',settings:{...JSON.parse(row0.settings_json),slotCount:5,rewards:[{id:'reward',name:'特典',stamps:5}]}},card);
  await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:2,reason:'初版来店',actorId:'staff',requestId:'v1-hold',kind:'manual'});
  await saveStampCard(f.db,tenant,{name:'新版のカード名',accountIds:['shop'],active:true,expectedVersion:v1.version,rewardRule:'milestone',settings:{...JSON.parse(row0.settings_json),slotCount:20,receiptBonus:4,instructions:'新版の案内文',rewards:[{id:'secret-reward',name:'新版の特典名',stamps:10}]}},card);

  const contractDetailRes=await contractCall(`/api/liff/visit-stamps/cards/${card}?accountId=shop`);
  expect(contractDetailRes.status).toBe(200);
  const detailText=await contractDetailRes.text(),detail=JSON.parse(detailText).data;
  expect(Object.keys(detail).sort()).toEqual(['card','entries','latestRule','wallet']);
  expect(detail.wallet.rewardRule).toBe('milestone');expect(detail.wallet.progress).toBe(2);expect(detail.card.rewardRule).toBe('milestone');expect(detail.latestRule).toBe('milestone');
  expect(detail.card.name).toBe('新版のカード名');expect(detail.card.settings.instructions).toBe('新版の案内文');expect(detail.card.settings.slotCount).toBe(5);
  expect(detailText).not.toMatch(/secret-reward|新版の特典名|receiptBonus/);

  const listRes=await contractCall('/api/liff/visit-stamps/cards?accountId=shop');expect(listRes.status).toBe(200);
  const listText=await listRes.text(),list=JSON.parse(listText).data;
  expect(list).toHaveLength(1);expect(Object.keys(list[0]).sort()).toEqual(['card','latestRule','wallet']);
  expect(list[0].wallet.rewardRule).toBe('milestone');expect(list[0].latestRule).toBe('milestone');
  expect(list[0].card.name).toBe('新版のカード名');expect(list[0].card.settings.instructions).toBe('新版の案内文');expect(list[0].card.settings.slotCount).toBe(5);
  expect(listText).not.toMatch(/secret-reward|新版の特典名|receiptBonus/);
 });

 it('旧カードで今も旧ならbalance、案Aのカードならmilestoneを返す',async()=>{
  await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:1,reason:'旧',actorId:'staff',requestId:'still-old',kind:'manual'});
  const oldList=(await (await contractCall('/api/liff/visit-stamps/cards?accountId=shop')).json() as any).data;
  const oldDetail=(await (await contractCall(`/api/liff/visit-stamps/cards/${card}?accountId=shop`)).json() as any).data;
  expect(oldList[0].latestRule).toBe('balance');expect(oldDetail.latestRule).toBe('balance');

  const milestone=await saveStampCard(f.db,tenant,{name:'最初から案A',accountIds:['shop'],active:true,expectedVersion:0,rewardRule:'milestone',settings:{...baseSettings,slotCount:10,rewards:[{id:'m5',name:'5個',stamps:5}]}});
  const mList=(await (await contractCall('/api/liff/visit-stamps/cards?accountId=shop')).json() as any).data;
  const mDetail=(await (await contractCall(`/api/liff/visit-stamps/cards/${milestone.id}?accountId=shop`)).json() as any).data;
  expect(mList.find((x:any)=>x.card.id===milestone.id)?.latestRule).toBe('milestone');
  expect(mDetail.wallet.rewardRule).toBe('milestone');expect(mDetail.latestRule).toBe('milestone');
 });

 it('種類の上がり先だけが案Aのとき、今の旧種類にはbalanceを返し、上位の旧財布所持後に上位だけ案Aになればmilestoneを返す',async()=>{
  const {setStampPin}=await import('../services/visit-stamps.js');await setStampPin(f.db,'shop','staff','1234');
  const silver=await saveStampCard(f.db,tenant,{name:'シルバー',accountIds:['shop'],active:true,expectedVersion:0,rewardRule:'milestone',settings:{...baseSettings,tier:'silver',slotCount:20,rewards:[{id:'silver-secret',name:'上位だけの特典',stamps:10}]}});
  const normalRow=f.raw.prepare('SELECT version FROM visit_stamp_cards WHERE id=?').get(card) as {version:number};
  await saveStampCard(f.db,tenant,{name:'ノーマル',accountIds:['shop'],active:true,expectedVersion:normalRow.version,settings:{...baseSettings,tier:'normal',completion:'next_card',nextCardId:silver.id}},card);
  await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:1,reason:'来店',actorId:'staff',requestId:'normal-1',kind:'manual'});

  const listText=await (await contractCall('/api/liff/visit-stamps/cards?accountId=shop')).text();
  const detailText=await (await contractCall(`/api/liff/visit-stamps/cards/${card}?accountId=shop`)).text();
  expect(JSON.parse(listText).data[0]).toMatchObject({card:{id:card},wallet:{rewardRule:'balance'},latestRule:'balance'});
  expect(JSON.parse(detailText).data).toMatchObject({card:{id:card},wallet:{rewardRule:'balance'},latestRule:'balance'});
  expect(listText+detailText).not.toMatch(/silver-secret|上位だけの特典/);

  const gold=await saveStampCard(f.db,tenant,{name:'ゴールド',accountIds:['shop'],active:true,expectedVersion:0,settings:{...baseSettings,tier:'gold'}});
  const bronze=await saveStampCard(f.db,tenant,{name:'ブロンズ',accountIds:['shop'],active:true,expectedVersion:0,settings:{...baseSettings,tier:'normal',completion:'next_card',nextCardId:gold.id}});
  await grantStamps(f.db,{cardId:bronze.id,friendId:'friend',accountId:'shop',count:1,reason:'昇格前',actorId:'staff',requestId:'b1',kind:'manual'});
  const offered=(await (await call(`/api/liff/visit-stamps/cards/${bronze.id}/rewards?accountId=shop`,'POST',{rewardId:'reward',requestId:'b-offer'})).json() as any).data.id;
  await call(`/api/liff/visit-stamps/redemptions/${offered}/use?accountId=shop`,'POST',{pin:'1234'});
  await grantStamps(f.db,{cardId:gold.id,friendId:'friend',accountId:'shop',count:1,reason:'上位旧押印',actorId:'staff',requestId:'g1',kind:'manual'});
  await saveStampCard(f.db,tenant,{name:'新ゴールド',accountIds:['shop'],active:true,expectedVersion:gold.version,rewardRule:'milestone',settings:{...baseSettings,tier:'gold',slotCount:20}},gold.id);
  const upgraded=(await (await contractCall(`/api/liff/visit-stamps/cards/${bronze.id}?accountId=shop`)).json() as any).data;
  expect(upgraded.card.id).toBe(gold.id);expect(upgraded.wallet.rewardRule).toBe('milestone');expect(upgraded.wallet.progress).toBe(1);expect(upgraded.latestRule).toBe('milestone');
 });

 it('契約の印が無い呼び出しは、今が旧でも案Aでも返事の形にlatestRuleを足さない',async()=>{
  await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:2,reason:'旧',actorId:'staff',requestId:'no-header',kind:'manual'});
  for(const res of [await call('/api/liff/visit-stamps/cards?accountId=shop'),await contractCall('/api/liff/visit-stamps/cards?accountId=shop','GET',undefined,undefined,'')]){
   const text=await res.text(),parsed=JSON.parse(text);
   expect(text).not.toContain('latestRule');
   expect(Object.keys(parsed.data[0]).sort()).toEqual(['card','wallet']);
  }
  for(const res of [await call(`/api/liff/visit-stamps/cards/${card}?accountId=shop`),await contractCall(`/api/liff/visit-stamps/cards/${card}?accountId=shop`,'GET',undefined,undefined,'')]){
   const text=await res.text(),parsed=JSON.parse(text);
   expect(text).not.toContain('latestRule');
   expect(Object.keys(parsed.data).sort()).toEqual(['card','entries','wallet']);
  }
  await saveA();
  for(const res of [await call('/api/liff/visit-stamps/cards?accountId=shop'),await contractCall('/api/liff/visit-stamps/cards?accountId=shop','GET',undefined,undefined,'')]){
   const text=await res.text(),parsed=JSON.parse(text);
   expect(text).not.toContain('latestRule');expect(parsed.data).toEqual([]);
  }
  for(const res of [await call(`/api/liff/visit-stamps/cards/${card}?accountId=shop`),await contractCall(`/api/liff/visit-stamps/cards/${card}?accountId=shop`,'GET',undefined,undefined,'')]){
   expect(res.status).toBe(409);expect(await res.text()).not.toContain('latestRule');
  }
 });

 it('別の店のカードは新契約でも一覧に出ず、直接指定でも403になりlatestRuleを漏らさない',async()=>{
  const otherMilestone=await saveStampCard(f.db,tenant,{name:'他店限定カード',accountIds:['other'],active:true,expectedVersion:0,rewardRule:'milestone',settings:{...baseSettings,slotCount:15,rewards:[{id:'other-secret',name:'他店限定特典',stamps:5}]}});
  const listRes=await contractCall(`/api/liff/visit-stamps/cards?accountId=shop&card=${otherMilestone.id}`);
  expect(listRes.status).toBe(200);
  const listText=await listRes.text();
  expect(JSON.parse(listText).data.map((x:any)=>x.card.id)).toEqual([card]);
  expect(listText).not.toMatch(/他店限定|other-secret/);

  const detailRes=await contractCall(`/api/liff/visit-stamps/cards/${otherMilestone.id}?accountId=shop`);
  expect(detailRes.status).toBe(403);
  const detailText=await detailRes.text();
  expect(detailText).not.toMatch(/latestRule|milestone|他店限定|other-secret/);
 });
});

it('履歴は0個の受け取りを隠し取消を元の行と同じページにまとめる',async()=>{
 for(let i=0;i<3;i++) f.raw.prepare("INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at) VALUES(?,?, 'friend','shop','manual',1,'見本',?,datetime('now'))").run('visible-'+i,card,'visible-'+i);
 f.raw.prepare("INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at) VALUES('zero',?,'friend','shop','manual',0,'受け取りボーナス','@receipt-bonus',datetime('now'))").run(card);
 f.raw.prepare("INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,original_id,idempotency_key,occurred_at) VALUES('inverse',?,'friend','shop','reverse',-1,'取消','visible-2','inverse',datetime('now'))").run(card);
 const read=async(page:number)=>(await (await call(`/api/visit-stamps/entries?accountId=shop&pageSize=2&page=${page}`)).json() as any).data;
 const a=await read(1),b=await read(2);
 expect(a.total).toBe(3);expect(b.total).toBe(3);
 const ids=[...a.items,...b.items].filter((e:any)=>e.kind!=='reverse').map((e:any)=>e.id);
 expect(ids).toHaveLength(3);expect(new Set(ids).size).toBe(3);expect(ids).not.toContain('zero');
 expect(a.items.some((e:any)=>e.id==='inverse')).toBe(true);
 expect(b.items.some((e:any)=>e.id==='inverse')).toBe(false);
});

it('元の記録がない取消も履歴の1行として残し200件指定でも読める',async()=>{
 f.raw.prepare("INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at) VALUES('orphan',?,'friend','shop','reverse',-2,'見本の訂正','orphan',datetime('now'))").run(card);
 const data=(await (await call('/api/visit-stamps/entries?accountId=shop&pageSize=200')).json() as any).data;
 expect(data.total).toBe(1);expect(data.items.map((e:any)=>e.id)).toEqual(['orphan']);
});

it('通知設定は店舗別・初期オフ・owner/adminの版付き保存だけを許す',async()=>{
 const url='/api/visit-stamps/notification-settings';
 expect((await (await call(url+'?accountId=shop')).json() as any).data).toMatchObject({enabled:false,version:0});
 expect((await call(url,'PUT',{accountId:'shop',expectedVersion:0,enabled:true})).status).toBe(200);
 expect((await call(url,'PUT',{accountId:'shop',expectedVersion:0,enabled:false})).status).toBe(409);
 readonly=true;expect((await call(url,'PUT',{accountId:'shop',expectedVersion:1,enabled:false})).status).toBe(403);
 expect((await (await call(url+'?accountId=other')).json() as any).data.enabled).toBe(false);
});
it('お客さまの画面のQR読み取りは、LINE側の設定を1回だけオンにし、済んだ店では何もしない。閲覧のみと他店は頼めない',async()=>{
 const sent:Array<{url:string;method:string;body:string}>=[];let ok=false,size='tall';
 vi.stubGlobal('fetch',vi.fn(async(url:unknown,init:RequestInit={})=>{sent.push({url:String(url),method:init.method??'GET',body:String(init.body??'')});if(String(url).endsWith('/liff/v1/apps'))return Response.json({apps:['2000-abc','2000-new'].map(liffId=>({liffId,view:{type:size,url:'https://shop.example.com?liffId='+liffId}}))});return String(url).includes('/liff/v1/apps/')?new Response('{}',{status:ok?200:500}):Response.json({access_token:'t',expires_in:60,token_type:'Bearer'});}));
 const ask=async(accountId='shop')=>{const r=await call('/api/visit-stamps/qr-reader','POST',{accountId});return {status:r.status,body:await r.json() as any};};
 f.raw.exec("UPDATE line_accounts SET liff_id=NULL WHERE id='shop'");
 expect((await ask()).body.data).toEqual({enabled:false});expect(sent).toEqual([]);
 f.raw.exec("UPDATE line_accounts SET liff_id='2000-abc',login_channel_id='login-shop',login_channel_secret='s' WHERE id='shop'");
 expect((await ask()).body.data).toEqual({enabled:false});
 ok=true;expect((await ask()).body.data).toEqual({enabled:true});
 expect(sent.at(-1)).toEqual({url:'https://api.line.me/liff/v1/apps/2000-abc',method:'PUT',body:'{"view":{"type":"full","url":"https://shop.example.com?liffId=2000-abc"},"features":{"qrCode":true}}'});
 size='full';const count=sent.length;expect((await ask()).body.data).toEqual({enabled:true});expect(sent).toHaveLength(count);
 f.raw.exec("UPDATE line_accounts SET liff_id='2000-new' WHERE id='shop'");expect((await ask()).body.data).toEqual({enabled:true});expect(sent.at(-1)).toMatchObject({url:'https://api.line.me/liff/v1/apps/2000-new',body:'{"features":{"qrCode":true}}'});
 const before=sent.length;expect((await ask('missing')).status).toBe(403);readonly=true;expect((await ask()).status).toBe(403);expect(sent).toHaveLength(before);
});
