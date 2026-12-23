import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import type {VisitStampSettings} from '@line-crm/shared';
import {env} from '../test-utils/cloudflare-workers-stub.js';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {saveStampCard,stampWallet,grantStamps,offerStampReward,useStampReward,setStampPin} from './visit-stamps.js';
import {deleteCustomerData} from './customer-data-deletion.js';
const tenant='00000000-0000-4000-8000-000000000001';
const s:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:2,receiptBonus:4,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'five',name:'5個の特典',stamps:5},{id:'goal',name:'20個の特典',stamps:20}]};
let f:SqliteD1;
beforeEach(async()=>{
 vi.stubGlobal('fetch',vi.fn(()=>{throw new Error('実通信は行わない');}));env.CUSTOMER_DELETION_HMAC_SECRET='stamp-test-only-hmac-fixture-000000000000';f=createTestD1({foreignKeys:true});
 for(const a of ['a','b'])f.raw.prepare('INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES(?,?,?,?,?,?)').run(a,'試験店'+a,a,'fixture','fixture',tenant);
 f.raw.prepare("INSERT INTO users(id,tenant_id) VALUES('user',?)").run(tenant);
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id,user_id) VALUES('friend-a','U-a','a','user'),('friend-b','U-b','b','user')");
 f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(tenant);await setStampPin(f.db,'b','staff','1234');
});
afterEach(()=>{f.raw.close();vi.unstubAllGlobals();});
const remove=(id:'a'|'b',images?:Pick<R2Bucket,'delete'>)=>deleteCustomerData({DB:f.db,IMAGES:images},{kind:'friend_data',id:'friend-'+id,friendId:'friend-'+id,accountId:id,lineUserId:'U-'+id},'staff');
async function card(rule:'milestone'|'balance'='milestone'){return saveStampCard(f.db,tenant,{name:'共通カード',active:true,accountIds:['a','b'],expectedVersion:0,settings:s,...rule==='milestone'?{rewardRule:rule}:{}});}
async function award(id:string){return grantStamps(f.db,{cardId:id,friendId:'friend-a',accountId:'a',count:6,kind:'manual',reason:'来店',actorId:'staff',requestId:'six'});}
it('Aだけを削除してもBの押印と特典は使え、受取ボーナスはもう一度付けない',async()=>{
 const c=await card(),before=await award(c.id);await stampWallet(f.db,c.id,'friend-b','b');await remove('a');
 const w=await stampWallet(f.db,c.id,'friend-b','b');expect(w.issuedCardId).toBe(before.issuedCardId);expect(w.progress).toBe(10);
 const offered=await offerStampReward(f.db,c.id,'friend-b','b','five','use-after-delete',w.issuedCardId);await useStampReward(f.db,offered.id,'friend-b','b','staff','1234');
 expect((await stampWallet(f.db,c.id,'friend-b','b')).progress).toBe(10);
 expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE idempotency_key='@receipt-bonus'").get()).toEqual({n:1});
 expect(f.raw.prepare("SELECT 1 FROM visit_stamp_holder_aliases WHERE alias_kind='friend' AND alias_id='friend-a'").get()).toBeUndefined();expect(f.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
it('旧ルールを持っている共通カードの残高もBへ残し、Aの財布や個人情報は残さない',async()=>{
 const old=await card('balance');await award(old.id);await saveStampCard(f.db,tenant,{name:'新しい共通カード',active:true,accountIds:['a','b'],expectedVersion:old.version,settings:s,rewardRule:'milestone'},old.id);
 expect((await stampWallet(f.db,old.id,'friend-b','b')).balance).toBe(10);await remove('a');
 const w=await stampWallet(f.db,old.id,'friend-b','b');expect(w.rewardRule).toBe('balance');expect(w.balance).toBe(10);
 expect(f.raw.prepare("SELECT 1 FROM visit_stamp_wallets WHERE friend_id='friend-a'").get()).toBeUndefined();expect(f.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
it('両方削除後の新規登録は前のholderへ結び直さず、前のカードや特典を出さない',async()=>{
 const c=await card(),before=await award(c.id);await stampWallet(f.db,c.id,'friend-b','b');await remove('a');await remove('b');
 expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_holder_aliases').get()).toEqual({n:0});
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id,user_id) VALUES('new-friend','U-b','b','user')");
 const w=await stampWallet(f.db,c.id,'new-friend','b');expect(w.issuedCardId).not.toBe(before.issuedCardId);expect(w.progress).toBe(4);expect(w.previousCards).toEqual([]);expect(w.ordinal).toBe(1);
});
it('Bが未受取でも同じ会員で利用対象なら、Aの削除後に同じカードを使える',async()=>{
 const c=await card(),before=await award(c.id);await remove('a');
 const w=await stampWallet(f.db,c.id,'friend-b','b');expect(w.issuedCardId).toBe(before.issuedCardId);expect(w.progress).toBe(10);
});
it('共通カードの対象外の店に同じuserが残るだけでは旧holderを残さない',async()=>{
 const c=await saveStampCard(f.db,tenant,{name:'Aのみ',active:true,accountIds:['a'],expectedVersion:0,settings:s,rewardRule:'milestone'});await award(c.id);await remove('a');
 expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_holder_aliases').get()).toEqual({n:0});
 expect(f.raw.prepare("SELECT DISTINCT status FROM visit_stamp_issued_cards").all()).toEqual([{status:'revoked'}]);
});
it('A削除後も元の案A押印を訂正でき、Bには受取ボーナスだけ残る',async()=>{
 const c=await card();await award(c.id);const source=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='six'").get() as {id:string};await remove('a');
 const {reverseStampEntry}=await import('./visit-stamps.js');await reverseStampEntry(f.db,source.id,tenant,'staff','元の押印を訂正');expect((await stampWallet(f.db,c.id,'friend-b','b')).progress).toBe(4);
});
it('A削除後も旧財布の元押印を訂正でき、Bの残高を正しく減らす',async()=>{
 const c=await card('balance');await award(c.id);const source=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='six'").get() as {id:string};
 await saveStampCard(f.db,tenant,{name:'共通カード',active:true,accountIds:['a','b'],expectedVersion:c.version,settings:s,rewardRule:'milestone'},c.id);await remove('a');
 const {reverseStampEntry}=await import('./visit-stamps.js');await reverseStampEntry(f.db,source.id,tenant,'staff','旧押印の訂正');expect((await stampWallet(f.db,c.id,'friend-b','b')).balance).toBe(4);
});

async function legacyCardWithMember(){
 const c=await card('balance');
 await award(c.id);
 await offerStampReward(f.db,c.id,'friend-a','a','five','offer-before-deletion');
 await saveStampCard(f.db,tenant,{name:'共通カード',active:true,accountIds:['a','b'],expectedVersion:c.version,settings:s,rewardRule:'milestone'},c.id);
 return c.id;
}
function addRemainingWallet(cardId:string){
 f.raw.prepare("INSERT INTO visit_stamp_wallets(card_id,friend_id,version,balance,earned_total,visit_count,expires_at,last_visit_at) VALUES(?,'friend-b',14,7,19,3,'2030-06-01T00:00:00Z','2026-12-01T00:00:00Z')").run(cardId);
}
function storedWallet(cardId:string,friendId:string){
 return f.raw.prepare('SELECT rowid AS rowid,* FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').get(cardId,friendId) as Record<string,unknown>|undefined;
}
const personalValues=['U-a','削除対象の試験名','09000001234','https://example.test/private-stamp-a.png','stamp-photo-private-a'];
function seedDeletionPhoto(cardId:string){
 f.raw.prepare("UPDATE friends SET display_name=?,private_memo=?,picture_url=? WHERE id='friend-a'").run(personalValues[1],personalValues[2],personalValues[3]);
 f.raw.prepare("INSERT INTO visit_stamp_paper_requests(id,card_id,friend_id,line_account_id,photo_url,stamps,submitted_friend_id) VALUES('paper-a',?,'friend-a','a',?,2,'friend-a')").run(cardId,personalValues[3]);
 f.raw.prepare("INSERT INTO visit_stamp_paper_photos(id,card_id,friend_id,line_account_id,object_key,content_type,size) VALUES('photo-a',?,'friend-a','a',?,'image/png',10)").run(cardId,personalValues[4]);
 const entry=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE card_id=? AND idempotency_key='six'").get(cardId) as {id:string};
 f.raw.prepare(`INSERT INTO visit_stamp_qr_codes(id,card_id,line_account_id,kind,token,issued_by,issued_at,card_version,base_count,status,consumed_friend_id,consumed_at,consumed_entry_id,request_id,session_id,generation)
 VALUES('qr-a',?,'a','storefront','token-a','staff',datetime('now'),1,1,'used','friend-a',datetime('now'),?,'request-a','session-a',1)`).run(cardId,entry.id);
}
function expectRemovedIdentity(){
 expect(f.raw.prepare("SELECT * FROM friends WHERE id='friend-a' OR line_user_id='U-a'").all()).toEqual([]);
 const tables=f.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'visit_stamp_*' ORDER BY name").all() as {name:string}[];
 for(const {name} of tables){
  const rows=f.raw.prepare('SELECT * FROM '+name).all() as Record<string,unknown>[];
  for(const value of personalValues)expect(JSON.stringify(rows),name).not.toContain(value);
  for(const row of rows){
   // 監査台帳の内部IDと、元の押印を訂正するための内部IDのみ保持する。
   const {friend_id,erased_friend_ids_json,...rest}=row;
   expect(JSON.stringify(rest),name).not.toContain('friend-a');
   if(!['visit_stamp_entries','visit_stamp_redemptions'].includes(name))expect(friend_id,name).not.toBe('friend-a');
   if(name!=='visit_stamp_series_members')expect(JSON.stringify(erased_friend_ids_json??''),name).not.toContain('friend-a');
  }
 }
 for(const table of ['visit_stamp_entries','visit_stamp_redemptions']){
  expect(f.raw.prepare(`SELECT COUNT(*) n FROM ${table} WHERE friend_id='friend-a'`).get()).not.toEqual({n:0});
  expect(f.raw.prepare(`SELECT f.id FROM ${table} r JOIN friends f ON f.id=r.friend_id WHERE r.friend_id='friend-a'`).all()).toEqual([]);
 }
 expect(f.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
}
it.each([false,true])('同じ財布を持つBに残高を合算せずAを削除できる（別カードの付替あり=%s）',async(mixed)=>{
 const overlap=await legacyCardWithMember();
 addRemainingWallet(overlap);
 const before=storedWallet(overlap,'friend-b');
 const other=mixed?await legacyCardWithMember():null;
 const otherBefore=other?storedWallet(other,'friend-a'):null;
 seedDeletionPhoto(overlap);
 const retainedTables=['visit_stamp_entries','visit_stamp_redemptions'];
 const retained=retainedTables.map(table=>f.raw.prepare(`SELECT * FROM ${table} WHERE friend_id='friend-a' ORDER BY id`).all());
 const images={delete:vi.fn(async()=>{})};
 await expect(remove('a',images)).resolves.toEqual({deleted:true,replayed:false});
 expect(images.delete).toHaveBeenCalledWith([personalValues[4]]);
 expect(retainedTables.map(table=>f.raw.prepare(`SELECT * FROM ${table} WHERE friend_id='friend-a' ORDER BY id`).all())).toEqual(retained);
 expect(storedWallet(overlap,'friend-b')).toEqual(before);
 expect(storedWallet(overlap,'friend-a')).toBeUndefined();
 if(other){
  expect(storedWallet(other,'friend-a')).toBeUndefined();
  expect(storedWallet(other,'friend-b')).toEqual({...otherBefore,friend_id:'friend-b',version:Number(otherBefore!.version)+1});
 }
 expectRemovedIdentity();
});
it.each(['added','removed','updated'] as const)('確定前にBの財布が変化したら削除全体を再試行する（%s）',async(change)=>{
 const c=await legacyCardWithMember();
 if(change!=='added')addRemainingWallet(c);
 const before=storedWallet(c,'friend-a');
 seedDeletionPhoto(c);
 let changed=false;
 const images={delete:vi.fn(async()=>{
  if(changed)return;
  changed=true;
  if(change==='added')addRemainingWallet(c);
  else if(change==='removed')f.raw.prepare("DELETE FROM visit_stamp_wallets WHERE card_id=? AND friend_id='friend-b'").run(c);
  else f.raw.prepare("UPDATE visit_stamp_wallets SET balance=balance+1,version=version+1 WHERE card_id=? AND friend_id='friend-b'").run(c);
 })};
 await expect(remove('a',images)).rejects.toMatchObject({status:503,code:'deletion_retry_required'});
 expect(changed).toBe(true);
 expect(storedWallet(c,'friend-a')).toEqual(before);
 expect(f.raw.prepare("SELECT id FROM friends WHERE id='friend-a'").get()).toEqual({id:'friend-a'});
 expect(f.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
 const remaining=storedWallet(c,'friend-b');
 await expect(remove('a',images)).resolves.toEqual({deleted:true,replayed:false});
 expect(storedWallet(c,'friend-a')).toBeUndefined();
 expect(storedWallet(c,'friend-b')).toEqual(remaining??{...before,friend_id:'friend-b',version:Number(before!.version)+1});
 expectRemovedIdentity();
});

const deletedCorrection={status:409,message:'個人情報を削除した方の押印のため、取り消せません'};
function entryId(cardId:string,key:string){
 return (f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE card_id=? AND idempotency_key=?').get(cardId,key) as {id:string}).id;
}
function stampTablesSnapshot(){
 const tables=f.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'visit_stamp_*' ORDER BY name").all() as {name:string}[];
 return JSON.stringify(tables.map(({name})=>[name,f.raw.prepare('SELECT rowid,* FROM '+name+' ORDER BY rowid').all()]));
}
it('重複で消した旧財布の押印・使用取消は断り、付け替えた旧財布の訂正は従来どおり行う',async()=>{
 await setStampPin(f.db,'a','staff','1234');
 const {reverseStampEntry}=await import('./visit-stamps.js');
 const makeCard=async()=>{
  const c=await card('balance');await award(c.id);
  await grantStamps(f.db,{cardId:c.id,friendId:'friend-a',accountId:'a',count:5,kind:'manual',reason:'来店',actorId:'staff',requestId:'extra-five'});
  const offer=await offerStampReward(f.db,c.id,'friend-a','a','five','used-five');
  await useStampReward(f.db,offer.id,'friend-a','a','staff','1234');
  await saveStampCard(f.db,tenant,{name:'共通カード',active:true,accountIds:['a','b'],expectedVersion:c.version,settings:s,rewardRule:'milestone'},c.id);
  return {cardId:c.id,award:entryId(c.id,'six'),redeem:entryId(c.id,'redeem:'+offer.id)};
 };
 const discarded=await makeCard(),moved=await makeCard();
 addRemainingWallet(discarded.cardId);
 await remove('a');
 const afterDeletion=stampTablesSnapshot();
 await expect(remove('a')).resolves.toEqual({deleted:true,replayed:true});
 expect(stampTablesSnapshot()).toBe(afterDeletion);
 await expect(reverseStampEntry(f.db,discarded.award,tenant,'staff','押印の取消')).rejects.toMatchObject(deletedCorrection);
 await expect(reverseStampEntry(f.db,discarded.redeem,tenant,'staff','使用の取消')).rejects.toMatchObject(deletedCorrection);
 expect(stampTablesSnapshot()).toBe(afterDeletion);
 expect(storedWallet(moved.cardId,'friend-b')?.balance).toBe(10);
 await reverseStampEntry(f.db,moved.award,tenant,'staff','押印の取消');
 expect(storedWallet(moved.cardId,'friend-b')?.balance).toBe(4);
 await reverseStampEntry(f.db,moved.redeem,tenant,'staff','使用の取消');
 expect(storedWallet(moved.cardId,'friend-b')?.balance).toBe(9);
 expect(storedWallet(discarded.cardId,'friend-b')?.balance).toBe(7);
 expect(f.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

it('重複で消した旧財布からは復元も追加引継もできず、付け替えたカードの訂正は再開できる',async()=>{
 await setStampPin(f.db,'a','staff','1234');
 const {reverseStampEntry}=await import('./visit-stamps.js');
 const {restoreMilestoneEntry}=await import('./visit-stamp-corrections.js');
 const {transferLegacyStampCorrection}=await import('./visit-stamp-legacy-extra.js');
 const makeCard=async()=>{
  const c=await card('balance');
  await grantStamps(f.db,{cardId:c.id,friendId:'friend-a',accountId:'a',count:23,kind:'manual',reason:'来店',actorId:'staff',requestId:'old-23'});
  await grantStamps(f.db,{cardId:c.id,friendId:'friend-a',accountId:'a',count:2,kind:'manual',reason:'来店',actorId:'staff',requestId:'old-two'});
  await saveStampCard(f.db,tenant,{name:'共通カード',active:true,accountIds:['a','b'],expectedVersion:c.version,settings:s,rewardRule:'milestone'},c.id);
  const goal=await offerStampReward(f.db,c.id,'friend-a','a','goal','goal-used');
  await useStampReward(f.db,goal.id,'friend-a','a','staff','1234');
  await stampWallet(f.db,c.id,'friend-a','a');
  const source=entryId(c.id,'old-two'),redeem=entryId(c.id,'redeem:'+goal.id);
  await reverseStampEntry(f.db,source,tenant,'staff','先に押印を取消');
  await reverseStampEntry(f.db,redeem,tenant,'staff','先に使用を取消');
  const inverse=entryId(c.id,'reverse:'+source),refund=entryId(c.id,'reverse:'+redeem);
  return {cardId:c.id,inverse,refund,progress:(await stampWallet(f.db,c.id,'friend-a','a')).progress!};
 };
 const discarded=await makeCard(),moved=await makeCard();
 addRemainingWallet(discarded.cardId);
 await remove('a');
 const snapshot=stampTablesSnapshot();
 const transfer=(c:typeof discarded)=>transferLegacyStampCorrection(f.db,{cardId:c.cardId,friendId:'friend-b',accountId:'b',refundEntryId:c.refund,count:1,reason:'訂正分の引継',actorId:'staff'});
 await expect(restoreMilestoneEntry(f.db,discarded.inverse)).rejects.toMatchObject(deletedCorrection);
 await expect(transfer(discarded)).rejects.toMatchObject(deletedCorrection);
 expect(stampTablesSnapshot()).toBe(snapshot);
 const restored=await restoreMilestoneEntry(f.db,moved.inverse);
 expect(restored?.status).toBe('completed');
 expect((await stampWallet(f.db,moved.cardId,'friend-b','b')).progress).toBe(moved.progress+2);
 expect((await transfer(moved)).progress).toBe(moved.progress+3);
 expect(storedWallet(discarded.cardId,'friend-b')?.balance).toBe(7);
 expect(f.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

it('文字列配列で保存された以前の削除記録でも履歴と旧押印の訂正を読める',async()=>{
 const c=await legacyCardWithMember();
 const source=entryId(c,'six');
 await remove('a');
 f.raw.prepare('UPDATE visit_stamp_series_members SET erased_friend_ids_json=? WHERE series_id=?').run(JSON.stringify(['friend-a']),c);
 const {stampEntries,reverseStampEntry}=await import('./visit-stamps.js');
 expect((await stampEntries(f.db,c,'friend-b','b','friend-b')).map(e=>e.id)).toContain(source);
 await reverseStampEntry(f.db,source,tenant,'staff','旧形式の押印を訂正');
 expect(storedWallet(c,'friend-b')?.balance).toBe(4);
 expect(f.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

it('別の残存店舗へ再度付け替える際に財布を削除したら、以前の削除済み友だちの押印も訂正できなくなる',async()=>{
 f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('c','試験店c','c','fixture','fixture',?)").run(tenant);
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id,user_id) VALUES('friend-c','U-c','c','user')");
 const c=await saveStampCard(f.db,tenant,{name:'3店舗共通',active:true,accountIds:['a','b','c'],expectedVersion:0,settings:s});
 await award(c.id);
 await saveStampCard(f.db,tenant,{name:'3店舗共通',active:true,accountIds:['a','b','c'],expectedVersion:c.version,settings:s,rewardRule:'milestone'},c.id);
 const source=entryId(c.id,'six');
 await remove('a');
 expect(storedWallet(c.id,'friend-b')?.balance).toBe(10);
 f.raw.prepare("INSERT INTO visit_stamp_wallets(card_id,friend_id,version,balance,earned_total,visit_count,expires_at) VALUES(?,'friend-c',8,3,4,1,'2030-01-01T00:00:00Z')").run(c.id);
 const remaining=storedWallet(c.id,'friend-c');
 await remove('b');
 expect(storedWallet(c.id,'friend-c')).toEqual(remaining);
 const snapshot=stampTablesSnapshot();
 const {reverseStampEntry}=await import('./visit-stamps.js');
 await expect(reverseStampEntry(f.db,source,tenant,'staff','以前の押印の取消')).rejects.toMatchObject(deletedCorrection);
 expect(stampTablesSnapshot()).toBe(snapshot);
 expect(f.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

it.each(['reverse','restore'] as const)('受理済みの%sを一部適用して削除した後も、重複財布を変更せず最後まで完了する',async(kind)=>{
 const {reverseStampEntry}=await import('./visit-stamps.js');
 const {restoreMilestoneEntry}=await import('./visit-stamp-corrections.js');
 const {stampOwnedOperation}=await import('./visit-stamp-history.js');
 const {applyAwardChunk}=await import('./visit-stamp-awards.js');
 type Operation=import('./visit-stamp-awards.js').AwardOperation;
 const base={...s,receiptBonus:0,firstVisitBonus:0};
 const target=await saveStampCard(f.db,tenant,{name:'旧財布',active:true,accountIds:['a','b'],expectedVersion:0,settings:base});
 let next=target.id;
 for(let i=0;i<3;i++){
  const tier=await saveStampCard(f.db,tenant,{name:'1マスのカード'+i,active:true,accountIds:['a','b'],expectedVersion:0,rewardRule:'milestone',
   settings:{...base,slotCount:1,rewards:[{id:'one',name:'1個',stamps:1}],completion:'next_card',nextCardId:next,upgradeAfterGoals:100}});
  next=tier.id;
 }
 const root=next;
 const input={cardId:root,friendId:'friend-a',accountId:'a',count:305,kind:'manual' as const,reason:'来店の押印',actorId:'staff',requestId:'multi-allocation'};
 const finish=async(key:string)=>{
  let op=f.raw.prepare('SELECT * FROM visit_stamp_award_operations WHERE operation_key=?').get(key) as Operation;
  for(let i=0;i<100&&op.status==='pending';i++)op=await applyAwardChunk(f.db,op);
  expect(op.status).toBe('completed');return op;
 };
 await expect(grantStamps(f.db,input)).rejects.toMatchObject({status:409,code:'operation_pending'});
 await finish(input.requestId);
 expect(storedWallet(target.id,'friend-a')?.balance).toBe(5);
 const source=entryId(root,input.requestId),reverseKey='reverse:'+source;
 await expect(reverseStampEntry(f.db,source,tenant,'staff','大量押印の取消')).rejects.toMatchObject({status:409,code:'operation_pending'});
 let key=reverseKey;
 if(kind==='restore'){
  await finish(reverseKey);
  const inverse=entryId(root,reverseKey);
  expect(storedWallet(target.id,'friend-a')?.balance).toBe(0);
  await expect(restoreMilestoneEntry(f.db,inverse)).rejects.toMatchObject({status:409,code:'operation_pending'});
  key='restore:'+inverse;
 }
 const accepted=f.raw.prepare('SELECT id,status,applied_delta,total_delta FROM visit_stamp_award_operations WHERE operation_key=?').get(key) as {id:string;status:string;applied_delta:number;total_delta:number};
 expect(accepted.status).toBe('pending');expect(Math.abs(accepted.applied_delta)).toBeGreaterThan(0);expect(Math.abs(accepted.applied_delta)).toBeLessThan(Math.abs(accepted.total_delta));
 addRemainingWallet(target.id);
 const before=storedWallet(target.id,'friend-b');
 await remove('a');
 expect(storedWallet(target.id,'friend-a')).toBeUndefined();
 let result=await stampOwnedOperation(f.db,root,'friend-b','b',accepted.id,true);
 for(let i=0;i<100&&result.status==='pending';i++)result=await stampOwnedOperation(f.db,root,'friend-b','b',accepted.id,true);
 expect(result).toMatchObject({status:'completed',applied:accepted.total_delta,total:accepted.total_delta});
 expect(storedWallet(target.id,'friend-b')).toEqual(before);
 expect(f.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:kind==='reverse'?0:300});
 const ignored=f.raw.prepare("SELECT a.delta,a.source_delta,e.delta ledger_delta FROM visit_stamp_issue_allocations a JOIN visit_stamp_entries e ON e.id=a.entry_id WHERE a.operation_id=? AND a.legacy_member_id IS NOT NULL").all(accepted.id);
 expect(ignored).toEqual([{delta:0,source_delta:kind==='reverse'?-5:5,ledger_delta:0}]);
 const snapshot=stampTablesSnapshot();
 expect(await stampOwnedOperation(f.db,root,'friend-b','b',accepted.id,true)).toEqual(result);
 expect(stampTablesSnapshot()).toBe(snapshot);
 expect(f.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
},60000);
