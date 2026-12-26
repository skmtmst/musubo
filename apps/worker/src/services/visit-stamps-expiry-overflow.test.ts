import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import type {VisitStampSettings} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {saveStampCard,stampWallet,grantStamps,setStampPin,offerStampReward,useStampReward,inspectStampWallet,reverseStampEntry} from './visit-stamps.js';
const tenant='00000000-0000-4000-8000-000000000001';
const s:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,receiptBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'goal',name:'20個の特典',stamps:20}]};
let f:SqliteD1;
beforeEach(async()=>{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));f=createTestD1({foreignKeys:true,now:()=>new Date()});f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験店','fixture','fixture','fixture',?)").run(tenant);f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop')");f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(tenant);await setStampPin(f.db,'shop','staff','1234');});
afterEach(()=>{f.raw.close();vi.useRealTimers();});

it('期限の過ぎた元カードの復元余りで、現在カードにある別の押印の期限を早めない',async()=>{
 const c=await saveStampCard(f.db,tenant,{name:'期限付き',active:true,accountIds:['shop'],expectedVersion:0,settings:{...s,expiryBasis:'first_visit',expiryMonths:1},rewardRule:'milestone'});
 const grant=(key:string,count:number)=>grantStamps(f.db,{cardId:c.id,friendId:'friend',accountId:'shop',count,reason:'来店',kind:'manual',actorId:'staff',requestId:key});
 await grant('old15',15);const original=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='old15'").get() as {id:string};vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));await reverseStampEntry(f.db,original.id,tenant,'staff','元の押印の取消');
 vi.setSystemTime(new Date('2027-01-15T00:00:00Z'));await grant('another20',20);vi.setSystemTime(new Date('2027-01-16T00:00:00Z'));await grant('current1',1);
 const before=await stampWallet(f.db,c.id,'friend','shop');expect(before.expiresAt).toBe('2027-02-16T00:00:00.000Z');vi.setSystemTime(new Date('2027-02-10T00:00:00Z'));
 const inverse=f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(original.id) as {id:string};const {restoreMilestoneEntry}=await import('./visit-stamp-corrections.js');await restoreMilestoneEntry(f.db,inverse.id);
 const after=await stampWallet(f.db,c.id,'friend','shop');expect(after.expiresAt).toBe(before.expiresAt);expect(after.issuedStatus).not.toBe('expired');
});

for(const scenario of [
 {name:'有効な元カードの余りでも現在の確定期限を早めない',basis:'first_visit',restoreAt:'2027-01-20T00:00:00Z',current:true,expired:false},
 {name:'起点未定のカードには復元日を起点にする',basis:'first_visit',restoreAt:'2027-01-20T00:00:00Z',current:false,expired:false},
 {name:'元カード期限後の余りは監査だけで現在の保有分を増減しない',basis:'first_visit',restoreAt:'2027-02-10T00:00:00Z',current:true,expired:true},
 {name:'期限なしのカードは復元後も期限なし',basis:'none',restoreAt:'2027-02-10T00:00:00Z',current:true,expired:false},
] as const)it(scenario.name+'・再送は一度だけ',async()=>{
 const c=await saveStampCard(f.db,tenant,{name:'復元',active:true,accountIds:['shop'],expectedVersion:0,settings:{...s,expiryBasis:scenario.basis,expiryMonths:scenario.basis==='none'?null:1},rewardRule:'milestone'});
 const grant=(key:string,count:number)=>grantStamps(f.db,{cardId:c.id,friendId:'friend',accountId:'shop',count,reason:'来店',kind:'manual',actorId:'staff',requestId:key});
 await grant('original',15);const original=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='original'").get() as {id:string};
 await reverseStampEntry(f.db,original.id,tenant,'staff','取消');
 vi.setSystemTime(new Date('2027-01-15T00:00:00Z'));await grant('fill',20);
 if(scenario.current){vi.setSystemTime(new Date('2027-01-16T00:00:00Z'));await grant('current',1);}
 else{const offered=await offerStampReward(f.db,c.id,'friend','shop','goal','last-goal',beforeIssue(f));await useStampReward(f.db,offered.id,'friend','shop','staff','1234');}
 const before=await stampWallet(f.db,c.id,'friend','shop');vi.setSystemTime(new Date(scenario.restoreAt));
 const inverse=f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(original.id) as {id:string};
 const {restoreMilestoneEntry}=await import('./visit-stamp-corrections.js');const result=await restoreMilestoneEntry(f.db,inverse.id);
 const after=await stampWallet(f.db,c.id,'friend','shop');
 expect(after.expiresAt).toBe(scenario.basis==='none'?null:scenario.current?before.expiresAt:'2027-02-20T00:00:00.000Z');
 expect(after.balance).toBe(scenario.expired?before.balance:before.balance+15);
 const rows=f.raw.prepare('SELECT delta,source_delta,unavailable_reason,occurred_at FROM visit_stamp_issue_allocations WHERE operation_id=?').all(result!.id) as Array<{delta:number;source_delta:number;unavailable_reason:string|null;occurred_at:string}>;
 expect(rows.reduce((n,r)=>n+r.source_delta,0)).toBe(15);expect(rows.every(r=>r.occurred_at.startsWith('2027-01-01'))).toBe(true);
 const {stampOperationView}=await import('./visit-stamp-awards.js');
 expect(stampOperationView(result!).unavailable??[]).toEqual(scenario.expired?[{code:'source_card_expired',quantity:15}]:[]);
 if(scenario.expired)expect(rows.reduce((n,r)=>n+r.delta,0)).toBe(0);
 const repetition=restoreMilestoneEntry(f.db,inverse.id);await expect(repetition).resolves.toMatchObject({id:result!.id});const repeated=await repetition;expect(repeated!.id).toBe(result!.id);
 expect(await stampWallet(f.db,c.id,'friend','shop')).toEqual(after);
 if(scenario.expired){await reverseStampEntry(f.db,result!.source_entry_id!,tenant,'staff','復元の取消');expect((await stampWallet(f.db,c.id,'friend','shop')).balance).toBe(before.balance);}
});

function beforeIssue(f:SqliteD1){return (f.raw.prepare('SELECT current_issue_id id FROM visit_stamp_series_members WHERE current_issue_id IS NOT NULL').get() as {id:string}).id;}

it.each(['expired','revoked'] as const)('空きが残る%sの元カードへ戻す分も、使えなかった余りとして分類し保有分を増やさない',async kind=>{
 const {revokeStampWallet}=await import('./visit-stamps.js'),{restoreMilestoneEntry}=await import('./visit-stamp-corrections.js'),{stampOperationView}=await import('./visit-stamp-awards.js');
 const c=await saveStampCard(f.db,tenant,{name:'空きの復元',active:true,accountIds:['shop'],expectedVersion:0,settings:{...s,expiryBasis:'first_visit',expiryMonths:1},rewardRule:'milestone'});
 await grantStamps(f.db,{cardId:c.id,friendId:'friend',accountId:'shop',count:15,reason:'来店',kind:'manual',actorId:'staff',requestId:'initial15'});
 const issueId=beforeIssue(f),original=f.raw.prepare("SELECT id FROM visit_stamp_entries WHERE idempotency_key='initial15'").get() as {id:string};
 await reverseStampEntry(f.db,original.id,tenant,'staff','取消');
 if(kind==='revoked')await revokeStampWallet(f.db,{cardId:c.id,friendId:'friend',accountId:'shop',actorId:'staff',requestId:'revoke-empty',issuedCardId:issueId});
 else vi.setSystemTime(new Date('2027-02-10T00:00:00Z'));
 const inverse=f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(original.id) as {id:string};
 const result=await restoreMilestoneEntry(f.db,inverse.id);
 const expected=kind==='revoked'?'source_card_revoked':'source_card_expired';
 expect(stampOperationView(result!).unavailable).toEqual([{code:expected,quantity:15}]);
 expect(f.raw.prepare('SELECT delta,source_delta,unavailable_reason FROM visit_stamp_issue_allocations WHERE operation_id=?').all(result!.id)).toEqual([{delta:0,source_delta:15,unavailable_reason:expected}]);
 expect(f.raw.prepare('SELECT progress FROM visit_stamp_issued_cards WHERE id=?').get(issueId)).toEqual({progress:0});
});
