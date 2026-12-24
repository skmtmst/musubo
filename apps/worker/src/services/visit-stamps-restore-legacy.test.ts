import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {VisitStampSettings} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {grantStamps,offerStampReward,reconcileStampVisit,reverseStampEntry,saveStampCard,setStampPin,stampWallet,useStampReward} from './visit-stamps.js';
import {restoreMilestoneEntry} from './visit-stamp-corrections.js';

const tenant='00000000-0000-4000-8000-000000000001';
const settings:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10,firstVisitBonus:2,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'goal',name:'特典',stamps:20}]};
let f:SqliteD1,card:string;
beforeEach(async()=>{
 vi.stubGlobal('fetch',vi.fn(()=>{throw new Error('external access forbidden');}));
 f=createTestD1({foreignKeys:true});
 f.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験','fixture','fake','fake','${tenant}'),('other','別の店','fixture-o','fake','fake','${tenant}');
 INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop'),('friend2','U-friend2','shop'),('friend-o','U-friend-o','other');
 INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fake','${tenant}');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','試験'),('org-o','other','別の店');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','試験','STORE','shop'),('store-o','org-o','別の店','OTHER','other');
 INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES
 ('visit-1','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend'),
 ('visit-2','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend2'),
 ('visit-o','store-o','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend-o');`);
 card=(await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings})).id;
 await setStampPin(f.db,'shop','staff','1234');
});
afterEach(()=>{f.raw.close();vi.unstubAllGlobals();});

const setVisit=async(status:'visited'|'confirmed',id='visit-1')=>{f.raw.prepare('UPDATE rt_reservations SET status=?,customer_version=customer_version+1 WHERE id=?').run(status,id);await reconcileStampVisit(f.db,'restaurant',id);};
const legacyBalance=(friend='friend')=>(f.raw.prepare('SELECT balance FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').get(card,friend) as {balance:number}).balance;
const count=(kind:string,visit='visit-1')=>(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_entries WHERE visit_key=? AND kind=?').get('restaurant:'+visit,kind) as {n:number}).n;
async function publishMilestone(){
 const row=f.raw.prepare('SELECT version FROM visit_stamp_cards WHERE id=?').get(card) as {version:number};
 await saveStampCard(f.db,tenant,{name:'案Aカード',active:true,accountIds:['shop'],expectedVersion:row.version,settings,rewardRule:'milestone'},card);
}
/** 旧カードで来店3個→取消まで済ませ、案Aを公開する。 */
async function cancelledThenPublished(){
 await reconcileStampVisit(f.db,'restaurant','visit-1');expect(legacyBalance()).toBe(3);
 await setVisit('confirmed');expect(legacyBalance()).toBe(0);
 await publishMilestone();
}

it('案Aの公開後に戻すと旧カードへ3個が戻り、もう一度確かめても2重に戻らない',async()=>{
 await cancelledThenPublished();
 await setVisit('visited');
 expect(legacyBalance()).toBe(3);expect(count('restore')).toBe(1);
 await reconcileStampVisit(f.db,'restaurant','visit-1');await reconcileStampVisit(f.db,'restaurant','visit-1');
 expect(legacyBalance()).toBe(3);expect(count('restore')).toBe(1);
 const restore=f.raw.prepare("SELECT card_id,friend_id,line_account_id,delta FROM visit_stamp_entries WHERE kind='restore'").get();
 expect(restore).toEqual({card_id:card,friend_id:'friend',line_account_id:'shop',delta:3});
});

it('取消→戻し→取消→戻しを往復しても、旧カードの合計と記録の数が合う',async()=>{
 await cancelledThenPublished();
 await setVisit('visited');expect(legacyBalance()).toBe(3);
 await setVisit('confirmed');expect(legacyBalance()).toBe(0);
 await setVisit('visited');expect(legacyBalance()).toBe(3);
 expect({visit:count('visit'),reverse:count('reverse'),restore:count('restore')}).toEqual({visit:1,reverse:2,restore:2});
 const sum=(f.raw.prepare('SELECT SUM(delta) n FROM visit_stamp_entries WHERE card_id=? AND friend_id=?').get(card,'friend') as {n:number}).n;
 expect(sum).toBe(legacyBalance());
});

it('戻す前に旧カードの期限が切れていても、取消と同じく台帳へ1回だけ戻す',async()=>{
 await cancelledThenPublished();
 f.raw.prepare("UPDATE visit_stamp_wallets SET expires_at='2000-01-01T00:00:00Z' WHERE card_id=? AND friend_id='friend'").run(card);
 await setVisit('visited');await reconcileStampVisit(f.db,'restaurant','visit-1');
 expect(count('restore')).toBe(1);
 const restore=f.raw.prepare("SELECT delta FROM visit_stamp_entries WHERE kind='restore'").get();expect(restore).toEqual({delta:3});
 // 取消の側も期限を見ずに台帳へ書く（対になる決まり）。
 await setVisit('confirmed');expect(count('reverse')).toBe(2);
});

/** 旧カードでゴールの特典を使い、旧カードを閉じて残りを案Aへ引き継ぐ。 */
async function closeAndTransfer(request='close-legacy'){
 await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:20,reason:'ゴール用',actorId:'staff',requestId:'goal-'+request,kind:'manual'});
 const offer=await offerStampReward(f.db,card,'friend','shop','goal',request);await useStampReward(f.db,offer.id,'friend','shop','staff','1234');
 const wallet=await stampWallet(f.db,card,'friend','shop');expect(wallet.rewardRule).toBe('milestone');
 return wallet;
}
/** 案Aの財布は進みを必ず持つ。無ければここで落とす（数の比べを undefined で通さない）。 */
const progressOf=(wallet:{progress?:number}):number=>{expect(wallet.progress).toBeTypeOf('number');return wallet.progress as number;};
const progress=async()=>progressOf(await stampWallet(f.db,card,'friend','shop'));
const redemptions=()=>(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_redemptions').get() as {n:number}).n;

it('閉じる前に取り消した来店を引継の後に戻すと、取り消していなければ引き継いでいた3個を案Aへ1回だけ届ける',async()=>{
 await cancelledThenPublished();
 const before=await closeAndTransfer(),used=redemptions();
 await setVisit('visited');await reconcileStampVisit(f.db,'restaurant','visit-1');
 const after=await stampWallet(f.db,card,'friend','shop');
 expect(count('restore')).toBe(1);
 expect(after.progress).toBe(progressOf(before)+3);
 expect(after.legacyCorrectionBalance??0).toBe(before.legacyCorrectionBalance??0);
 // 戻しで特典やボーナスは増えない（来店の記録は1件・特典の使用は同じ数）。
 expect(count('visit')).toBe(1);expect(redemptions()).toBe(used);
 await reconcileStampVisit(f.db,'restaurant','visit-1');expect(await progress()).toBe(after.progress);expect(count('restore')).toBe(1);
});

it('取り消していなければと同じ数：最初から取り消さなかった人と、閉じる前に取り消して戻した人の案Aの進みがそろう',async()=>{
 // 取り消さなかった人の進み
 await reconcileStampVisit(f.db,'restaurant','visit-1');await publishMilestone();
 const kept=progressOf(await closeAndTransfer());
 f.raw.close();
 f=createTestD1({foreignKeys:true});
 // 同じ準備をもう一度（取り消してから戻す人）
 f.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験','fixture','fake','fake','${tenant}');
 INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop');
 INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fake','${tenant}');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','試験');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','試験','STORE','shop');
 INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES('visit-1','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend');`);
 card=(await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings})).id;
 await setStampPin(f.db,'shop','staff','1234');
 await cancelledThenPublished();await closeAndTransfer();
 await setVisit('visited');
 expect(await progress()).toBe(kept);
});

it('公開→引継→取消→戻しは、取消で案Aから減らした3個を戻す',async()=>{
 await reconcileStampVisit(f.db,'restaurant','visit-1');await publishMilestone();
 const start=progressOf(await closeAndTransfer());
 await setVisit('confirmed');expect(await progress()).toBe(start-3);
 await setVisit('visited');expect(await progress()).toBe(start);
 expect({reverse:count('reverse'),restore:count('restore')}).toEqual({reverse:1,restore:1});
});

it('閉じる前の取消→引継→戻し→取消→戻しの往復でも、案Aの進みは戻した時だけ3個多い',async()=>{
 await cancelledThenPublished();
 const start=progressOf(await closeAndTransfer());
 await setVisit('visited');expect(await progress()).toBe(start+3);
 await setVisit('confirmed');expect(await progress()).toBe(start);
 await setVisit('visited');expect(await progress()).toBe(start+3);
 expect({reverse:count('reverse'),restore:count('restore')}).toEqual({reverse:2,restore:2});
});

it('期限切れで閉じた旧カードは、閉じる前の取消を戻しても案Aへ届けない（取り消していなくても消えていた分）',async()=>{
 await cancelledThenPublished();
 f.raw.prepare("UPDATE visit_stamp_wallets SET expires_at='2000-01-01T00:00:00Z' WHERE card_id=? AND friend_id='friend'").run(card);
 await stampWallet(f.db,card,'friend','shop');
 const closed=f.raw.prepare('SELECT legacy_closed_at FROM visit_stamp_series_members WHERE friend_id=? AND legacy_closed_at IS NOT NULL').get('friend');
 expect(closed).toBeTruthy();
 const start=await progress();
 await setVisit('visited');await reconcileStampVisit(f.db,'restaurant','visit-1');
 expect(count('restore')).toBe(1);expect(await progress()).toBe(start);
});

it('同じ来店の戻しを同時に2つ処理しても、戻すのは1回だけ',async()=>{
 await cancelledThenPublished();
 const start=progressOf(await closeAndTransfer());
 f.raw.prepare("UPDATE rt_reservations SET status='visited',customer_version=customer_version+1 WHERE id='visit-1'").run();
 await Promise.allSettled([reconcileStampVisit(f.db,'restaurant','visit-1'),reconcileStampVisit(f.db,'restaurant','visit-1')]);
 await reconcileStampVisit(f.db,'restaurant','visit-1');
 expect(count('restore')).toBe(1);expect(await progress()).toBe(start+3);
});

it('旧カードが閉じたが最初の引継が終わっていない時は、旧カードの台帳へ戻す',async()=>{
 await cancelledThenPublished();
 await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:20,reason:'ゴール用',actorId:'staff',requestId:'goal-20',kind:'manual'});
 const offer=await offerStampReward(f.db,card,'friend','shop','goal','close-legacy');await useStampReward(f.db,offer.id,'friend','shop','staff','1234');
 f.raw.prepare("UPDATE visit_stamp_award_operations SET status='pending' WHERE operation_key=?").run('@legacy-transfer:'+card);
 const balance=legacyBalance();
 // 取消の側（引継の調整なしで旧カードへ書く）と対になり、旧カードの台帳へ1回だけ戻す。
 await setVisit('visited');await reconcileStampVisit(f.db,'restaurant','visit-1');
 expect(count('restore')).toBe(1);expect(legacyBalance()).toBe(balance+3);
});

it('別のお客さま・別の店の来店には混ざらない',async()=>{
 const otherCard=(await saveStampCard(f.db,tenant,{name:'別の店のカード',active:true,accountIds:['other'],expectedVersion:0,settings})).id;
 await reconcileStampVisit(f.db,'restaurant','visit-2');await reconcileStampVisit(f.db,'restaurant','visit-o');
 await cancelledThenPublished();
 await setVisit('visited');
 expect(legacyBalance('friend')).toBe(3);expect(legacyBalance('friend2')).toBe(3);
 expect(f.raw.prepare('SELECT balance FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').get(otherCard,'friend-o')).toEqual({balance:3});
 expect({friend2:count('restore','visit-2'),other:count('restore','visit-o')}).toEqual({friend2:0,other:0});
 expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='restore' AND friend_id<>'friend'").get()).toEqual({n:0});
});

it('旧カードの来店の取消だと確かめられない戻しは、書かずに理由つきで止める（印だけ消えない）',async()=>{
 await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:4,reason:'手入力',actorId:'staff',requestId:'manual-4',kind:'manual'});
 const manual=(f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='manual-4'").get() as {id:string}).id;
 await reverseStampEntry(f.db,manual,tenant,'staff','手入力の取消');
 const inverse=(f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(manual) as {id:string}).id;
 await publishMilestone();
 const entries=f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_entries').get();
 await expect(restoreMilestoneEntry(f.db,inverse)).rejects.toMatchObject({status:409,code:'restore_source_unknown'});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_entries').get()).toEqual(entries);
});

const cancelReverse=()=>(f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE kind='reverse' AND visit_key='restaurant:visit-1' ORDER BY rowid DESC LIMIT 1").get() as {id:string}).id;

it('戻し済みの取消を直接もう一度戻しても、記録も残りも増えない',async()=>{
 await cancelledThenPublished();await setVisit('visited');
 await restoreMilestoneEntry(f.db,cancelReverse());await restoreMilestoneEntry(f.db,cancelReverse());
 expect(count('restore')).toBe(1);expect(legacyBalance()).toBe(3);
});

it('来店の状態が書く時点で変わっていれば（来店の版の確認が通らなければ）、書かずに止める',async()=>{
 await cancelledThenPublished();
 const entries=f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_entries').get();
 await expect(restoreMilestoneEntry(f.db,cancelReverse(),{sql:'0=1',args:[]})).rejects.toMatchObject({status:409});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_entries').get()).toEqual(entries);expect(legacyBalance()).toBe(0);
});

it('個人情報を削除した方の旧カードの取消は戻さない（読んだ後・書く直前に削除されても書かない）',async()=>{
 await cancelledThenPublished();
 const erase=()=>f.raw.prepare('UPDATE visit_stamp_series_members SET erased_friend_ids_json=? WHERE series_id=?').run(JSON.stringify([{friendId:'friend',discardedCardIds:[card]}]),card);
 const entries=f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_entries').get();
 const batch=f.db.batch.bind(f.db);let erased=false;
 f.db.batch=(async(statements:D1PreparedStatement[])=>{if(!erased&&statements.some(st=>((st as unknown as {sql?:string}).sql??'').includes("'来店記録の再確認'"))){erased=true;erase();}return batch(statements);}) as typeof f.db.batch;
 await expect(restoreMilestoneEntry(f.db,cancelReverse())).rejects.toMatchObject({status:409});
 expect(erased).toBe(true);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_entries').get()).toEqual(entries);
 f.db.batch=batch;
 await expect(restoreMilestoneEntry(f.db,cancelReverse())).rejects.toMatchObject({status:409,message:'個人情報を削除した方の押印のため、取り消せません'});
});
