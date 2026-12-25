import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import type {VisitStampSettings} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {saveStampCard,stampWallet,grantStamps,setStampPin,offerStampReward,useStampReward,inspectStampWallet} from './visit-stamps.js';
const tenant='00000000-0000-4000-8000-000000000001';
const s:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,receiptBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'goal',name:'20個の特典',stamps:20}]};
let f:SqliteD1;
beforeEach(async()=>{f=createTestD1({foreignKeys:true,now:()=>new Date()});f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験店','fixture','fixture','fixture',?)").run(tenant);f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop')");f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(tenant);await setStampPin(f.db,'shop','staff','1234');});
afterEach(()=>{f.raw.close();vi.useRealTimers();});
async function setup(){
 const silver=await saveStampCard(f.db,tenant,{name:'シルバー',active:true,accountIds:['shop'],expectedVersion:0,settings:{...s,tier:'silver',receiptBonus:2}});
 const normal=await saveStampCard(f.db,tenant,{name:'ノーマル',active:true,accountIds:['shop'],expectedVersion:0,settings:{...s,tier:'normal',completion:'next_card',nextCardId:silver.id,upgradeAfterGoals:1}});return {silver,normal};
}
it('次の種類だけ案Aでも、旧ノーマルを終えた余りと種類初回をシルバーへ各1回配分する',async()=>{
 const {silver,normal}=await setup();await grantStamps(f.db,{cardId:normal.id,friendId:'friend',accountId:'shop',count:23,reason:'来店',kind:'manual',actorId:'staff',requestId:'old'});
 await saveStampCard(f.db,tenant,{name:'シルバー',active:true,accountIds:['shop'],expectedVersion:silver.version,settings:{...s,tier:'silver',receiptBonus:2},rewardRule:'milestone'},silver.id);
 const r=await offerStampReward(f.db,normal.id,'friend','shop','goal','old-final');await useStampReward(f.db,r.id,'friend','shop','staff','1234');
 const w=await stampWallet(f.db,normal.id,'friend','shop');expect(w.cardId).toBe(silver.id);expect(w.progress).toBe(5);expect((await stampWallet(f.db,normal.id,'friend','shop')).progress).toBe(5);
});
it('すでに旧シルバーを持つ人は、ノーマルの会員行がなくても今の種類と残りの数を新ルールへ引き継ぐ',async()=>{
 const {silver,normal}=await setup();await stampWallet(f.db,normal.id,'friend','shop');
 f.raw.prepare('INSERT INTO visit_stamp_wallets(card_id,friend_id,balance,earned_total) VALUES(?,?,7,7)').run(silver.id,'friend');
 await saveStampCard(f.db,tenant,{name:'シルバー',active:true,accountIds:['shop'],expectedVersion:silver.version,settings:{...s,tier:'silver'},rewardRule:'milestone'},silver.id);
 const snapshot=f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_series_members').get();expect(await inspectStampWallet(f.db,silver.id,'friend','shop')).toMatchObject({rewardRule:'milestone',progress:7,balance:7});expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_series_members').get()).toEqual(snapshot);
 const w=await stampWallet(f.db,silver.id,'friend','shop');expect(w.rewardRule).toBe('milestone');expect(w.progress).toBe(7);expect(w.balance).toBe(7);
});
it('すでに旧シルバーへ上がった後、ノーマルだけ案Aにしても今の種類を戻さない',async()=>{
 const {silver,normal}=await setup();await grantStamps(f.db,{cardId:normal.id,friendId:'friend',accountId:'shop',count:20,reason:'旧来店',kind:'manual',actorId:'staff',requestId:'old20'});const r=await offerStampReward(f.db,normal.id,'friend','shop','goal','last');await useStampReward(f.db,r.id,'friend','shop','staff','1234');
 await grantStamps(f.db,{cardId:silver.id,friendId:'friend',accountId:'shop',count:5,reason:'シルバーでの来店',kind:'manual',actorId:'staff',requestId:'silver5'});
 await saveStampCard(f.db,tenant,{name:'新ノーマル',active:true,accountIds:['shop'],expectedVersion:normal.version,settings:{...s,tier:'normal',completion:'next_card',nextCardId:silver.id},rewardRule:'milestone'},normal.id);
 const snapshot=f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_series_members').get();const inspected=await inspectStampWallet(f.db,normal.id,'friend','shop');expect(inspected.balance).toBe(7);expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_series_members').get()).toEqual(snapshot);
 const w=await stampWallet(f.db,normal.id,'friend','shop');expect(w.cardId).toBe(silver.id);expect(w.balance).toBe(7);expect(w.rewardRule).toBe('balance');expect((await stampWallet(f.db,normal.id,'friend','shop')).balance).toBe(7);
});
it('発行後に最新設定から上がり先を外しても、発行時の次カードへ進める',async()=>{
 const {silver,normal}=await setup();const a=await saveStampCard(f.db,tenant,{name:'ノーマルA',active:true,accountIds:['shop'],expectedVersion:normal.version,settings:{...s,tier:'normal',completion:'next_card',nextCardId:silver.id},rewardRule:'milestone'},normal.id);
 await grantStamps(f.db,{cardId:normal.id,friendId:'friend',accountId:'shop',count:20,reason:'満杯',kind:'manual',actorId:'staff',requestId:'20'});
 await saveStampCard(f.db,tenant,{name:'新設定',active:true,accountIds:['shop'],expectedVersion:a.version,settings:{...s,tier:'normal',completion:'repeat'},rewardRule:'milestone'},normal.id);
 const w=await grantStamps(f.db,{cardId:normal.id,friendId:'friend',accountId:'shop',count:1,reason:'次の来店',kind:'manual',actorId:'staff',requestId:'next'});expect(w.cardId).toBe(silver.id);expect(w.balance).toBe(3);
});
it('未取得の上位カードを直接開いても、下位カードの古い設定版を先に受け取った扱いにしない',async()=>{
 const {silver,normal}=await setup();const a=await saveStampCard(f.db,tenant,{name:'Normal A',active:true,accountIds:['shop'],expectedVersion:normal.version,settings:{...s,completion:'next_card',nextCardId:silver.id},rewardRule:'milestone'},normal.id);
 await expect(stampWallet(f.db,silver.id,'friend','shop')).rejects.toMatchObject({status:409});expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_series_members').get()).toEqual({n:0});
 const changed=await saveStampCard(f.db,tenant,{name:'新しい設定',active:true,accountIds:['shop'],expectedVersion:a.version,settings:{...s,receiptBonus:7,completion:'next_card',nextCardId:silver.id},rewardRule:'milestone'},normal.id);
 const w=await stampWallet(f.db,normal.id,'friend','shop');expect(w.editionId).toBe(changed.editionId);expect(w.progress).toBe(7);
});

it('案Aから未保存の旧種類へ渡す押印にも期限を付け、次の押印で初回期限を延ばさない',async()=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
 const silver=await saveStampCard(f.db,tenant,{name:'シルバー',active:true,accountIds:['shop'],expectedVersion:0,settings:{...s,tier:'silver',receiptBonus:0,expiryBasis:'first_visit',expiryMonths:1}});
 const normal=await saveStampCard(f.db,tenant,{name:'Normal A',active:true,accountIds:['shop'],expectedVersion:0,rewardRule:'milestone',settings:{...s,completion:'next_card',nextCardId:silver.id}});
 const input={cardId:normal.id,friendId:'friend',accountId:'shop',count:23,reason:'来店',kind:'manual' as const,actorId:'staff',requestId:'first'};
 const first=await grantStamps(f.db,input);expect(first.cardId).toBe(silver.id);expect(first.expiresAt).toBe('2027-02-01T00:00:00.000Z');
 vi.setSystemTime(new Date('2027-01-16T00:00:00Z'));expect((await grantStamps(f.db,{...input,cardId:silver.id,count:1,requestId:'later'})).expiresAt).toBe(first.expiresAt);
 vi.setSystemTime(new Date('2027-02-02T00:00:00Z'));expect((await stampWallet(f.db,normal.id,'friend','shop')).balance).toBe(0);
});
it('上がり先を最新の設定から外して後で案A保存しても、受領済みの上位カードを隠さない',async()=>{
 const {silver,normal}=await setup();await grantStamps(f.db,{cardId:normal.id,friendId:'friend',accountId:'shop',count:20,reason:'旧来店',kind:'manual',actorId:'staff',requestId:'old20'});
 const r=await offerStampReward(f.db,normal.id,'friend','shop','goal','last');await useStampReward(f.db,r.id,'friend','shop','staff','1234');
 await grantStamps(f.db,{cardId:silver.id,friendId:'friend',accountId:'shop',count:5,reason:'シルバー来店',kind:'manual',actorId:'staff',requestId:'silver5'});
 const saved=await saveStampCard(f.db,tenant,{name:'新ノーマル',active:true,accountIds:['shop'],expectedVersion:normal.version,settings:{...s,completion:'next_card',nextCardId:silver.id},rewardRule:'milestone'},normal.id);
 await saveStampCard(f.db,tenant,{name:'ノーマルの次回以降は繰返す',active:true,accountIds:['shop'],expectedVersion:saved.version,settings:{...s,completion:'repeat'},rewardRule:'milestone'},normal.id);
 await saveStampCard(f.db,tenant,{name:'新シルバー',active:true,accountIds:['shop'],expectedVersion:silver.version,settings:s,rewardRule:'milestone'},silver.id);
 const current=await stampWallet(f.db,normal.id,'friend','shop');expect(current.cardId).toBe(silver.id);expect(current.rewardRule).toBe('milestone');expect(current.progress).toBe(7);expect(current.balance).toBe(7);
 expect((await stampWallet(f.db,silver.id,'friend','shop')).balance).toBe(7);expect(f.raw.prepare('SELECT COUNT(DISTINCT program_id) n FROM visit_stamp_series_members').get()).toEqual({n:1});
});
it('系列の保存を読み込んだ後で上位の設定版が変わったら、旧財布の固定も保存全体も戻す',async()=>{
 const {silver,normal}=await setup();await grantStamps(f.db,{cardId:normal.id,friendId:'friend',accountId:'shop',count:20,reason:'旧来店',kind:'manual',actorId:'staff',requestId:'old20'});
 const r=await offerStampReward(f.db,normal.id,'friend','shop','goal','last');await useStampReward(f.db,r.id,'friend','shop','staff','1234');
 const before=f.raw.prepare('SELECT * FROM visit_stamp_wallets ORDER BY card_id').all(),batch=f.db.batch.bind(f.db);let changed=false;
 f.db.batch=async<T>(statements:D1PreparedStatement[])=>{if(!changed){changed=true;f.raw.prepare("UPDATE visit_stamp_cards SET version=version+1,name='別の保存' WHERE id=?").run(silver.id);}return batch<T>(statements);};
 await expect(saveStampCard(f.db,tenant,{name:'新ノーマル',active:true,accountIds:['shop'],expectedVersion:normal.version,settings:{...s,completion:'next_card',nextCardId:silver.id},rewardRule:'milestone'},normal.id)).rejects.toMatchObject({status:409});
 expect(changed).toBe(true);expect(f.raw.prepare('SELECT * FROM visit_stamp_wallets ORDER BY card_id').all()).toEqual(before);
 expect(f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_series_members').get()).toEqual({n:0});expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_cards WHERE reward_rule='milestone'").get()).toEqual({n:0});
});
