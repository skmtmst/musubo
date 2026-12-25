import {beforeEach,afterEach,it,expect} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import type {VisitStampSettings} from '@line-crm/shared';
import {saveStampCard,stampWallet,inspectStampWallet,currentStampTier,grantStamps,setStampPin,offerStampReward,useStampReward} from './visit-stamps.js';
const tenant='00000000-0000-4000-8000-000000000001';
const s:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'five',name:'5個の特典',stamps:5},{id:'goal',name:'20個の特典',stamps:20}]};
let f:SqliteD1;
beforeEach(()=>{f=createTestD1({foreignKeys:true});f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験店','fixture','fixture','fixture',?)").run(tenant);f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop')");});
afterEach(()=>f.raw.close());
function snapshots(){return ['visit_stamp_holder_aliases','visit_stamp_series_members','visit_stamp_issued_cards','visit_stamp_award_operations','visit_stamp_issue_allocations','visit_stamp_wallets','visit_stamp_entries'].map(t=>f.raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all());}
it('管理の参照だけでは会員・別名・財布・ボーナスを作らない',async()=>{
 const c=await saveStampCard(f.db,tenant,{name:'カード',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...s,receiptBonus:4}}),before=snapshots();
 const w=await inspectStampWallet(f.db,c.id,'friend','shop');expect(w.progress).toBe(0);expect(w.issuedCardId).toBeUndefined();
 expect(await currentStampTier(f.db,c.id,'friend')).toMatchObject({balance:0,hasWallet:false});expect(snapshots()).toEqual(before);
});
it('期限を越えた発行カードの管理参照も履歴を書き換えず、特典は使用不可と返す',async()=>{
 const c=await saveStampCard(f.db,tenant,{name:'カード',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:s});
 await grantStamps(f.db,{cardId:c.id,friendId:'friend',accountId:'shop',count:5,kind:'manual',reason:'来店',actorId:null,requestId:'five'});
 f.raw.exec("UPDATE visit_stamp_issued_cards SET expires_at='2020-01-01T00:00:00Z'");const before=snapshots();
 expect((await inspectStampWallet(f.db,c.id,'friend','shop')).rewardGroups?.[0].status).toBe('expired');expect(snapshots()).toEqual(before);
});
it('上位種類を先に保存しても、下位を後から保存して今の種類が戻ることはない',async()=>{
 f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(tenant);await setStampPin(f.db,'shop','staff','1234');
 const silver=await saveStampCard(f.db,tenant,{name:'シルバー',active:true,accountIds:['shop'],expectedVersion:0,settings:s});
 const settings={...s,completion:'next_card' as const,nextCardId:silver.id};const normal=await saveStampCard(f.db,tenant,{name:'ノーマル',active:true,accountIds:['shop'],expectedVersion:0,settings});
 await grantStamps(f.db,{cardId:normal.id,friendId:'friend',accountId:'shop',count:23,kind:'manual',reason:'来店',actorId:'staff',requestId:'twenty-three'});
 const offer=await offerStampReward(f.db,normal.id,'friend','shop','goal','old-goal');await useStampReward(f.db,offer.id,'friend','shop','staff','1234');
 await saveStampCard(f.db,tenant,{name:'新シルバー',active:true,accountIds:['shop'],expectedVersion:silver.version,rewardRule:'milestone',settings:s},silver.id);
 await saveStampCard(f.db,tenant,{name:'新ノーマル',active:true,accountIds:['shop'],expectedVersion:normal.version,rewardRule:'milestone',settings},normal.id);
 const beforeRead=snapshots();
 expect(await inspectStampWallet(f.db,normal.id,'friend','shop')).toMatchObject({cardId:silver.id,rewardRule:'milestone',progress:0,balance:0});
 expect(await currentStampTier(f.db,normal.id,'friend')).toMatchObject({cardId:silver.id,balance:0,hasWallet:true});
 expect(snapshots()).toEqual(beforeRead);
 const wallet=await stampWallet(f.db,normal.id,'friend','shop');expect(wallet.cardId).toBe(silver.id);expect(wallet.rewardRule).toBe('milestone');expect(wallet.progress).toBe(0);expect(wallet.balance).toBe(0);
});

it('同一会員に独立した旧財布が2つある場合は、自動合算せず保存全体を断る',async()=>{
 f.raw.prepare("INSERT INTO users(id,tenant_id) VALUES('person',?)").run(tenant);f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('other-shop','別店','other','fixture','fixture',?)").run(tenant);
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id,user_id) VALUES('other','U-other','other-shop','person');UPDATE friends SET user_id='person' WHERE id='friend'");
 const c=await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop','other-shop'],expectedVersion:0,settings:s});
 f.raw.prepare("INSERT INTO visit_stamp_wallets(card_id,friend_id,balance,earned_total) VALUES(?,'friend',5,5),(?,'other',7,7)").run(c.id,c.id);
 const before=snapshots(),cards=f.raw.prepare('SELECT * FROM visit_stamp_cards').all();
 await expect(saveStampCard(f.db,tenant,{name:'新カード',active:true,accountIds:['shop','other-shop'],expectedVersion:c.version,rewardRule:'milestone',settings:s},c.id)).rejects.toMatchObject({status:409,message:'同じお客さまに別々の発行済みカードがあります。管理者が確認してください'});
 expect(snapshots()).toEqual(before);expect(f.raw.prepare('SELECT * FROM visit_stamp_cards').all()).toEqual(cards);
});

it('最初の同時読込でも両方とも成功し、受け取りボーナスを重複させない',async()=>{
 const c=await saveStampCard(f.db,tenant,{name:'同時初回',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...s,receiptBonus:4}});
 const batch=f.db.batch.bind(f.db);let injected=false;
 f.db.batch=async<T>(statements:D1PreparedStatement[])=>{
  if(!injected&&statements.length>=5){injected=true;await stampWallet(f.db,c.id,'friend','shop');}
  return batch<T>(statements);
 };
 const w=await stampWallet(f.db,c.id,'friend','shop');
 expect(injected).toBe(true);expect(w.progress).toBe(4);
 expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE idempotency_key='@receipt-bonus'").get()).toEqual({n:1});
});
