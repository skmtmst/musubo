import {beforeEach,afterEach,describe,it,expect} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import type {VisitStampSettings} from '@line-crm/shared';
import {saveStampCard,stampWallet,grantStamps,setStampPin,offerStampReward,useStampReward,stampPinStatuses,revokeStampWallet,currentStampTier,currentStampTierCardId,stampTierPassed} from './visit-stamps.js';
const tenant='00000000-0000-4000-8000-000000000001';let fixture:SqliteD1;
const base:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10,firstVisitBonus:0,expiryMonths:null,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'goal',name:'デザート',stamps:2}]};
let normal:string,silver:string;
beforeEach(async()=>{fixture=createTestD1();fixture.raw.prepare(`INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id,login_channel_id) VALUES('shop','試験店','ch','unused','token',?,'login')`).run(tenant);
 fixture.raw.prepare(`INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-test','shop')`).run();
 fixture.raw.prepare(`INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','unused-key',?)`).run(tenant);
 silver=(await saveStampCard(fixture.db,tenant,{name:'シルバー',active:true,settings:{...base,tier:'silver'},accountIds:['shop'],expectedVersion:0})).id;
 normal=(await saveStampCard(fixture.db,tenant,{name:'ノーマル',active:true,settings:{...base,tier:'normal',completion:'next_card',nextCardId:silver,upgradeAfterGoals:2},accountIds:['shop'],expectedVersion:0})).id;
 await setStampPin(fixture.db,'shop','staff','1234');
});
afterEach(()=>fixture.raw.close());
let n=0;
const goal=async()=>{n++;await grantStamps(fixture.db,{cardId:normal,friendId:'friend',accountId:'shop',count:2,reason:'来店',actorId:'staff',requestId:`g${n}`,kind:'manual'});
 const offer=await offerStampReward(fixture.db,normal,'friend','shop','goal',`o${n}`);return useStampReward(fixture.db,offer.id,'friend','shop','staff','1234');};
const silverWallets=()=>(fixture.raw.prepare('SELECT COUNT(*) AS n FROM visit_stamp_wallets WHERE card_id=?').get(silver) as {n:number}).n;
describe('来店スタンプのカードの種類',()=>{
 it('決めた回数ゴールしたときだけ次の種類へ上がる（1回目は上がらず、2回目で上がる）',async()=>{
  expect((await goal()).nextCardId).toBeUndefined();expect(silverWallets()).toBe(0);
  expect((await goal()).nextCardId).toBe(silver);expect(silverWallets()).toBe(1);
  expect((await stampWallet(fixture.db,silver,'friend','shop')).balance).toBe(0);
 });
 it('種類と上がるまでの回数は決まった範囲だけ保存できる',async()=>{
  await expect(saveStampCard(fixture.db,tenant,{name:'x',active:true,settings:{...base,tier:'platinum' as never},accountIds:['shop'],expectedVersion:0})).rejects.toThrow('種類');
  await expect(saveStampCard(fixture.db,tenant,{name:'x',active:true,settings:{...base,upgradeAfterGoals:0},accountIds:['shop'],expectedVersion:0})).rejects.toThrow('1〜100');
 });
 it('店が失効させると残りが0になり、使っていない特典は取り消され、同じ依頼は1回だけ',async()=>{
  await grantStamps(fixture.db,{cardId:normal,friendId:'friend',accountId:'shop',count:3,reason:'来店',actorId:'staff',requestId:'r1',kind:'manual'});
  await offerStampReward(fixture.db,normal,'friend','shop','goal','pending');
  const input={cardId:normal,friendId:'friend',accountId:'shop',actorId:'staff',requestId:'revoke-1'};
  expect(await revokeStampWallet(fixture.db,input)).toEqual({cardId:normal,friendId:'friend',revoked:3});
  expect(await revokeStampWallet(fixture.db,input)).toEqual({cardId:normal,friendId:'friend',revoked:3});
  expect((await stampWallet(fixture.db,normal,'friend','shop')).balance).toBe(0);
  expect(fixture.raw.prepare("SELECT status FROM visit_stamp_redemptions WHERE request_id='pending'").get()).toEqual({status:'cancelled'});
  expect(fixture.raw.prepare("SELECT COUNT(*) AS n FROM visit_stamp_entries WHERE kind='expire'").get()).toEqual({n:1});
  await expect(revokeStampWallet(fixture.db,{...input,accountId:'other'})).rejects.toThrow();
 });
 it('暗証番号は設定済みかだけを返し、番号の手がかりは返さない',async()=>{
  const rows=await stampPinStatuses(fixture.db,'shop');
  expect(rows).toEqual([{staffId:'staff',configured:true,locked:false}]);
  expect(JSON.stringify(rows)).not.toMatch(/salt|hash|1234/);
  expect(await stampPinStatuses(fixture.db,'other')).toEqual([]);
 });
 it('上がったあとは今の種類に押し、前の種類は「上がった後」として扱う',async()=>{
  expect(await currentStampTier(fixture.db,normal,'friend')).toEqual({cardId:normal,cardName:'ノーマル',tier:'normal',balance:0,slots:null,hasWallet:false});
  await goal();await goal();
  expect(await stampTierPassed(fixture.db,normal,'friend')).toBe(true);
  expect(await stampTierPassed(fixture.db,silver,'friend')).toBe(false);
  expect(await currentStampTierCardId(fixture.db,normal,'friend')).toBe(silver);
  await grantStamps(fixture.db,{cardId:silver,friendId:'friend',accountId:'shop',count:3,reason:'来店',actorId:'staff',requestId:'s1',kind:'manual'});
  expect(await currentStampTier(fixture.db,normal,'friend')).toMatchObject({cardId:silver,tier:'silver',balance:3,hasWallet:true});
 });
 it('種類を使わないカードは今のまま（次のカードがあっても上がった扱いにしない）',async()=>{
  const plainNext=(await saveStampCard(fixture.db,tenant,{name:'次',active:true,settings:base,accountIds:['shop'],expectedVersion:0})).id;
  const plain=(await saveStampCard(fixture.db,tenant,{name:'前',active:true,settings:{...base,completion:'next_card',nextCardId:plainNext},accountIds:['shop'],expectedVersion:0})).id;
  await stampWallet(fixture.db,plain,'friend','shop');
  expect(await stampTierPassed(fixture.db,plain,'friend')).toBe(false);
  expect(await currentStampTierCardId(fixture.db,plain,'friend')).toBe(plain);
 });
});
