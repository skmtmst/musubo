import {featureEnforcementMiddleware} from '../middleware/feature-enforcement.js';
import {Hono} from 'hono';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {VisitStampEntry,VisitStampSettings} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {visitStamps} from './visit-stamps.js';
import type {Env} from '../worker-env.js';
import {grantStamps,offerStampReward,reverseStampEntry,saveStampCard,setStampPin,stampWallet,useStampReward} from '../services/visit-stamps.js';
import {currentStampIssueContext} from '../services/visit-stamp-issues.js';
import {stampLegacyFunds} from '../services/visit-stamp-legacy-funds.js';

const tenant='00000000-0000-4000-8000-000000000001';
const s:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'five',name:'5個の特典',stamps:5},{id:'goal',name:'20個の特典',stamps:20}]};
let f:SqliteD1,card:string,app:Hono<Env>;
beforeEach(async()=>{
 f=createTestD1({foreignKeys:true,now:()=>new Date()});
 for(const a of ['shop','other'])f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES(?,?,?,'fixture','fixture',?)").run(a,a,a,tenant);
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop'),('friend2','U-friend2','shop')");
 f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(tenant);
 card=(await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings:s})).id;await setStampPin(f.db,'shop','staff','1234');
 app=new Hono<Env>();app.use('/api/visit-stamps/*',async(c,next)=>{c.set('staff',{id:'staff',name:'店員',role:'admin',readOnly:false,tenantId:tenant});await next();});app.use('/api/visit-stamps/*',featureEnforcementMiddleware);app.route('/',visitStamps);
});
afterEach(()=>{f.raw.close();vi.useRealTimers();});

const call=(path:string,method='GET',body?:unknown,contract=true)=>app.request(`https://localhost${path}`,{method,headers:{Authorization:'Bearer valid','Content-Type':'application/json',...(contract?{'X-Visit-Stamp-Contract':'milestone-v1'}:{})},...(body?{body:JSON.stringify(body)}:{})},{DB:f.db} as Env['Bindings']);
const grant=(friend:string,key:string,count:number)=>grantStamps(f.db,{cardId:card,friendId:friend,accountId:'shop',count,kind:'manual',reason:'旧カードへの押印',actorId:'staff',requestId:key});
async function useOld(friend:string,reward:string,key:string){const offer=await offerStampReward(f.db,card,friend,'shop',reward,key);await useStampReward(f.db,offer.id,friend,'shop','staff','1234');}
const redeemOf=(key:string)=>(f.raw.prepare("SELECT e.id FROM visit_stamp_entries e JOIN visit_stamp_redemptions r ON e.idempotency_key='redeem:'||r.id WHERE r.request_id=?").get(key) as {id:string}).id;
const refundOf=(redeem:string)=>(f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(redeem) as {id:string}).id;
async function publishMilestone(){
 const row=f.raw.prepare('SELECT version FROM visit_stamp_cards WHERE id=?').get(card) as {version:number};
 await saveStampCard(f.db,tenant,{name:'新カード',active:true,accountIds:['shop'],expectedVersion:row.version,settings:s,rewardRule:'milestone'},card);
}
/** 旧カードで5個と20個の特典を使い、案Aへ移った後に両方の使用を取り消す。返却は +5 と +20 の2件。 */
async function twoRefunds(){
 await grant('friend','old45',45);await useOld('friend','five','old-five');await useOld('friend','goal','old-goal');await publishMilestone();
 const five=redeemOf('old-five'),goal=redeemOf('old-goal');
 await reverseStampEntry(f.db,five,tenant,'staff','旧特典の使用取消');await reverseStampEntry(f.db,goal,tenant,'staff','旧特典の使用取消');
 return {five:refundOf(five),goal:refundOf(goal)};
}
async function entries(accountId='shop',contract=true){
 const res=await call(`/api/visit-stamps/entries?accountId=${accountId}&pageSize=200`,'GET',undefined,contract);expect(res.status).toBe(200);
 return new Map(((await res.json() as {data:{items:VisitStampEntry[]}}).data.items).map(e=>[e.id,e]));
}
async function legacyAvailable(friend:string){
 const ctx=await currentStampIssueContext(f.db,card,friend,'shop');return (await stampLegacyFunds(f.db,ctx)).find(row=>row.card_id===card)!.available;
}

it('返却2件には旧カードで共有する同じ残りと、それぞれの移せる上限を付け、ほかの行と契約なしの画面には付けない',async()=>{
 const refund=await twoRefunds(),rows=await entries(),available=await legacyAvailable('friend');
 expect(available).toBeGreaterThan(5);
 const five=rows.get(refund.five)!.legacyRefund!,goal=rows.get(refund.goal)!.legacyRefund!;
 expect(five).toEqual({cardId:card,available,transferable:5,expiresAt:null,expired:false,pendingOperationId:null,rewards:[{id:'five',name:'5個の特典',stamps:5},{id:'goal',name:'20個の特典',stamps:20}]});
 expect(goal).toEqual({...five,transferable:Math.min(20,available)});
 expect([...rows.values()].filter(e=>e.legacyRefund).map(e=>e.id).sort()).toEqual([refund.five,refund.goal].sort());
 expect([...(await entries('shop',false)).values()].some(e=>'legacyRefund' in e)).toBe(false);
});

it('移せる上限の数で移す口が通り、1つ多いと断られる。移した返却は0になり、もう1件の残りも減る',async()=>{
 const refund=await twoRefunds(),before=(await entries()).get(refund.five)!.legacyRefund!;
 const body=(count:number)=>({accountId:'shop',friendId:'friend',refundEntryId:refund.five,count,reason:'返却分を今のカードへ'});
 expect((await call(`/api/visit-stamps/cards/${before.cardId}/legacy-corrections`,'POST',body(before.transferable+1))).status).toBe(409);
 expect((await call(`/api/visit-stamps/cards/${before.cardId}/legacy-corrections`,'POST',body(before.transferable))).status).toBe(200);
 const rows=await entries(),moved=rows.get(refund.five)!.legacyRefund!,other=rows.get(refund.goal)!.legacyRefund!;
 expect(moved.transferable).toBe(0);
 expect(other.available).toBe(before.available-before.transferable);expect(moved.available).toBe(other.available);
 expect(other.transferable).toBe(Math.min(20,other.available));
 const firstApplied=f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_award_operations WHERE legacy_refund_entry_id=?').get(refund.five);
 expect(firstApplied).toEqual({n:1});
 expect((await call(`/api/visit-stamps/cards/${before.cardId}/legacy-corrections`,'POST',body(before.transferable))).status).toBe(200);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_award_operations WHERE legacy_refund_entry_id=?').get(refund.five)).toEqual(firstApplied);
 expect((await entries()).get(refund.goal)!.legacyRefund).toEqual(other);
});

it('返却の移動が受け付け中なら、その返却の印に操作の番号を付け、ほかの返却には付けない',async()=>{
 const refund=await twoRefunds(),before=(await entries()).get(refund.five)!.legacyRefund!;
 expect((await call(`/api/visit-stamps/cards/${before.cardId}/legacy-corrections`,'POST',{accountId:'shop',friendId:'friend',refundEntryId:refund.five,count:before.transferable,reason:'返却分を今のカードへ'})).status).toBe(200);
 const op=(f.raw.prepare('SELECT id FROM visit_stamp_award_operations WHERE legacy_refund_entry_id=?').get(refund.five) as {id:string}).id;
 f.raw.prepare("UPDATE visit_stamp_award_operations SET status='pending' WHERE id=?").run(op);
 const rows=await entries();
 expect(rows.get(refund.five)!.legacyRefund!.pendingOperationId).toBe(op);
 expect(rows.get(refund.goal)!.legacyRefund!.pendingOperationId).toBeNull();
 f.raw.prepare("UPDATE visit_stamp_award_operations SET status='completed' WHERE id=?").run(op);
 expect((await entries()).get(refund.five)!.legacyRefund!.pendingOperationId).toBeNull();
});

it('返した cardId と rewards の id で、旧特典として使う口が通る',async()=>{
 const refund=await twoRefunds(),mark=(await entries()).get(refund.goal)!.legacyRefund!,reward=mark.rewards.find(r=>r.stamps<=mark.available)!;
 const res=await call(`/api/visit-stamps/cards/${mark.cardId}/legacy-corrections/use`,'POST',{accountId:'shop',friendId:'friend',rewardId:reward.id,requestId:'use-old',reason:'旧カードの訂正分で使用',pin:'1234'});
 expect(res.status).toBe(200);
 expect((await entries()).get(refund.goal)?.legacyRefund?.available??0).toBe(mark.available-reward.stamps);
});

it('最初の引継が終わっていない時は、使える残りがあっても移せる上限を0にする',async()=>{
 const refund=await twoRefunds();
 f.raw.prepare("UPDATE visit_stamp_award_operations SET status='pending' WHERE operation_key=?").run('@legacy-transfer:'+card);
 expect((await entries()).get(refund.five)!.legacyRefund!.transferable).toBe(0);
});

it('期限切れは印を残して残り・上限を0にし、カード停止中・今のカードを扱わない店の返却には付けない',async()=>{
 const refund=await twoRefunds();
 f.raw.prepare("UPDATE visit_stamp_wallets SET expires_at='2000-01-01T00:00:00Z' WHERE card_id=?").run(card);
 const expired=await entries();
 for(const id of [refund.five,refund.goal])expect(expired.get(id)!.legacyRefund).toMatchObject({cardId:card,available:0,transferable:0,expired:true,expiresAt:'2000-01-01T00:00:00Z'});
 // 期限切れは使う口・移す口の両方が断る（画面が両方を灰色にする根拠）。
 expect((await call(`/api/visit-stamps/cards/${card}/legacy-corrections/use`,'POST',{accountId:'shop',friendId:'friend',rewardId:'five',requestId:'use-expired',reason:'期限後の使用',pin:'1234'})).status).toBe(409);
 expect((await call(`/api/visit-stamps/cards/${card}/legacy-corrections`,'POST',{accountId:'shop',friendId:'friend',refundEntryId:refund.five,count:1,reason:'期限後の移行'})).status).toBe(409);
 f.raw.prepare('UPDATE visit_stamp_wallets SET expires_at=NULL WHERE card_id=?').run(card);
 expect((await entries()).get(refund.five)!.legacyRefund).toBeDefined();
 f.raw.prepare('UPDATE visit_stamp_cards SET active=0 WHERE is_current=1 AND series_id=?').run(card);
 expect((await entries()).get(refund.five)!.legacyRefund).toBeUndefined();
 f.raw.prepare('UPDATE visit_stamp_cards SET active=1 WHERE is_current=1 AND series_id=?').run(card);
 f.raw.prepare("UPDATE visit_stamp_card_accounts SET line_account_id='other' WHERE card_id=(SELECT id FROM visit_stamp_cards WHERE is_current=1 AND series_id=?)").run(card);
 expect((await entries()).get(refund.five)!.legacyRefund).toBeUndefined();
});

it('別のお客さまの返却には、その人の旧カードの残りだけを付ける',async()=>{
 await grant('friend2','f2-26',26);await useOld('friend2','five','f2-five');await useOld('friend2','goal','f2-goal');
 const refund=await twoRefunds();
 await reverseStampEntry(f.db,redeemOf('f2-five'),tenant,'staff','旧特典の使用取消');
 const rows=await entries(),mine=rows.get(refund.five)!.legacyRefund!,theirs=rows.get(refundOf(redeemOf('f2-five')))!.legacyRefund!;
 expect(theirs.available).toBe(await legacyAvailable('friend2'));expect(mine.available).toBe(await legacyAvailable('friend'));
 expect(theirs.available).not.toBe(mine.available);
});

it('旧カードが終わる前の返却には付けない',async()=>{
 await grant('friend','old45',45);await useOld('friend','five','old-five');
 await reverseStampEntry(f.db,redeemOf('old-five'),tenant,'staff','旧特典の使用取消');
 await publishMilestone();await stampWallet(f.db,card,'friend','shop');
 const refund=refundOf(redeemOf('old-five'));
 expect((await entries()).get(refund)!.legacyRefund).toBeUndefined();
});

it('個人情報を削除した方の旧カードの返却には付けない（訂正できない行）',async()=>{
 const refund=await twoRefunds();
 f.raw.prepare('UPDATE visit_stamp_series_members SET erased_friend_ids_json=? WHERE series_id=?').run(JSON.stringify([{friendId:'friend',discardedCardIds:[card]}]),card);
 expect((await entries()).get(refund.five)!.legacyRefund).toBeUndefined();
});

it('操作IDは店・お客さま・カードの組でだけ読めて続けられ、別のお客さまの組では断る',async()=>{
 await twoRefunds();await grant('friend2','f2-3',3);
 const op=(f.raw.prepare('SELECT id FROM visit_stamp_award_operations WHERE operation_key=?').get('@legacy-transfer:'+card) as {id:string}).id;
 expect((await call(`/api/visit-stamps/cards/${card}/operations/${op}?accountId=shop&friendId=friend`)).status).toBe(200);
 const read=await call(`/api/visit-stamps/cards/${card}/operations/${op}?accountId=shop&friendId=friend2`);
 expect(read.status).toBe(404);
 const resume=await call(`/api/visit-stamps/cards/${card}/operations/${op}/resume`,'POST',{accountId:'shop',friendId:'friend2'});
 expect(resume.status).toBe(404);
 expect((await call(`/api/visit-stamps/cards/${card}/operations/${op}?accountId=other&friendId=friend`)).status).not.toBe(200);
});

it('返却の候補が100件を超える記録のページでも、一覧を丸ごと読めて本物の返却に印を付ける',async()=>{
 const refund=await twoRefunds();
 const insert=f.raw.prepare("INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at,created_at) VALUES(?,?,'friend','shop','reverse',1,'試験の返却',?,datetime('now'),datetime('now','-1 day'))");
 for(let i=0;i<150;i++)insert.run(`bulk-${i}`,card,`bulk-${i}`);
 const rows=await entries();
 expect(rows.size).toBeGreaterThan(150);
 expect(rows.get(refund.five)!.legacyRefund).toMatchObject({cardId:card,expired:false});
 expect(rows.get('bulk-0')!.legacyRefund).toBeUndefined();
});
