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
const remove=(id:'a'|'b')=>deleteCustomerData({DB:f.db},{kind:'friend_data',id:'friend-'+id,friendId:'friend-'+id,accountId:id,lineUserId:'U-'+id},'staff');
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
