import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import type {VisitStampSettings} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {saveStampCard,grantStamps,stampWallet,setStampPin,offerStampReward,useStampReward,reverseStampEntry} from './visit-stamps.js';
const tenant='00000000-0000-4000-8000-000000000001';
const s:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'five',name:'5個の特典',stamps:5},{id:'goal',name:'20個の特典',stamps:20}]};
let f:SqliteD1,card:string;
beforeEach(async()=>{
 f=createTestD1({foreignKeys:true,now:()=>new Date()});f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験店','fixture','fixture','fixture',?)").run(tenant);
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop')");
 f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(tenant);
 card=(await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings:s})).id;await setStampPin(f.db,'shop','staff','1234');
});
afterEach(()=>{f.raw.close();vi.useRealTimers();});
const grant=(key:string,count:number)=>grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count,kind:'manual',reason:'旧カードへの押印',actorId:'staff',requestId:key});
async function migrate(settings:VisitStampSettings=s){
 const offer=await offerStampReward(f.db,card,'friend','shop','goal','last-old-reward');await useStampReward(f.db,offer.id,'friend','shop','staff','1234');
 const row=f.raw.prepare('SELECT version FROM visit_stamp_cards WHERE id=?').get(card) as {version:number};
 await saveStampCard(f.db,tenant,{name:'新カード',active:true,accountIds:['shop'],expectedVersion:row.version,settings,rewardRule:'milestone'},card);
 return stampWallet(f.db,card,'friend','shop');
}
it('移行後に元の旧23個を取り消すと引継3個も消え、使用済み特典は戻らない',async()=>{
 await grant('old-23',23);await migrate();expect((await stampWallet(f.db,card,'friend','shop')).progress).toBe(3);
 const e=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='old-23'").get() as {id:string};await reverseStampEntry(f.db,e.id,tenant,'staff','元の押印を取消');
 expect((await stampWallet(f.db,card,'friend','shop')).progress).toBe(0);expect(f.raw.prepare("SELECT status FROM visit_stamp_redemptions WHERE request_id='last-old-reward'").get()).toEqual({status:'used'});
 await expect(reverseStampEntry(f.db,e.id,tenant,'staff','再送')).rejects.toThrow();
});
it('引継23個の一部取消は後ろから20＋2にし、その後の取消でも引継分を超えない',async()=>{
 await grant('old-42',42);await grant('old-one',1);const moved=await migrate();expect(moved.progress).toBe(3);expect(moved.previousCards?.[0].progress).toBe(20);
 const one=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='old-one'").get() as {id:string};await reverseStampEntry(f.db,one.id,tenant,'staff','1個の取消');
 const partial=await stampWallet(f.db,card,'friend','shop');expect(partial.progress).toBe(2);expect(partial.previousCards?.[0].progress).toBe(20);
 await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:2,kind:'manual',reason:'移行後の別来店',actorId:'staff',requestId:'new-two'});
 const rest=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='old-42'").get() as {id:string};await reverseStampEntry(f.db,rest.id,tenant,'staff','残りの取消');
 const w=await stampWallet(f.db,card,'friend','shop');expect(w.progress).toBe(2);expect(w.previousCards?.[0].progress).toBe(0);
});
it('旧特典の使用取消で返った分を、次の旧押印取消で勝手に再移行しない',async()=>{
 await grant('old-forty',40);await grant('old-one',1);await grant('old-two',2);await migrate();
 const one=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='old-one'").get() as {id:string};await reverseStampEntry(f.db,one.id,tenant,'staff','1個の取消');
 const used=f.raw.prepare("SELECT e.id FROM visit_stamp_entries e JOIN visit_stamp_redemptions r ON e.idempotency_key='redeem:'||r.id WHERE r.request_id='last-old-reward'").get() as {id:string};
 await reverseStampEntry(f.db,used.id,tenant,'staff','旧特典の使用取消');expect((await stampWallet(f.db,card,'friend','shop')).progress).toBe(2);
 const two=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='old-two'").get() as {id:string};await reverseStampEntry(f.db,two.id,tenant,'staff','別の2個の取消');
 const w=await stampWallet(f.db,card,'friend','shop');expect(w.progress).toBe(0);expect(w.previousCards?.[0].progress).toBe(20);
});
it('旧来店の取消・再確認は移行分も一度だけ元へ戻し、ゴール回数は増減させない',async()=>{
 const {reconcileStampVisit}=await import('./visit-stamps.js');
 await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:1,settings:{...s,firstVisitBonus:42}},card);
 f.raw.exec(`INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','試験');INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','試験','FIXTURE','shop');
 INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES('visit','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend');`);
 await reconcileStampVisit(f.db,'restaurant','visit');await migrate();expect((await stampWallet(f.db,card,'friend','shop')).progress).toBe(3);
 const goals=f.raw.prepare('SELECT completed_goals FROM visit_stamp_series_members WHERE series_id=?').get(card);expect(goals).toEqual({completed_goals:2});
 f.raw.exec("UPDATE rt_reservations SET status='confirmed' WHERE id='visit'");await reconcileStampVisit(f.db,'restaurant','visit');expect((await stampWallet(f.db,card,'friend','shop')).progress).toBe(0);
 f.raw.exec("UPDATE rt_reservations SET status='visited' WHERE id='visit'");await reconcileStampVisit(f.db,'restaurant','visit');
 const w=await stampWallet(f.db,card,'friend','shop');expect(w.progress).toBe(3);expect(w.previousCards?.[0].progress).toBe(20);
 await reconcileStampVisit(f.db,'restaurant','visit');expect((await stampWallet(f.db,card,'friend','shop')).progress).toBe(3);expect(f.raw.prepare('SELECT completed_goals FROM visit_stamp_series_members WHERE series_id=?').get(card)).toEqual(goals);
});
it('旧使用の取消で返った20個は明示1回だけ移し、元の43個の取消では追加分も戻す',async()=>{
 await grant('old43',43);await migrate();
 const redeem=f.raw.prepare("SELECT e.id FROM visit_stamp_entries e JOIN visit_stamp_redemptions r ON e.idempotency_key='redeem:'||r.id WHERE r.request_id='last-old-reward'").get() as {id:string};
 await reverseStampEntry(f.db,redeem.id,tenant,'staff','旧特典の使用取消');
 const refund=f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(redeem.id) as {id:string};
 const {transferLegacyStampCorrection}=await import('./visit-stamp-legacy-extra.js');
 const input={cardId:card,friendId:'friend',accountId:'shop',refundEntryId:refund.id,count:20,reason:'返却分を今のカードへ',actorId:'staff'};
 const w=await transferLegacyStampCorrection(f.db,input);expect(w.progress).toBe(3);expect(w.previousCards?.reduce((n,c)=>n+c.progress,0)).toBe(40);
 expect((await transferLegacyStampCorrection(f.db,input)).progress).toBe(3);await expect(transferLegacyStampCorrection(f.db,{...input,count:19})).rejects.toThrow();
 const old=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='old43'").get() as {id:string};await reverseStampEntry(f.db,old.id,tenant,'staff','元来店の取消');
 const after=await stampWallet(f.db,card,'friend','shop');expect(after.progress).toBe(0);expect(after.previousCards?.every(c=>c.progress===0)).toBe(true);
 expect(f.raw.prepare('SELECT balance FROM visit_stamp_wallets WHERE card_id=?').get(card)).toEqual({balance:0});
});

it('追加移行の内部debitを直接取り消して、旧財布へもう一度戻すことはできない',async()=>{
 await grant('old40',40);await migrate();const redeem=f.raw.prepare("SELECT e.id FROM visit_stamp_entries e JOIN visit_stamp_redemptions r ON e.idempotency_key='redeem:'||r.id WHERE r.request_id='last-old-reward'").get() as {id:string};await reverseStampEntry(f.db,redeem.id,tenant,'staff','旧特典の使用取消');
 const refund=f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(redeem.id) as {id:string};const {transferLegacyStampCorrection}=await import('./visit-stamp-legacy-extra.js');await transferLegacyStampCorrection(f.db,{cardId:card,friendId:'friend',accountId:'shop',refundEntryId:refund.id,count:20,reason:'返却分を移行',actorId:'staff'});
 const internal=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key=?").get('extra-debit:'+refund.id) as {id:string};const snapshot=f.raw.prepare('SELECT balance FROM visit_stamp_wallets WHERE card_id=?').get(card);
 await expect(reverseStampEntry(f.db,internal.id,tenant,'staff','直接の取消')).rejects.toThrow();expect(f.raw.prepare('SELECT balance FROM visit_stamp_wallets WHERE card_id=?').get(card)).toEqual(snapshot);
});
it('旧訂正分は旧特典として使うか移すかを選び、同じ返却分を両方に使えない',async()=>{
 await grant('old43',43);await migrate();const used=f.raw.prepare("SELECT e.id FROM visit_stamp_entries e JOIN visit_stamp_redemptions r ON e.idempotency_key='redeem:'||r.id WHERE r.request_id='last-old-reward'").get() as {id:string};await reverseStampEntry(f.db,used.id,tenant,'staff','旧特典の使用取消');
 const refund=f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(used.id) as {id:string};expect((await stampWallet(f.db,card,'friend','shop')).legacyCorrectionBalance).toBe(20);
 const {useLegacyStampCorrection}=await import('./visit-stamp-legacy-use.js');const input={cardId:card,friendId:'friend',accountId:'shop',rewardId:'goal',requestId:'choose-old',reason:'旧カードの訂正分で使用',actorId:'staff',pin:'1234'};
 const r=await useLegacyStampCorrection(f.db,input);expect(r.wallet.progress).toBe(3);expect(r.wallet.legacyCorrectionBalance).toBe(0);expect((await useLegacyStampCorrection(f.db,input)).id).toBe(r.id);
 const {transferLegacyStampCorrection}=await import('./visit-stamp-legacy-extra.js');await expect(transferLegacyStampCorrection(f.db,{cardId:card,friendId:'friend',accountId:'shop',refundEntryId:refund.id,count:20,reason:'二重の選択',actorId:'staff'})).rejects.toThrow();
 const correctionUse=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key=?").get('redeem:'+r.id) as {id:string};await reverseStampEntry(f.db,correctionUse.id,tenant,'staff','訂正分の使用取消');expect((await stampWallet(f.db,card,'friend','shop')).legacyCorrectionBalance).toBe(20);
});

async function expiringRefund(cancelAt:string){
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
 await saveStampCard(f.db,tenant,{name:'期限付きの旧カード',active:true,accountIds:['shop'],expectedVersion:1,settings:{...s,expiryBasis:'last_visit',expiryMonths:1}},card);await grant('old43',43);await migrate();
 vi.setSystemTime(new Date(cancelAt));const used=f.raw.prepare("SELECT e.id FROM visit_stamp_entries e JOIN visit_stamp_redemptions r ON e.idempotency_key='redeem:'||r.id WHERE r.request_id='last-old-reward'").get() as {id:string};await reverseStampEntry(f.db,used.id,tenant,'staff','旧使用の取消');
 return (f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(used.id) as {id:string}).id;
}
it.each(['2027-01-15T00:00:00Z','2027-02-02T00:00:00Z'])('旧使用の取消が%sでも、期限の後に新たな移行はしない',async cancelAt=>{
 const refundEntryId=await expiringRefund(cancelAt);vi.setSystemTime(new Date('2027-02-03T00:00:00Z'));const {transferLegacyStampCorrection}=await import('./visit-stamp-legacy-extra.js');
 await expect(transferLegacyStampCorrection(f.db,{cardId:card,friendId:'friend',accountId:'shop',refundEntryId,count:20,reason:'期限後の移行',actorId:'staff'})).rejects.toMatchObject({status:409,code:'legacy_correction_expired',message:'期限が切れているため移せません'});
 const w=await stampWallet(f.db,card,'friend','shop');expect(w.progress).toBe(3);expect(w.previousCards?.[0].progress).toBe(20);expect(w.legacyCorrectionBalance).toBe(0);expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_award_operations WHERE legacy_refund_entry_id=?').get(refundEntryId)).toEqual({n:0});
});
it('期限内に受理済みの移行の再送は、期限後も元の結果を保ち、二度移さない',async()=>{
 const refundEntryId=await expiringRefund('2027-01-15T00:00:00Z');const {transferLegacyStampCorrection}=await import('./visit-stamp-legacy-extra.js');const input={cardId:card,friendId:'friend',accountId:'shop',refundEntryId,count:20,reason:'期限内の移行',actorId:'staff'};
 await transferLegacyStampCorrection(f.db,input);vi.setSystemTime(new Date('2027-02-03T00:00:00Z'));expect((await transferLegacyStampCorrection(f.db,input)).progress).toBe(3);expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_award_operations WHERE legacy_refund_entry_id=?').get(refundEntryId)).toEqual({n:1});
 expect(f.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:43});
});

it('移行の受理直前に期限を越えた場合も、同じ取引で止めて期限切れに分類する',async()=>{
 const refundEntryId=await expiringRefund('2027-01-15T00:00:00Z');const {transferLegacyStampCorrection}=await import('./visit-stamp-legacy-extra.js');
 const known=new WeakMap<D1PreparedStatement,string>(),prepare=f.db.prepare.bind(f.db),batch=f.db.batch.bind(f.db);let crossed=false;
 f.db.prepare=(sql:string)=>{const statement=prepare(sql),bind=statement.bind.bind(statement);statement.bind=(...args:unknown[])=>{const bound=bind(...args);known.set(bound,sql);return bound;};return statement;};
 f.db.batch=async<T>(statements:D1PreparedStatement[])=>{if(!crossed&&statements.some(s=>known.get(s)?.includes('INSERT INTO visit_stamp_award_operations'))){crossed=true;vi.setSystemTime(new Date('2027-02-01T00:00:00Z'));}return batch<T>(statements);};
 await expect(transferLegacyStampCorrection(f.db,{cardId:card,friendId:'friend',accountId:'shop',refundEntryId,count:20,reason:'期限境界',actorId:'staff'})).rejects.toMatchObject({code:'legacy_correction_expired',status:409});expect(crossed).toBe(true);expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_award_operations WHERE legacy_refund_entry_id=?').get(refundEntryId)).toEqual({n:0});
});
it('期限内に受理した大量移行は、期限後の同じ依頼で続行し、持っている分を減らさない',async()=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
 await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:1,settings:{...s,expiryBasis:'last_visit',expiryMonths:1}},card);await grant('old100',100);
 const r=await offerStampReward(f.db,card,'friend','shop','goal','old-goal');await useStampReward(f.db,r.id,'friend','shop','staff','1234');
 await saveStampCard(f.db,tenant,{name:'1マスの案A',active:true,accountIds:['shop'],expectedVersion:2,settings:{...s,slotCount:1,rewards:[{id:'one',name:'1個',stamps:1}]},rewardRule:'milestone'},card);
 for(let i=0;i<20;i++){try{await stampWallet(f.db,card,'friend','shop');break;}catch(e){expect(e).toMatchObject({status:409});}}
 vi.setSystemTime(new Date('2027-01-15T00:00:00Z'));const source=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key=?").get('redeem:'+r.id) as {id:string};await reverseStampEntry(f.db,source.id,tenant,'staff','旧使用取消');const refundEntryId=(f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(source.id) as {id:string}).id;
 const {transferLegacyStampCorrection}=await import('./visit-stamp-legacy-extra.js');const input={cardId:card,friendId:'friend',accountId:'shop',refundEntryId,count:20,reason:'期限内の大量移行',actorId:'staff'};
 await expect(transferLegacyStampCorrection(f.db,input)).rejects.toMatchObject({status:409});expect(f.raw.prepare('SELECT status FROM visit_stamp_award_operations WHERE legacy_refund_entry_id=?').get(refundEntryId)).toEqual({status:'pending'});
 vi.setSystemTime(new Date('2027-02-03T00:00:00Z'));for(let i=0;i<20;i++){try{await transferLegacyStampCorrection(f.db,input);break;}catch(e){expect(e).toMatchObject({status:409});expect((e as {code?:string}).code).not.toBe('legacy_correction_expired');}}
 expect(f.raw.prepare('SELECT status FROM visit_stamp_award_operations WHERE legacy_refund_entry_id=?').get(refundEntryId)).toEqual({status:'completed'});expect(f.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:100});
});
it('旧台帳の3万1個の引継・取消・復元も小分けで続行し、1値を大きくしない',async()=>{
 await stampWallet(f.db,card,'friend','shop');const source=crypto.randomUUID();
 f.raw.prepare("INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at) VALUES(?,?,'friend','shop','manual',30021,'従来の集計押印','historical-many',datetime('now'))").run(source,card);
 const prepare=f.db.prepare.bind(f.db);let maximum=0;
 f.db.prepare=(sql:string)=>{const q=prepare(sql),bind=q.bind.bind(q);q.bind=(...args:unknown[])=>{for(const a of args)if(typeof a==='string'&&a.length*3>maximum){maximum=Math.max(maximum,new TextEncoder().encode(a).length);expect(maximum).toBeLessThan(200000);}return bind(...args);};return q;};
 const offer=await offerStampReward(f.db,card,'friend','shop','goal','historical-last');
 await useStampReward(f.db,offer.id,'friend','shop','staff','1234');
 await saveStampCard(f.db,tenant,{name:'1マス',active:true,accountIds:['shop'],expectedVersion:1,settings:{...s,slotCount:1,rewards:[{id:'one',name:'1個',stamps:1}]},rewardRule:'milestone'},card);
 const until=async(action:()=>Promise<unknown>)=>{for(let i=0;i<2500;i++){try{return await action();}catch(e){if(!(e instanceof Error)||!e.message.includes('処理中'))throw e;}}throw new Error('分割が完了しません');};
 await until(()=>stampWallet(f.db,card,'friend','shop'));
 expect(f.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:30001});
 await until(()=>reverseStampEntry(f.db,source,tenant,'staff','元の集計を取消'));
 expect(f.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:0});
 const inverse=f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(source) as {id:string};
 const {restoreMilestoneEntry}=await import('./visit-stamp-corrections.js');await until(()=>restoreMilestoneEntry(f.db,inverse.id));
 expect(f.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:30001});expect(maximum).toBeLessThan(200000);
},60000);

it('長く開かなかった人の余りも、実際に新カードへ移した時刻から期限を数えて直後に失効しない',async()=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
 await grant('old-23',23);
 const offer=await offerStampReward(f.db,card,'friend','shop','goal','last-old-reward');await useStampReward(f.db,offer.id,'friend','shop','staff','1234');
 const row=f.raw.prepare('SELECT version FROM visit_stamp_cards WHERE id=?').get(card) as {version:number};
 await saveStampCard(f.db,tenant,{name:'新カード',active:true,accountIds:['shop'],expectedVersion:row.version,settings:{...s,expiryBasis:'first_visit',expiryMonths:1},rewardRule:'milestone'},card);
 vi.setSystemTime(new Date('2027-03-01T00:00:00.000Z'));
 const w=await stampWallet(f.db,card,'friend','shop');
 expect(w.progress).toBe(3);expect(w.issuedStatus).toBe('open');expect(w.expiresAt).toBe('2027-04-01T00:00:00.000Z');
 expect(f.raw.prepare('SELECT legacy_closed_at FROM visit_stamp_series_members WHERE series_id=?').get(card)).toEqual({legacy_closed_at:'2027-03-01T00:00:00.000Z'});
 const after=await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:2,kind:'manual',reason:'引継後の来店',actorId:'staff',requestId:'after-transfer'});
 expect(after.ordinal).toBe(1);expect(after.progress).toBe(5);expect(after.rewardGroups?.find(g=>g.stamps===5)?.status).toBe('available');
});

it.each([false,true])('旧財布の引継では初回来店ボーナスを加えず、実際の来店履歴で初回を判定する（旧来店あり=%s）',async(oldVisit)=>{
 const {reconcileStampVisit}=await import('./visit-stamps.js');
 f.raw.exec(`INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','試験');INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','試験','FIXTURE','shop');`);
 const addVisit=(id:string)=>f.raw.prepare(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid)
 VALUES(?,'store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend')`).run(id);
 if(oldVisit){
  await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:1,settings:{...s,firstVisitBonus:22}},card);
  addVisit('old-visit');await reconcileStampVisit(f.db,'restaurant','old-visit');
 }else await grant('manual-23',23);
 expect((await stampWallet(f.db,card,'friend','shop')).balance).toBe(23);
 const moved=await migrate({...s,firstVisitBonus:5});expect(moved.progress).toBe(3);
 const transfer=f.raw.prepare(`SELECT e.kind,e.delta,e.visit_key,o.total_delta,o.applied_delta FROM visit_stamp_award_operations o
 JOIN visit_stamp_entries e ON e.id=o.source_entry_id WHERE o.operation_key=?`).get('@legacy-transfer:'+card);
 expect(transfer).toEqual({kind:'manual',delta:0,visit_key:null,total_delta:3,applied_delta:3});
 expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='visit'").get()).toEqual({n:oldVisit?1:0});
 addVisit('new-first');await reconcileStampVisit(f.db,'restaurant','new-first');
 const visitDelta=(id:string)=>f.raw.prepare("SELECT delta FROM visit_stamp_entries WHERE kind='visit' AND visit_key=?").get('restaurant:'+id);
 expect(visitDelta('new-first')).toEqual({delta:oldVisit?1:6});
 addVisit('new-second');await reconcileStampVisit(f.db,'restaurant','new-second');expect(visitDelta('new-second')).toEqual({delta:1});
 expect((await stampWallet(f.db,card,'friend','shop')).progress).toBe(oldVisit?5:10);
 expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='visit'").get()).toEqual({n:oldVisit?3:2});
});
