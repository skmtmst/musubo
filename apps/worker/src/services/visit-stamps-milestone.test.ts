import {afterEach,beforeEach,expect,it} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import type {VisitStampCardInput,VisitStampSettings,VisitStampWallet,VisitStampIssuedCard,VisitStampRewardGroup} from '@line-crm/shared';
import {saveStampCard,stampWallet,grantStamps,offerStampReward,useStampReward,setStampPin,reverseStampEntry,inspectStampWallet} from './visit-stamps.js';
const tenant='00000000-0000-4000-8000-000000000001';
const settings:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[5,10,15,20].map(stamps=>({id:'reward-'+stamps,name:stamps+'個の特典',stamps}))};
interface PaperWallet extends VisitStampWallet {issuedCardId:string;progress:number;slotCount:number;ordinal:number;rewardGroups:VisitStampRewardGroup[];previousCards:VisitStampIssuedCard[]}
let fixture:SqliteD1,cardId:string;
beforeEach(async()=>{
 fixture=createTestD1({foreignKeys:true});fixture.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験店','fixture','fixture','fixture',?)").run(tenant);
 fixture.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','fixture-friend','shop'),('second','fixture-second','shop');");
 fixture.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(tenant);
 cardId=(await saveStampCard(fixture.db,tenant,{name:'紙と同じカード',active:true,accountIds:['shop'],expectedVersion:0,settings,rewardRule:'milestone'} as VisitStampCardInput)).id;
 await setStampPin(fixture.db,'shop','staff','1234');
});
afterEach(()=>fixture.raw.close());
const wallet=()=>stampWallet(fixture.db,cardId,'friend','shop') as Promise<PaperWallet>;
const grant=(key:string,count:number)=>grantStamps(fixture.db,{cardId,friendId:'friend',accountId:'shop',count,requestId:key,kind:'manual',reason:'店員の押印',actorId:'staff'});
const group=(w:{rewardGroups:VisitStampRewardGroup[]},n:number)=>w.rewardGroups.find(g=>g.stamps===n)?.status;
async function use(n:number,key:string){const w=await wallet();const offer=await offerStampReward(fixture.db,cardId,'friend','shop','reward-'+n,key,w.issuedCardId);await useStampReward(fixture.db,offer.id,'friend','shop','staff','1234');return offer;}
it('20マスの表: 5→使用しても5→15→20、各マスはそれぞれ1回',async()=>{
 await grant('five',5);let w=await wallet();expect(w.progress).toBe(5);expect(group(w,5)).toBe('available');
 await use(5,'use-five');w=await wallet();expect(w.progress).toBe(5);expect(w.balance).toBe(5);expect(group(w,5)).toBe('used');
 await grant('ten',10);w=await wallet();expect(w.progress).toBe(15);expect([group(w,10),group(w,15)]).toEqual(['available','available']);
 await grant('last-five',5);w=await wallet();expect(w.progress).toBe(20);expect([group(w,10),group(w,15),group(w,20)]).toEqual(['available','available','available']);
 expect(fixture.raw.prepare("SELECT delta FROM visit_stamp_entries WHERE kind='redeem'").all()).toEqual([{delta:0}]);
});
it('最後の特典を使うと2枚目0個、1枚目の未使用権は残る',async()=>{
 await grant('full',20);const first=(await wallet()).issuedCardId;await use(5,'five');await use(20,'goal');const w=await wallet();
 expect(w.issuedCardId).not.toBe(first);expect(w.ordinal).toBe(2);expect(w.progress).toBe(0);
 const previous=w.previousCards.find(c=>c.issuedCardId===first)!;expect([group(previous,10),group(previous,15)]).toEqual(['available','available']);
});
it('最後の特典を使わなくても次の来店の押印で2枚目へ進む',async()=>{
 await grant('full',20);const first=(await wallet()).issuedCardId;await grant('next',1);const w=await wallet();expect(w.progress).toBe(1);expect(w.ordinal).toBe(2);
 expect(group(w.previousCards.find(c=>c.issuedCardId===first)!,20)).toBe('available');
});
it('19個から3個は1枚目20・2枚目2、押印の台帳は1件',async()=>{
 await grant('nineteen',19);const first=(await wallet()).issuedCardId;await grant('three',3);const w=await wallet();expect(w.progress).toBe(2);expect(w.ordinal).toBe(2);
 expect(w.previousCards.find(c=>c.issuedCardId===first)?.progress).toBe(20);
 expect(fixture.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE idempotency_key='three'").get()).toEqual({n:1});
});
it('同じ押印を並行・再送しても一度、内容の変更は拒否する',async()=>{
 await Promise.allSettled([grant('same',22),grant('same',22)]);await grant('same',22);expect((await wallet()).progress).toBe(2);expect((await wallet()).ordinal).toBe(2);
 await expect(grant('same',23)).rejects.toThrow();
});
it('同じマスの別特典は一つだけ使い、並行使用でも1件',async()=>{
 const current=await fixture.db.prepare('SELECT settings_json,version FROM visit_stamp_cards WHERE id=?').bind(cardId).first<{settings_json:string;version:number}>();
 const input={name:'選べるカード',active:true,accountIds:['shop'],expectedVersion:current!.version,settings:{...settings,rewards:[...settings.rewards,{id:'alternative',name:'別の5個の特典',stamps:5}]},rewardRule:'milestone'} as VisitStampCardInput;
 await saveStampCard(fixture.db,tenant,input,cardId);await grant('five',5);const w=await wallet();
 const first=await offerStampReward(fixture.db,cardId,'friend','shop','reward-5','first-choice',w.issuedCardId);
 const second=await offerStampReward(fixture.db,cardId,'friend','shop','alternative','second-choice',w.issuedCardId);
 await expect(useStampReward(fixture.db,first.id,'friend','shop','staff','1234')).rejects.toThrow();
 await Promise.allSettled([useStampReward(fixture.db,second.id,'friend','shop','staff','1234'),useStampReward(fixture.db,second.id,'friend','shop','staff','1234')]);
 expect((await wallet()).progress).toBe(5);expect(fixture.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_redemptions WHERE status='used'").get()).toEqual({n:1});
});
it('押印の取消だけでは使った特典を戻さず、使用取消だけではマス数を変えない',async()=>{
 await grant('ten',10);const offered=await use(5,'coffee');const redeem=fixture.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key=?").get('redeem:'+offered.id) as {id:string};
 await reverseStampEntry(fixture.db,redeem.id,tenant,'staff','使用を取り消す');expect((await wallet()).progress).toBe(10);expect(group(await wallet(),5)).toBe('available');
 await use(5,'again');const award=fixture.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='ten'").get() as {id:string};
 await reverseStampEntry(fixture.db,award.id,tenant,'staff','来店を取り消す');const w=await wallet();expect(w.progress).toBe(0);expect(group(w,5)).toBe('used');
});
it('複数枚の押印を取り消すと元のカードの配分だけ戻す',async()=>{
 await grant('nineteen',19);const first=(await wallet()).issuedCardId;await grant('three',3);const award=fixture.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='three'").get() as {id:string};
 await reverseStampEntry(fixture.db,award.id,tenant,'staff','押し間違い');const w=await wallet();expect(w.progress).toBe(0);expect(w.previousCards.find(c=>c.issuedCardId===first)?.progress).toBe(19);
 await expect(reverseStampEntry(fixture.db,award.id,tenant,'staff','再送')).rejects.toThrow();
});
it('受け取りボーナスは同じ種類で最初だけ、保存後も発行済みの設定は固定',async()=>{
 const first=await wallet();const row=await fixture.db.prepare('SELECT version FROM visit_stamp_cards WHERE id=?').bind(cardId).first<{version:number}>();
 await saveStampCard(fixture.db,tenant,{name:'新しい設定',active:true,accountIds:['shop'],expectedVersion:row!.version,settings:{...settings,slotCount:30,receiptBonus:4},rewardRule:'milestone'} as VisitStampCardInput,cardId);
 expect((await wallet()).slotCount).toBe(20);expect((await wallet()).issuedCardId).toBe(first.issuedCardId);
 await expect(grant('full',21)).resolves.toMatchObject({progress:1});expect((await wallet()).slotCount).toBe(30);expect((await wallet()).progress).toBe(1);
 const second=await stampWallet(fixture.db,cardId,'second','shop') as PaperWallet;expect(second.progress).toBe(4);
});
it('店と本人をまたぐ押印・特典使用は拒否する',async()=>{
 await expect(grantStamps(fixture.db,{cardId,friendId:'friend',accountId:'other-shop',count:5,requestId:'wrong',kind:'manual',reason:'誤った店',actorId:'staff'})).rejects.toThrow();
 await grant('five',5);const w=await wallet(),offer=await offerStampReward(fixture.db,cardId,'friend','shop','reward-5','offer',w.issuedCardId);
 await expect(offerStampReward(fixture.db,cardId,'second','shop','reward-5','another-person',w.issuedCardId)).rejects.toMatchObject({status:404});
 await expect(useStampReward(fixture.db,offer.id,'second','shop','staff','1234')).rejects.toThrow();expect((await wallet()).progress).toBe(5);
});
it('設定の保存は新しい版を作り、発行済みの版の設定を上書きしない',async()=>{
 const first=await fixture.db.prepare('SELECT * FROM visit_stamp_cards WHERE id=?').bind(cardId).first<{id:string;version:number;settings_json:string}>();
 const saved=await saveStampCard(fixture.db,tenant,{name:'新しい設定',active:true,settings:{...settings,slotCount:30},accountIds:['shop'],expectedVersion:first!.version,rewardRule:'milestone'},cardId);
 expect(saved.id).toBe(cardId);expect(saved.editionId).not.toBe(cardId);expect(saved.version).toBe(first!.version+1);
 const before=fixture.raw.prepare('SELECT settings_json,is_current FROM visit_stamp_cards WHERE id=?').get(cardId);expect(before).toEqual({settings_json:first!.settings_json,is_current:0});
});
it('旧財布の人は保存時の旧版で固定し、最初の読取で残高を新ルールへ移して受取ボーナスは重ねない',async()=>{
 const legacy=await saveStampCard(fixture.db,tenant,{name:'旧カード',active:true,settings,accountIds:['shop'],expectedVersion:0});
 await grantStamps(fixture.db,{cardId:legacy.id,friendId:'friend',accountId:'shop',count:19,requestId:'old-nineteen',kind:'manual',reason:'来店',actorId:'staff'});
 await saveStampCard(fixture.db,tenant,{name:'新しいカード',active:true,settings:{...settings,receiptBonus:4},accountIds:['shop'],expectedVersion:legacy.version,rewardRule:'milestone'},legacy.id);
 const frozen=fixture.raw.prepare('SELECT current_card_id,receipt_initialized,legacy_closed_at FROM visit_stamp_series_members WHERE series_id=?').get(legacy.id);
 expect(frozen).toEqual({current_card_id:legacy.id,receipt_initialized:1,legacy_closed_at:null});
 const moved=await stampWallet(fixture.db,legacy.id,'friend','shop') as PaperWallet;
 expect(moved.rewardRule).toBe('milestone');expect(moved.progress).toBe(19);expect(moved.balance).toBe(19);
 const fresh=await stampWallet(fixture.db,legacy.id,'second','shop') as PaperWallet;expect(fresh.progress).toBe(4);expect(fresh.slotCount).toBe(20);
});
it('旧カードでの使用後の残りは切替後の最初の読取で一度だけ引き継ぎ、移した日から期限を数える',async()=>{
 const legacy=await saveStampCard(fixture.db,tenant,{name:'旧カード',active:true,settings,accountIds:['shop'],expectedVersion:0});
 await grantStamps(fixture.db,{cardId:legacy.id,friendId:'friend',accountId:'shop',count:23,requestId:'old-23',kind:'manual',reason:'来店',actorId:'staff',at:'2026-01-01T00:00:00Z'});
 const offer=await offerStampReward(fixture.db,legacy.id,'friend','shop','reward-20','legacy-goal');await useStampReward(fixture.db,offer.id,'friend','shop','staff','1234');
 await saveStampCard(fixture.db,tenant,{name:'新しいカード',active:true,settings:{...settings,expiryBasis:'first_visit',expiryMonths:3,receiptBonus:4},accountIds:['shop'],expectedVersion:legacy.version,rewardRule:'milestone'},legacy.id);
 const w=await stampWallet(fixture.db,legacy.id,'friend','shop') as PaperWallet;expect(w.progress).toBe(3);expect(w.expiresAt).not.toBeNull();
 expect(Date.parse(w.expiresAt!)).toBeGreaterThan(Date.now()+80*86400000);expect((await stampWallet(fixture.db,legacy.id,'friend','shop')).balance).toBe(3);
 expect(fixture.raw.prepare('SELECT SUM(delta) n FROM visit_stamp_entries WHERE card_id<>? AND delta>0').get(cardId)).toEqual({n:23});
 const counts=fixture.raw.prepare('SELECT visit_count FROM visit_stamp_wallets WHERE card_id=?').get(w.editionId);expect(counts).toEqual({visit_count:0});
});
it.each([10000,30001])('%i個・1マスを分割して再開し、途中の権利と別の押印は使えない',async count=>{
 const c=await saveStampCard(fixture.db,tenant,{name:'1マス',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...settings,slotCount:1,rewards:[{id:'one',name:'1個の特典',stamps:1}]}});
 const prepare=fixture.db.prepare.bind(fixture.db);let maximumBinding=0;
 fixture.db.prepare=(sql:string)=>{const statement=prepare(sql),bind=statement.bind.bind(statement);statement.bind=(...args:unknown[])=>{for(const value of args)if(typeof value==='string'){if(value.length*3>maximumBinding){const bytes=new TextEncoder().encode(value).length;if(bytes>maximumBinding){maximumBinding=bytes;expect(maximumBinding).toBeLessThanOrEqual(2_000_000);}}}return bind(...args);};return statement;};
 const input={cardId:c.id,friendId:'friend',accountId:'shop',count,requestId:'many',kind:'manual' as const,reason:'紙の移行',actorId:'staff'};
 const largeGrant=async()=>{if(count<=10000)return grantStamps(fixture.db,input);const {currentStampIssueContext}=await import('./visit-stamp-issues.js');const {acceptStampAward}=await import('./visit-stamp-awards.js');const ctx=await currentStampIssueContext(fixture.db,c.id,'friend','shop');const result=await acceptStampAward(fixture.db,ctx,input);if(result.status==='pending')throw new Error('処理中');return result;};
 if(count>10000)await expect(grantStamps(fixture.db,input)).rejects.toThrow();
 await expect(largeGrant()).rejects.toThrow('処理中');await expect(stampWallet(fixture.db,c.id,'friend','shop')).rejects.toThrow('処理中');
 await expect(grantStamps(fixture.db,{...input,count:1,requestId:'different'})).rejects.toThrow('処理中');
 for(let i=0;i<2500;i++){try{await largeGrant();break;}catch(e){if(!(e instanceof Error)||!e.message.includes('処理中'))throw e;}}
 const w=await stampWallet(fixture.db,c.id,'friend','shop') as PaperWallet;expect(w.ordinal).toBe(count);expect(w.progress).toBe(1);
 expect(fixture.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:count});
 const source=fixture.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='many'").get() as {id:string};for(let i=0;i<2500;i++){try{await reverseStampEntry(fixture.db,source.id,tenant,'staff','元の大量押印の取消');break;}catch(e){if(!(e instanceof Error)||!e.message.includes('処理中'))throw e;}}expect(fixture.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:0});
 const inverse=fixture.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(source.id) as {id:string};const {restoreMilestoneEntry}=await import('./visit-stamp-corrections.js');
 for(let i=0;i<2500;i++){try{await restoreMilestoneEntry(fixture.db,inverse.id);break;}catch(e){if(!(e instanceof Error)||!e.message.includes('処理中'))throw e;}}
 expect(fixture.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:count});expect(fixture.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_issued_cards').get()).toEqual({n:count});expect(maximumBinding).toBeLessThanOrEqual(2_000_000);console.info('visit_stamp.large_restore.maximum_binding_bytes',maximumBinding);
},60000);
it('期限切れのカードの権利は失効し、次の押印は新しいカードへ入る',async()=>{
 await grant('five',5);const first=(await wallet()).issuedCardId;
 fixture.raw.prepare("UPDATE visit_stamp_issued_cards SET expires_at='2020-01-01T00:00:00Z' WHERE id=?").run(first);
 await expect(offerStampReward(fixture.db,cardId,'friend','shop','reward-5','expired',first)).rejects.toThrow();
 await grant('new',1);const w=await wallet();expect(w.issuedCardId).not.toBe(first);expect(w.progress).toBe(1);expect(w.ordinal).toBe(2);
 expect(w.previousCards.find(c=>c.issuedCardId===first)?.rewardGroups[0].status).toBe('expired');
});
it('異なる二つの来店が同時でも失われず、受け取りボーナスを繰り返さない',async()=>{
 await wallet();const inputs=['parallel-a','parallel-b'];
 const results=await Promise.allSettled(inputs.map(k=>grant(k,3)));
 for(let i=0;i<results.length;i++)if(results[i].status==='rejected')await grant(inputs[i],3);
 expect((await wallet()).progress).toBe(6);expect(fixture.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE idempotency_key='@receipt-bonus'").get()).toEqual({n:1});
});
async function restaurantVisit(){
 fixture.raw.exec(`INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','試験');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','試験','FIXTURE','shop');
 INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES('visit','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','fixture-friend');`);
}
it('自動押印も案Aへ一度だけ配分し、取消と再確認は元のカードへ戻す',async()=>{
 const {reconcileStampVisit}=await import('./visit-stamps.js');await restaurantVisit();
 await grant('nineteen',19);const first=(await wallet()).issuedCardId;
 await reconcileStampVisit(fixture.db,'restaurant','visit');expect((await wallet()).progress).toBe(20);
 await reconcileStampVisit(fixture.db,'restaurant','visit');expect((await wallet()).progress).toBe(20);
 fixture.raw.exec("UPDATE rt_reservations SET status='confirmed' WHERE id='visit'");await reconcileStampVisit(fixture.db,'restaurant','visit');expect((await wallet()).progress).toBe(19);
 fixture.raw.exec("UPDATE rt_reservations SET status='visited' WHERE id='visit'");await reconcileStampVisit(fixture.db,'restaurant','visit');const w=await wallet();expect(w.progress).toBe(20);expect(w.issuedCardId).toBe(first);
});
it('復元した押印が元カードに入りきらなければ余りを現在カードへ移す',async()=>{
 const {reconcileStampVisit}=await import('./visit-stamps.js');
 const row=fixture.raw.prepare('SELECT version FROM visit_stamp_cards WHERE id=?').get(cardId) as {version:number};
 await saveStampCard(fixture.db,tenant,{name:'15個',active:true,accountIds:['shop'],expectedVersion:row.version,settings:{...settings,firstVisitBonus:14},rewardRule:'milestone'},cardId);
 await restaurantVisit();await reconcileStampVisit(fixture.db,'restaurant','visit');const first=(await wallet()).issuedCardId;expect((await wallet()).progress).toBe(15);
 fixture.raw.exec("UPDATE rt_reservations SET status='confirmed' WHERE id='visit'");await reconcileStampVisit(fixture.db,'restaurant','visit');
 await grant('other-twenty',20);fixture.raw.exec("UPDATE rt_reservations SET status='visited' WHERE id='visit'");await reconcileStampVisit(fixture.db,'restaurant','visit');
 const w=await wallet();expect(w.progress).toBe(15);expect(w.previousCards.find(c=>c.issuedCardId===first)?.progress).toBe(20);
 const links=fixture.raw.prepare("SELECT a.original_allocation_id FROM visit_stamp_issue_allocations a WHERE a.kind='restore'").all() as {original_allocation_id:string|null}[];expect(links.length).toBeGreaterThan(0);expect(links.every(a=>a.original_allocation_id)).toBe(true);
});
it('案Aから未保存の旧ルールの種類へは保存済みの決まりで進み、余りも失わない',async()=>{
 const silver=await saveStampCard(fixture.db,tenant,{name:'旧シルバー',active:true,accountIds:['shop'],expectedVersion:0,settings:{...settings,receiptBonus:2}});
 const normal=await saveStampCard(fixture.db,tenant,{name:'新ノーマル',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...settings,completion:'next_card',nextCardId:silver.id}});
 await grantStamps(fixture.db,{cardId:normal.id,friendId:'friend',accountId:'shop',count:23,requestId:'mixed-23',kind:'manual',reason:'来店',actorId:'staff'});
 const w=await stampWallet(fixture.db,normal.id,'friend','shop');expect(w.cardId).toBe(silver.id);expect(w.rewardRule??'balance').toBe('balance');expect(w.balance).toBe(5);
 const offer=await offerStampReward(fixture.db,silver.id,'friend','shop','reward-5','silver-reward');await useStampReward(fixture.db,offer.id,'friend','shop','staff','1234');
 expect((await stampWallet(fixture.db,normal.id,'friend','shop')).balance).toBe(0);
});
it('案Aから旧方式へまたがった来店も、取消・再確認で両方の元配分へ一度だけ戻る',async()=>{
 const {reconcileStampVisit}=await import('./visit-stamps.js');
 const silver=await saveStampCard(fixture.db,tenant,{name:'旧シルバー',active:true,accountIds:['shop'],expectedVersion:0,settings:{...settings,receiptBonus:2}});
 const normal=await saveStampCard(fixture.db,tenant,{name:'新ノーマル',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...settings,firstVisitBonus:22,completion:'next_card',nextCardId:silver.id}});
 await restaurantVisit();await reconcileStampVisit(fixture.db,'restaurant','visit');expect((await stampWallet(fixture.db,normal.id,'friend','shop')).balance).toBe(5);
 fixture.raw.exec("UPDATE rt_reservations SET status='confirmed' WHERE id='visit'");await reconcileStampVisit(fixture.db,'restaurant','visit');expect((await stampWallet(fixture.db,normal.id,'friend','shop')).balance).toBe(2);
 fixture.raw.exec("UPDATE rt_reservations SET status='visited' WHERE id='visit'");await reconcileStampVisit(fixture.db,'restaurant','visit');expect((await stampWallet(fixture.db,normal.id,'friend','shop')).balance).toBe(5);
 await reconcileStampVisit(fixture.db,'restaurant','visit');expect((await stampWallet(fixture.db,normal.id,'friend','shop')).balance).toBe(5);
});
it('昇格した種類の受取ボーナスは元来店の取消で消えず、別の獲得記録を残す',async()=>{
 const silver=await saveStampCard(fixture.db,tenant,{name:'新シルバー',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...settings,receiptBonus:2}});
 const normal=await saveStampCard(fixture.db,tenant,{name:'新ノーマル',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...settings,completion:'next_card',nextCardId:silver.id}});
 await grantStamps(fixture.db,{cardId:normal.id,friendId:'friend',accountId:'shop',count:23,requestId:'cross-kind',kind:'manual',reason:'来店',actorId:'staff'});
 expect((await stampWallet(fixture.db,normal.id,'friend','shop')).progress).toBe(5);
 const entry=fixture.raw.prepare("SELECT id FROM visit_stamp_entries WHERE card_id=? AND idempotency_key='cross-kind'").get(normal.id) as {id:string};
 await reverseStampEntry(fixture.db,entry.id,tenant,'staff','来店を取り消す');expect((await stampWallet(fixture.db,normal.id,'friend','shop')).progress).toBe(2);
 expect(fixture.raw.prepare("SELECT delta FROM visit_stamp_entries WHERE card_id=? AND idempotency_key='@receipt-bonus'").get(silver.id)).toEqual({delta:2});
});
it('受取ボーナスだけで多数枚になる時も同じ受取を再開し、1回分だけ残す',async()=>{
 const c=await saveStampCard(fixture.db,tenant,{name:'1マス50個',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...settings,slotCount:1,receiptBonus:50,rewards:[{id:'one',name:'1個',stamps:1}]}});
 let w:VisitStampWallet|undefined;for(let i=0;i<20;i++){try{w=await stampWallet(fixture.db,c.id,'friend','shop');break;}catch(e){if(!(e instanceof Error)||!e.message.includes('処理中'))throw e;}}
 expect(w?.ordinal).toBe(50);expect(w?.progress).toBe(1);expect(fixture.raw.prepare("SELECT COUNT(*) n,SUM(delta) total FROM visit_stamp_entries WHERE card_id=? AND idempotency_key='@receipt-bonus'").get(c.id)).toEqual({n:1,total:50});
});
it('次の種類が停止中でも前の満杯カードの未使用特典を使い、再開時に残りを一度だけ押す',async()=>{
 const silver=await saveStampCard(fixture.db,tenant,{name:'シルバー',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings});
 const normal=await saveStampCard(fixture.db,tenant,{name:'ノーマル',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...settings,completion:'next_card',nextCardId:silver.id}});
 const input={cardId:normal.id,friendId:'friend',accountId:'shop',count:20,requestId:'fill-normal',kind:'manual' as const,reason:'来店',actorId:'staff'};
 const full=await grantStamps(fixture.db,input);
 const stopped=await saveStampCard(fixture.db,tenant,{name:'シルバー',active:false,accountIds:['shop'],expectedVersion:silver.version,rewardRule:'milestone',settings},silver.id);
 const blocked={...input,count:1,requestId:'blocked-next'};
 await expect(grantStamps(fixture.db,blocked)).rejects.toMatchObject({status:409,code:'operation_pending'});
 const {stampOwnedOperation}=await import('./visit-stamp-history.js');
 expect(await stampOwnedOperation(fixture.db,normal.id,'friend','shop','blocked-next')).toMatchObject({status:'pending',blockedReason:'next_card_stopped',applied:0});
 const offered=await offerStampReward(fixture.db,normal.id,'friend','shop','reward-5','old-five',full.issuedCardId);
 await expect(useStampReward(fixture.db,offered.id,'friend','shop','staff','1234')).resolves.toMatchObject({status:'used'});
 await expect(offerStampReward(fixture.db,normal.id,'friend','shop','reward-5','old-five-again',full.issuedCardId)).rejects.toMatchObject({status:409});
 const goal=await offerStampReward(fixture.db,normal.id,'friend','shop','reward-20','old-goal',full.issuedCardId);
 await expect(useStampReward(fixture.db,goal.id,'friend','shop','staff','1234')).resolves.toMatchObject({status:'used'});
 expect(fixture.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_issued_cards').get()).toEqual({n:1});
 await expect(grantStamps(fixture.db,{...blocked,requestId:'another'})).rejects.toMatchObject({code:'operation_pending'});
 await saveStampCard(fixture.db,tenant,{name:'シルバー',active:true,accountIds:['shop'],expectedVersion:stopped.version,rewardRule:'milestone',settings},silver.id);
 const next=await grantStamps(fixture.db,blocked);expect(next.cardId).toBe(silver.id);expect(next.progress).toBe(1);
 expect((await grantStamps(fixture.db,blocked)).progress).toBe(1);
 expect(await stampOwnedOperation(fixture.db,normal.id,'friend','shop','blocked-next')).not.toHaveProperty('blockedReason');
 expect(next.previousCards?.find(x=>x.issuedCardId===full.issuedCardId)?.rewardGroups[0].status).toBe('used');
});

it('次の種類の会員が同時に更新されたら、ゴール使用と後継発行をまとめて取り消す',async()=>{
 const silver=await saveStampCard(fixture.db,tenant,{name:'シルバー',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings});
 const normal=await saveStampCard(fixture.db,tenant,{name:'ノーマル',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...settings,completion:'next_card',nextCardId:silver.id}});
 const full=await grantStamps(fixture.db,{cardId:normal.id,friendId:'friend',accountId:'shop',count:20,requestId:'fill',kind:'manual',reason:'来店',actorId:'staff'});
 const goal=await offerStampReward(fixture.db,normal.id,'friend','shop','reward-20','offer-goal',full.issuedCardId);
 const root=fixture.raw.prepare('SELECT holder_key,program_id FROM visit_stamp_series_members WHERE series_id=?').get(normal.id) as {holder_key:string;program_id:string};
 const upperId='member:'+silver.id+':'+root.holder_key;
 fixture.raw.prepare('INSERT INTO visit_stamp_series_members(id,tenant_id,series_id,program_id,holder_key,friend_id,current_card_id,stage) VALUES(?,?,?,?,?,?,?,1)').run(upperId,tenant,silver.id,root.program_id,root.holder_key,'friend',silver.id);
 const batch=fixture.db.batch.bind(fixture.db);let injected=false;
 fixture.db.batch=async<T>(statements:D1PreparedStatement[])=>{
  if(!injected&&statements.length>=8){injected=true;fixture.raw.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=?').run(upperId);}
  return batch<T>(statements);
 };
 await expect(useStampReward(fixture.db,goal.id,'friend','shop','staff','1234')).rejects.toMatchObject({status:409});
 expect(injected).toBe(true);
 expect(fixture.raw.prepare('SELECT status FROM visit_stamp_redemptions WHERE id=?').get(goal.id)).toEqual({status:'offered'});
 expect(fixture.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_issued_cards').get()).toEqual({n:1});
 expect(fixture.raw.prepare('SELECT current_issue_id,revision FROM visit_stamp_series_members WHERE id=?').get(upperId)).toEqual({current_issue_id:null,revision:1});
});

it('停止中の次の種類へまたがる押印で、受理済みでも未配分の特典を使えない',async()=>{
 const silver=await saveStampCard(fixture.db,tenant,{name:'シルバー',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings});
 const normal=await saveStampCard(fixture.db,tenant,{name:'ノーマル',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...settings,completion:'next_card',nextCardId:silver.id}});
 const input={cardId:normal.id,friendId:'friend',accountId:'shop',count:5,requestId:'start-five',kind:'manual' as const,reason:'来店',actorId:'staff'};
 const first=await grantStamps(fixture.db,input);
 await saveStampCard(fixture.db,tenant,{name:'シルバー',active:false,accountIds:['shop'],expectedVersion:silver.version,rewardRule:'milestone',settings},silver.id);
 await expect(grantStamps(fixture.db,{...input,count:16,requestId:'overflow'})).rejects.toMatchObject({code:'operation_pending'});
 const read=await inspectStampWallet(fixture.db,normal.id,'friend','shop');expect(read.progress).toBe(5);
 await expect(offerStampReward(fixture.db,normal.id,'friend','shop','reward-10','unearned',first.issuedCardId)).rejects.toMatchObject({status:409});
 const offered=await offerStampReward(fixture.db,normal.id,'friend','shop','reward-5','earned',first.issuedCardId);
 await expect(useStampReward(fixture.db,offered.id,'friend','shop','staff','1234')).resolves.toMatchObject({status:'used'});
});

it('付与の後継会員のrevisionだけが変わった場合に発行と配分を同じ取引で巻き戻す',async()=>{
 const next=await saveStampCard(fixture.db,tenant,{name:'次の種類',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings});
 const root=await saveStampCard(fixture.db,tenant,{name:'最初の種類',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...settings,completion:'next_card',nextCardId:next.id}});
 const input={cardId:root.id,friendId:'friend',accountId:'shop',count:20,requestId:'full-before-advance',kind:'manual' as const,reason:'来店',actorId:'staff'};
 const full=await grantStamps(fixture.db,input);
 const {currentStampIssueContext}=await import('./visit-stamp-issues.js');
 const {acceptStampAward,applyAwardChunk}=await import('./visit-stamp-awards.js');
 type Operation=import('./visit-stamp-awards.js').AwardOperation;
 const ctx=await currentStampIssueContext(fixture.db,root.id,'friend','shop');
 const id='member:'+next.id+':'+ctx.member.holder_key;
 fixture.raw.prepare('INSERT INTO visit_stamp_series_members(id,tenant_id,series_id,program_id,holder_key,friend_id,current_card_id,stage) VALUES(?,?,?,?,?,?,?,1)').run(id,tenant,next.id,ctx.member.program_id,ctx.member.holder_key,'friend',next.id);
 const known=new WeakMap<D1PreparedStatement,string>(),prepare=fixture.db.prepare.bind(fixture.db),batch=fixture.db.batch.bind(fixture.db);
 fixture.db.prepare=(sql:string)=>{const stmt=prepare(sql),bind=stmt.bind.bind(stmt);stmt.bind=(...args:unknown[])=>{const bound=bind(...args);known.set(bound,sql);return bound;};return stmt;};
 let changed=false;
 fixture.db.batch=async<T>(statements:D1PreparedStatement[])=>{
  if(!changed&&statements.some(stmt=>known.get(stmt)?.includes('UPDATE visit_stamp_series_members SET current_card_id=?,current_issue_id=?,receipt_initialized='))){
   changed=true;fixture.raw.prepare('UPDATE visit_stamp_series_members SET revision=revision+1 WHERE id=?').run(id);
  }
  return batch<T>(statements);
 };
 await expect(acceptStampAward(fixture.db,ctx,{...input,count:1,requestId:'advance-race'})).rejects.toMatchObject({status:409,code:'operation_pending'});
 expect(changed).toBe(true);
 const operation=fixture.raw.prepare("SELECT * FROM visit_stamp_award_operations WHERE operation_key='advance-race'").get() as Operation;
 expect(operation).toMatchObject({status:'pending',applied_delta:0});
 expect(fixture.raw.prepare('SELECT current_issue_id,revision FROM visit_stamp_series_members WHERE id=?').get(id)).toEqual({current_issue_id:null,revision:1});
 expect(fixture.raw.prepare('SELECT id,status,progress FROM visit_stamp_issued_cards').all()).toEqual([{id:full.issuedCardId,status:'full',progress:20}]);
 expect((await applyAwardChunk(fixture.db,operation)).status).toBe('completed');
 expect(fixture.raw.prepare('SELECT progress FROM visit_stamp_issued_cards WHERE member_id=?').get(id)).toEqual({progress:1});
});
