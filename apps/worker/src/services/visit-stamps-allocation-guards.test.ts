import {beforeEach,afterEach,it,expect} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {saveStampCard,grantStamps,reverseStampEntry} from './visit-stamps.js';
import {currentStampIssueContext,memberGuard} from './visit-stamp-issues.js';
import {stampAllocationGuard} from './visit-stamp-allocation-guards.js';
import {stampWriteBatch} from './visit-stamp-members.js';
const tenant='00000000-0000-4000-8000-000000000001';let f:SqliteD1,card:string;
beforeEach(async()=>{
 f=createTestD1({foreignKeys:true});f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験','fixture','fixture','fixture',?)").run(tenant);f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-fixture','shop')");
 card=(await saveStampCard(f.db,tenant,{name:'カード',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'five',name:'特典',stamps:5}]}})).id;
 await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:20,reason:'来店',kind:'manual',actorId:null,requestId:'source'});
});afterEach(()=>f.raw.close());
it('元の配分を超える分割取消・復元を同じ取引で断る',async()=>{
 const positive=f.raw.prepare("SELECT a.id,a.entry_id FROM visit_stamp_issue_allocations a WHERE a.delta=20").get() as {id:string;entry_id:string};
 await expect(stampWriteBatch(f.db,[stampAllocationGuard(f.db,positive.id,21,'reverse')])).rejects.toMatchObject({status:409});
 await reverseStampEntry(f.db,positive.entry_id,tenant,'actor','取消');
 await expect(stampWriteBatch(f.db,[stampAllocationGuard(f.db,positive.id,1,'reverse')])).rejects.toMatchObject({status:409});
 const negative=f.raw.prepare("SELECT id FROM visit_stamp_issue_allocations WHERE kind='reverse'").get() as {id:string};
 await expect(stampWriteBatch(f.db,[stampAllocationGuard(f.db,negative.id,21,'restore')])).rejects.toMatchObject({status:409});
 await expect(stampWriteBatch(f.db,[stampAllocationGuard(f.db,negative.id,20,'restore')])).resolves.toHaveLength(1);
 expect(f.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:0});
});
it('本人の版を読んだ後に別の押印が入ったら、古い版で書き込まず取引全体を戻す',async()=>{
 const ctx=await currentStampIssueContext(f.db,card,'friend','shop');
 await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:1,reason:'別の来店',kind:'manual',actorId:null,requestId:'another'});
 const before=f.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get();
 await expect(stampWriteBatch(f.db,[memberGuard(f.db,ctx),f.db.prepare('UPDATE visit_stamp_issued_cards SET progress=0')])).rejects.toMatchObject({status:409});
 expect(f.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual(before);
});
it.each(['reverse','expire'])('%sの履歴をさらに取り消しても、途中の操作や台帳を残さず断る',async kind=>{
 const source=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='source'").get() as {id:string};
 let id:string;
 if(kind==='reverse'){await reverseStampEntry(f.db,source.id,tenant,'actor','元の押印を取消');id=(f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(source.id) as {id:string}).id;}
 else{const {revokeStampWallet}=await import('./visit-stamps.js');const ctx=await currentStampIssueContext(f.db,card,'friend','shop');await revokeStampWallet(f.db,{cardId:card,friendId:'friend',accountId:'shop',actorId:'actor',requestId:'expire',issuedCardId:ctx.issue!.id});id=(f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE kind='expire'").get() as {id:string}).id;}
 const state=()=>['visit_stamp_entries','visit_stamp_award_operations','visit_stamp_issued_cards','visit_stamp_series_members'].map(t=>f.raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all());const before=state();
 await expect(reverseStampEntry(f.db,id,tenant,'actor','不適切な取消')).rejects.toMatchObject({status:409});expect(state()).toEqual(before);
});
