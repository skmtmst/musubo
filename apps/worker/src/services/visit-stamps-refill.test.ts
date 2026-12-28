import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import type {VisitStampCardInput,VisitStampSettings,VisitStampWallet,VisitStampIssuedCard,VisitStampRewardGroup} from '@line-crm/shared';
import {saveStampCard,stampWallet,grantStamps,offerStampReward,useStampReward,setStampPin,reverseStampEntry} from './visit-stamps.js';
import {stampIssueHistory} from './visit-stamp-history.js';
import {readStampPlan,stampPlanJson} from './visit-stamp-plan-codec.js';
const tenant='00000000-0000-4000-8000-000000000001';
const settings:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[5,10,15,20].map(stamps=>({id:'reward-'+stamps,name:stamps+'個の特典',stamps}))};
interface Wallet extends VisitStampWallet {issuedCardId:string;progress:number;ordinal:number;rewardGroups:VisitStampRewardGroup[];previousCards:VisitStampIssuedCard[]}
let fixture:SqliteD1,cardId:string;
beforeEach(async()=>{
 fixture=createTestD1({foreignKeys:true});fixture.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験店','fixture','fixture','fixture',?)").run(tenant);
 fixture.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','fixture-friend','shop');");
 fixture.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(tenant);
 cardId=(await saveStampCard(fixture.db,tenant,{name:'20マスのカード',active:true,accountIds:['shop'],expectedVersion:0,settings,rewardRule:'milestone'} as VisitStampCardInput)).id;
 await setStampPin(fixture.db,'shop','staff','1234');
});
afterEach(()=>fixture.raw.close());
const wallet=(id=cardId)=>stampWallet(fixture.db,id,'friend','shop') as Promise<Wallet>;
const grant=(key:string,count:number,kind:'manual'|'paper'|'visit'='manual',id=cardId)=>grantStamps(fixture.db,{cardId:id,friendId:'friend',accountId:'shop',count,requestId:key,kind,reason:'店員の押印',actorId:'staff',...kind==='visit'?{visitKey:'visit:'+key}:{}}) as Promise<Wallet>;
const entry=(key:string)=>(fixture.raw.prepare('SELECT id FROM visit_stamp_entries WHERE idempotency_key=?').get(key) as {id:string}).id;
const reverse=(key:string)=>reverseStampEntry(fixture.db,entry(key),tenant,'staff','押し間違い');
const group=(w:{rewardGroups:VisitStampRewardGroup[]},n:number)=>w.rewardGroups.find(g=>g.stamps===n)?.status;
const cards=()=>fixture.raw.prepare('SELECT ordinal,progress,status FROM visit_stamp_issued_cards ORDER BY rowid').all() as Array<{ordinal:number;progress:number;status:string}>;
const goals=()=>(fixture.raw.prepare('SELECT SUM(completed_goals) n FROM visit_stamp_series_members').get() as {n:number}).n;
const usedRewards=()=>(fixture.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_redemptions WHERE status='used'").get() as {n:number}).n;
async function use(issuedCardId:string,n:number,key:string){const offer=await offerStampReward(fixture.db,cardId,'friend','shop','reward-'+n,key,issuedCardId);await useStampReward(fixture.db,offer.id,'friend','shop','staff','1234');}
/** 19個のカードへ3個を押し間違えて取消まで済ませた状態（1枚目19・2枚目0）。 */
async function mistaken(){await grant('nineteen',19);const first=(await wallet()).issuedCardId;await grant('three',3);await reverse('three');return first;}

describe('店の手入力は取り消しで空いた前のカードから埋める',()=>{
 it('19個に3個を押し間違えて取り消し、手入力の1個で1枚目が20個になりゴールの特典を受け取れる',async()=>{
  const first=await mistaken();expect(cards().map(c=>c.progress)).toEqual([19,0]);
  const granted=await grant('one',1);
  expect(cards().map(c=>c.progress)).toEqual([20,0]);
  const w=await wallet(),previous=w.previousCards.find(c=>c.issuedCardId===first)!;
  expect([w.ordinal,w.progress,previous.progress,group(previous,20)]).toEqual([2,0,20,'available']);
  expect(granted.grantedTo).toEqual([{ordinal:1,count:1,current:false,cardName:'20マスのカード'}]);
  await use(first,20,'goal');expect(usedRewards()).toBe(1);expect(goals()).toBe(1);
 });
 it('空きより多く押した分は今のカードへ付ける',async()=>{
  await mistaken();const granted=await grant('four',4);
  expect(cards().map(c=>c.progress)).toEqual([20,3]);
  expect(granted.grantedTo).toEqual([{ordinal:1,count:1,current:false,cardName:'20マスのカード'},{ordinal:2,count:3,current:true,cardName:'20マスのカード'}]);
  expect(goals()).toBe(1);
 });
 it('空きが無ければ今のカードへ付け、知らせの内訳は今のカードだけ',async()=>{
  await grant('nineteen',19);await grant('three',3);const granted=await grant('one',1);
  expect(cards().map(c=>c.progress)).toEqual([20,3]);expect(granted.grantedTo).toEqual([{ordinal:2,count:1,current:true,cardName:'20マスのカード'}]);
 });
 it('紙のカードから移す手入力も前のカードの空きから埋める',async()=>{
  await mistaken();await grant('paper',1,'paper');
  expect(cards().map(c=>c.progress)).toEqual([20,0]);
 });
 it('QR の来店で押した分は今のカードへ付ける',async()=>{
  await mistaken();await grant('qr',1,'visit');
  expect(cards().map(c=>c.progress)).toEqual([19,1]);
 });
 it('前のカードが期限切れなら今のカードへ付ける',async()=>{
  await mistaken();fixture.raw.prepare("UPDATE visit_stamp_issued_cards SET expires_at='2000-01-01T00:00:00.000Z' WHERE ordinal=1").run();
  await grant('one',1);expect(cards().map(c=>c.progress)).toEqual([19,1]);
 });
 it('前のカードが失効なら今のカードへ付ける',async()=>{
  await mistaken();fixture.raw.prepare("UPDATE visit_stamp_issued_cards SET status='revoked' WHERE ordinal=1").run();
  await grant('one',1);expect(cards().map(c=>c.progress)).toEqual([19,1]);
 });
 it('空いたマスの特典を使い終えていれば今のカードへ付け、同じ特典を2回渡さない',async()=>{
  await grant('nineteen',19);const first=(await wallet()).issuedCardId;await grant('last',1);await use(first,20,'goal');
  await reverse('last');expect(cards().map(c=>c.progress)).toEqual([19,0]);
  await grant('one',1);expect(cards().map(c=>c.progress)).toEqual([19,1]);
  expect(usedRewards()).toBe(1);expect(goals()).toBe(1);
 });
 it('まだ使っていない特典のマスまでだけ埋め、残りは今のカードへ付ける',async()=>{
  await grant('fourteen',14);const first=(await wallet()).issuedCardId;await grant('six',6);await use(first,20,'goal');
  await reverse('six');expect(cards().map(c=>c.progress)).toEqual([14,0]);
  const granted=await grant('three',3);
  expect(cards().map(c=>c.progress)).toEqual([15,2]);
  expect(granted.grantedTo).toEqual([{ordinal:1,count:1,current:false,cardName:'20マスのカード'},{ordinal:2,count:2,current:true,cardName:'20マスのカード'}]);
  const previous=(await wallet()).previousCards.find(c=>c.issuedCardId===first)!;expect([group(previous,15),group(previous,20)]).toEqual(['available','used']);
 });
 it('種類（ランク）が違う前のカードは埋めず、ゴール回数とランクは増えない',async()=>{
  const gold=(await saveStampCard(fixture.db,tenant,{name:'ゴールド',active:true,accountIds:['shop'],expectedVersion:0,settings:{...settings,tier:'gold',completion:'repeat'},rewardRule:'milestone'} as VisitStampCardInput)).id;
  const normal=(await saveStampCard(fixture.db,tenant,{name:'ノーマル',active:true,accountIds:['shop'],expectedVersion:0,settings:{...settings,tier:'normal',completion:'next_card',nextCardId:gold,upgradeAfterGoals:1},rewardRule:'milestone'} as VisitStampCardInput)).id;
  fixture.raw.prepare('UPDATE visit_stamp_cards SET active=0 WHERE id=?').run(cardId);
  await grant('nineteen',19,'manual',normal);const result=await grant('three',3,'manual',normal);expect(result.grantedTo).toEqual([{ordinal:1,count:1,current:false,cardName:'ノーマル'},{ordinal:1,count:2,current:true,cardName:'ゴールド'}]);await reverse('three');
  expect(cards().map(c=>c.progress)).toEqual([19,0]);
  await grant('one',1,'manual',normal);
  expect(cards().map(c=>c.progress)).toEqual([19,1]);expect(goals()).toBe(1);
 });
});

describe('埋めた分の二重・同時・取り消し',()=>{
 it('同じ依頼の同時送信と再送でも1回だけ埋め、ゴール回数・受け取りボーナスは増えない',async()=>{
  await mistaken();const bonuses=fixture.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE idempotency_key='@receipt-bonus'").get();
  await Promise.allSettled([grant('one',1),grant('one',1)]);const again=await grant('one',1);
  expect(cards().map(c=>c.progress)).toEqual([20,0]);expect(again.grantedTo).toEqual([{ordinal:1,count:1,current:false,cardName:'20マスのカード'}]);
  expect(fixture.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE idempotency_key='one'").get()).toEqual({n:1});
  expect(fixture.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE idempotency_key='@receipt-bonus'").get()).toEqual(bonuses);
  expect(goals()).toBe(1);
 });
 it('埋めた押印を取り消すと前のカードは19個に戻り、押し直すとまた埋まる',async()=>{
  const first=await mistaken();await grant('one',1);await reverse('one');
  expect(cards().map(c=>c.progress)).toEqual([19,0]);
  expect(group((await wallet()).previousCards.find(c=>c.issuedCardId===first)!,20)).toBe('unreached');
  await reverse('one');expect(cards().map(c=>c.progress)).toEqual([19,0]);
  await expect(reverseStampEntry(fixture.db,entry('one'),tenant,'staff','別の理由')).rejects.toThrow();
  await grant('again',1);expect(cards().map(c=>c.progress)).toEqual([20,0]);expect(goals()).toBe(1);
 });
 it('埋めたマスの特典を使った後に取り消して押し直しても、特典は2回渡さない',async()=>{
  const first=await mistaken();await grant('one',1);await use(first,20,'goal');await reverse('one');
  expect(cards().map(c=>c.progress)).toEqual([19,0]);
  await grant('again',1);expect(cards().map(c=>c.progress)).toEqual([19,1]);
  expect(usedRewards()).toBe(1);await expect(use(first,20,'twice')).rejects.toThrow();
 });
 it('押印と取り消しが同時でも、前のカードは20個を超えず合計が合う',async()=>{
  await mistaken();await grant('five',5);expect(cards().map(c=>c.progress)).toEqual([20,4]);
  const results=await Promise.allSettled([reverse('five'),grant('one',1)]);
  for(const r of results)if(r.status==='rejected')expect((r.reason as {status?:number}).status).toBe(409);
  if(results[0].status==='rejected')await reverse('five');
  if(results[1].status==='rejected')await grant('one',1);
  const after=cards();expect(after[0].progress).toBeLessThanOrEqual(20);
  expect(after[0].progress+after[1].progress).toBe(20);expect(goals()).toBe(1);
 });
 it('前のカードへ書く直前に別の操作がそのカードを変えたら、書かずにやり直し、記録とマスの数が合う',async()=>{
  await mistaken();
  const batch=fixture.db.batch.bind(fixture.db);let armed=true;
  fixture.db.batch=(async(statements:D1PreparedStatement[])=>{
   const sqls=statements.map(st=>(st as unknown as {sql?:string}).sql??'');
   if(armed&&sqls.some(q=>/UPDATE visit_stamp_issued_cards/.test(q))&&sqls.some(q=>/INSERT INTO visit_stamp_issue_allocations/.test(q))){
    armed=false;fixture.raw.prepare('UPDATE visit_stamp_issued_cards SET revision=revision+1 WHERE ordinal=1').run();
   }
   return batch(statements);
  }) as typeof fixture.db.batch;
  await grant('one',1);
  expect(armed).toBe(false);
  const first=fixture.raw.prepare("SELECT i.progress,(SELECT SUM(a.delta) FROM visit_stamp_issue_allocations a WHERE a.issued_card_id=i.id) placed FROM visit_stamp_issued_cards i WHERE i.ordinal=1").get();
  expect(first).toEqual({progress:20,placed:20});
  expect(cards().map(c=>c.progress)).toEqual([20,0]);
 });
 it('お客さまの画面の数も店の画面と同じ',async()=>{
  const first=await mistaken();await grant('one',1);
  const customer=await stampWallet(fixture.db,cardId,'friend','shop',undefined,true) as Wallet;
  expect([customer.progress,customer.previousCards.find(c=>c.issuedCardId===first)?.progress]).toEqual([0,20]);
  expect(group(customer.previousCards.find(c=>c.issuedCardId===first)!,20)).toBe('available');
  const history=await stampIssueHistory(fixture.db,cardId,'friend','shop');
  expect(history.items.map(c=>[c.ordinal,c.progress])).toEqual(expect.arrayContaining([[1,20],[2,0]]));
 });
});

it('続きから進める時も、前のカードから埋める印を保つ',()=>{
 const plan={memberId:'m',cards:{},at:'2026-01-01T00:00:00.000Z',accountId:'shop',receipt:false,legacyTransfer:false,part:0,cursor:0,
  units:[{remaining:3,kind:'award' as const,refill:true},{remaining:2,kind:'award' as const}]};
 expect(readStampPlan(stampPlanJson(plan)).units!.map(u=>u.refill??false)).toEqual([true,false]);
});
