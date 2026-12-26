import {beforeEach,afterEach,it,expect} from 'vitest';
import type {VisitStampSettings} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {saveStampCard,stampWallet,grantStamps,setStampPin,offerStampReward,useStampReward,inspectStampWallet,revokeStampWallet,requestPaperStamps,applyPaperStamps} from './visit-stamps.js';
const tenant='00000000-0000-4000-8000-000000000001';
const s:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,receiptBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'goal',name:'20個の特典',stamps:20}]};
let f:SqliteD1;
beforeEach(async()=>{f=createTestD1({foreignKeys:true});f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験店','fixture','fixture','fixture',?)").run(tenant);f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop')");f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(tenant);await setStampPin(f.db,'shop','staff','1234');});
afterEach(()=>f.raw.close());
async function fresh(){return saveStampCard(f.db,tenant,{name:'カード',active:true,accountIds:['shop'],expectedVersion:0,settings:s,rewardRule:'milestone'});}
const award=(id:string,count:number,key:string)=>grantStamps(f.db,{cardId:id,friendId:'friend',accountId:'shop',count,reason:'来店',kind:'manual',actorId:'staff',requestId:key});
it('1枚だけの失効は別のカードと使用済み特典を巻き込まず、同じ依頼で再失効しない',async()=>{
 const c=await fresh();const w=await award(c.id,22,'22');const old=w.previousCards![0];
 const result=await revokeStampWallet(f.db,{cardId:c.id,friendId:'friend',accountId:'shop',actorId:'staff',requestId:'old-revoke',issuedCardId:old.issuedCardId});
 expect(result.revoked).toBe(20);const after=await stampWallet(f.db,c.id,'friend','shop');expect(after.progress).toBe(2);expect(after.previousCards![0].status).toBe('revoked');
 expect(await revokeStampWallet(f.db,{cardId:c.id,friendId:'friend',accountId:'shop',actorId:'staff',requestId:'old-revoke',issuedCardId:old.issuedCardId})).toEqual(result);
 await expect(revokeStampWallet(f.db,{cardId:c.id,friendId:'friend',accountId:'shop',actorId:'staff',requestId:'old-revoke',issuedCardId:after.issuedCardId})).rejects.toThrow();
});
it('前の版で申請した写真は今のカードへ一度だけ配分し、同時の承認で二度押さない',async()=>{
 const c=await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings:s});
 const paper=await requestPaperStamps(f.db,c.id,'friend','shop','https://photos.test/paper.png',6);await award(c.id,20,'old20');
 const r=await offerStampReward(f.db,c.id,'friend','shop','goal','oldfinal');await useStampReward(f.db,r.id,'friend','shop','staff','1234');
 await saveStampCard(f.db,tenant,{name:'新カード',active:true,accountIds:['shop'],expectedVersion:c.version,settings:s,rewardRule:'milestone'},c.id);
 const results=await Promise.allSettled([applyPaperStamps(f.db,paper.id,tenant,'staff',true,'紙のカードを確認'),applyPaperStamps(f.db,paper.id,tenant,'staff',true,'紙のカードを確認')]);
 expect(results.some(x=>x.status==='fulfilled')).toBe(true);expect((await stampWallet(f.db,c.id,'friend','shop')).progress).toBe(6);
 expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='paper'").get()).toEqual({n:1});
});

it('大量の旧写真承認は同じ申請の再送で続行し、承認済みのまま押印を取り残さない',async()=>{
 const c=await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings:s});const paper=await requestPaperStamps(f.db,c.id,'friend','shop','https://photos.test/large.png',80);await award(c.id,20,'old20');
 const r=await offerStampReward(f.db,c.id,'friend','shop','goal','old-final');await useStampReward(f.db,r.id,'friend','shop','staff','1234');
 await saveStampCard(f.db,tenant,{name:'新カード',active:true,accountIds:['shop'],expectedVersion:c.version,settings:{...s,slotCount:1,rewards:[{id:'one',name:'1個',stamps:1}]},rewardRule:'milestone'},c.id);
 let completed=false;for(let i=0;i<20;i++){try{await applyPaperStamps(f.db,paper.id,tenant,'staff',true,'紙のカードを確認');completed=true;break;}catch(e){expect(e).toMatchObject({status:409});}}
 expect(completed).toBe(true);expect(f.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:80});expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='paper'").get()).toEqual({n:1});
});
it('失効後の押印訂正でマスが変わっても、失効依頼の再送は元の個数を返す',async()=>{
 const c=await fresh(),w=await award(c.id,22,'22'),old=w.previousCards![0],input={cardId:c.id,friendId:'friend',accountId:'shop',actorId:'staff',requestId:'old-revoke',issuedCardId:old.issuedCardId};
 await revokeStampWallet(f.db,input);const {reverseStampEntry}=await import('./visit-stamps.js');const source=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='22'").get() as {id:string};await reverseStampEntry(f.db,source.id,tenant,'staff','元押印の訂正');
 expect((await revokeStampWallet(f.db,input)).revoked).toBe(20);
});
it('切替後の失効は先に新ルールへ移して1枚指定を求め、選んだ1枚を失効して再送でも同じ個数を返す',async()=>{
 const c=await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings:s});await award(c.id,6,'old6');await saveStampCard(f.db,tenant,{name:'案A',active:true,accountIds:['shop'],expectedVersion:c.version,settings:s,rewardRule:'milestone'},c.id);
 await expect(revokeStampWallet(f.db,{cardId:c.id,friendId:'friend',accountId:'shop',actorId:'staff',requestId:'legacy-no-issue'})).rejects.toMatchObject({status:409});
 const transitioned=await stampWallet(f.db,c.id,'friend','shop');expect(transitioned.rewardRule).toBe('milestone');expect(transitioned.progress).toBe(6);
 const input={cardId:c.id,friendId:'friend',accountId:'shop',actorId:'staff',requestId:'end-selected',issuedCardId:transitioned.issuedCardId},r=await revokeStampWallet(f.db,input);expect(r.revoked).toBe(6);
 const w=await stampWallet(f.db,c.id,'friend','shop');expect(w.rewardRule).toBe('milestone');expect(w.issuedStatus).toBe('revoked');expect((await revokeStampWallet(f.db,input)).revoked).toBe(6);expect((await award(c.id,2,'new2')).progress).toBe(2);
});
it('旧カードの期限が終わった時は残高を失効させ、移行先へ余りを出さない',async()=>{
 const c=await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings:{...s,expiryBasis:'last_visit',expiryMonths:1}});await grantStamps(f.db,{cardId:c.id,friendId:'friend',accountId:'shop',count:6,reason:'旧来店',kind:'manual',actorId:'staff',requestId:'old6',at:'2026-01-01T00:00:00Z'});
 await saveStampCard(f.db,tenant,{name:'案A',active:true,accountIds:['shop'],expectedVersion:c.version,settings:s,rewardRule:'milestone'},c.id);const w=await stampWallet(f.db,c.id,'friend','shop');expect(w.progress).toBe(0);expect(f.raw.prepare('SELECT balance FROM visit_stamp_wallets WHERE card_id=?').get(c.id)).toEqual({balance:0});
});
it('多数の配分の監査も100件ずつ最後まで読み、別人には公開しない',async()=>{
 const c=await fresh();let finished=false;
 for(let i=0;i<30;i++){try{await award(c.id,2500,'audit-many');finished=true;break;}catch(e){if(!(e instanceof Error)||!e.message.includes('処理中'))throw e;}}
 expect(finished).toBe(true);const entry=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='audit-many'").get() as {id:string};
 const {stampEntryAllocations}=await import('./visit-stamp-history.js');const first=await stampEntryAllocations(f.db,c.id,'friend','shop',entry.id);expect(first.items).toHaveLength(100);expect(first.nextCursor).not.toBeNull();
 const last=await stampEntryAllocations(f.db,c.id,'friend','shop',entry.id,first.nextCursor!);expect(last.items).toHaveLength(25);expect(last.nextCursor).toBeNull();
 const rows=[...first.items,...last.items];expect(new Set(rows.map(r=>r.id)).size).toBe(125);expect(rows.reduce((n,r)=>n+r.sourceDelta,0)).toBe(2500);
 await expect(stampEntryAllocations(f.db,c.id,'friend','shop',entry.id,'invalid')).rejects.toMatchObject({status:400});f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('other','U-other','shop')");
 await expect(stampEntryAllocations(f.db,c.id,'other','shop',entry.id)).rejects.toMatchObject({status:404});
});
