import {describe,it,expect,beforeEach,afterEach} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {saveStampCard} from './visit-stamps.js';
import {saveStampCardWithNextTier,STAMP_CHAIN_LIMIT} from './visit-stamp-definition-save.js';
import {stampProgramCards} from './visit-stamp-definition-read.js';
import type {VisitStampSettings} from '@line-crm/shared';

/*
 * つながるカードの全体（上流の最長の経路＋保存で足す枚数＋下流）は 50 枚まで。押印などは鎖を全部たどるので、長さを増やす保存だけを断る。
 * 鎖は本物の保存（末尾へ1枚ずつ足す）で組む。全体の枚数は押印と同じ stampProgramCards で数える。
 */
const tenant='00000000-0000-4000-8000-000000000001';
const base:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:1,firstVisitBonus:0,expiryMonths:null,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'reward',name:'特典',stamps:1}]};
const ms:VisitStampSettings={...base,slotCount:10};
const TOO_LONG=`続くカードが多すぎます。${STAMP_CHAIN_LIMIT}種類までにしてください`;
let f:SqliteD1;
beforeEach(()=>{
 f=createTestD1({now:()=>new Date()});
 f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id,login_channel_id) VALUES('shop','shop','shop','unused','token',?,'login-shop')").run(tenant);
});
afterEach(()=>{f.raw.close();});

type Card={id:string;milestone:boolean};
const settingsOf=(milestone:boolean,next?:string):VisitStampSettings=>({...(milestone?ms:base),...(next?{completion:'next_card' as const,nextCardId:next}:{})});
const version=(id:string)=>(f.raw.prepare('SELECT c.version FROM visit_stamp_cards c JOIN visit_stamp_cards o ON COALESCE(c.series_id,c.id)=COALESCE(o.series_id,o.id) AND c.is_current=1 WHERE o.id=?').get(id) as {version:number}).version;
async function make(name:string,milestone=false,next?:string):Promise<Card>{
 const c=await saveStampCard(f.db,tenant,{name,accountIds:['shop'],active:true,expectedVersion:0,settings:settingsOf(milestone,next),...(milestone?{rewardRule:'milestone' as const}:{})});
 return {id:c.id,milestone};
}
/** 今の版で、次のカードを next にして（無ければ外して）保存する。 */
function link(card:Card,next:string|undefined,db:D1Database=f.db,name='つないだ'){
 return saveStampCard(db,tenant,{name,accountIds:['shop'],active:true,expectedVersion:version(card.id),settings:settingsOf(card.milestone,next),...(card.milestone?{rewardRule:'milestone' as const}:{})},card.id);
}
/** 本物の保存で n 枚の鎖を組む（新しいカードを作り、それまでの末尾をそこへつなぐ）。先頭から順の id。 */
async function chain(n:number,milestone=false,label='鎖'):Promise<Card[]>{
 const cards=[await make(`${label}1`,milestone)];
 for(let i=2;i<=n;i++){const c=await make(`${label}${i}`,milestone);await link(cards[i-2],c.id);cards.push(c);}
 return cards;
}
const total=async(id:string)=>(await stampProgramCards(f.db,id)).length;
function interrupting(before:()=>Promise<unknown>):D1Database{
 let done=false;
 return new Proxy(f.db,{get(target,key){
  if(key==='batch')return async(statements:D1PreparedStatement[])=>{if(!done){done=true;await before();}return target.batch(statements);};
  const value=(target as unknown as Record<PropertyKey,unknown>)[key];return typeof value==='function'?(value as (...x:unknown[])=>unknown).bind(target):value;
 }});
}
const nextTierOn=(parent:Card,db:D1Database=f.db,next?:string)=>saveStampCardWithNextTier(db,tenant,{id:parent.id},
 {name:'元カード',accountIds:['shop'],active:true,expectedVersion:version(parent.id),settings:{...base,tier:'normal',completion:'next_card',nextCardId:null,upgradeAfterGoals:1}},
 {name:'次の種類',accountIds:['shop'],active:true,expectedVersion:0,settings:{...base,tier:'silver',...(next?{completion:'next_card' as const,nextCardId:next}:{})}});

describe.each([['残高の決まり',false],['紙のカードの決まり',true]] as const)('%s',(_kind,milestone)=>{
 it(`2枚の末尾を別の鎖の先頭へつなぐ：合わせて ${STAMP_CHAIN_LIMIT} 枚は通り、${STAMP_CHAIN_LIMIT+1} 枚は断る`,async()=>{
  const ok=await chain(STAMP_CHAIN_LIMIT-2,milestone,'下48-');const b1=await make('上B1',milestone);await make('上A1',milestone,b1.id);
  await link(b1,ok[0].id);expect(await total(b1.id)).toBe(STAMP_CHAIN_LIMIT);
  const long=await chain(STAMP_CHAIN_LIMIT-1,milestone,'下49-');const b2=await make('上B2',milestone);await make('上A2',milestone,b2.id);
  await expect(link(b2,long[0].id)).rejects.toMatchObject({status:400,message:TOO_LONG});
  expect(await total(b2.id)).toBe(2);
 },120000);
 it(`${STAMP_CHAIN_LIMIT} 枚の末尾へもう1枚つなぐ保存は断る（${STAMP_CHAIN_LIMIT} 枚まではつなげる）`,async()=>{
  const cards=await chain(STAMP_CHAIN_LIMIT,milestone);expect(await total(cards[0].id)).toBe(STAMP_CHAIN_LIMIT);
  const z=await make('足す',milestone);
  await expect(link(cards.at(-1)!,z.id)).rejects.toMatchObject({status:400,message:TOO_LONG});
  expect(await total(cards[0].id)).toBe(STAMP_CHAIN_LIMIT);
 },120000);
 it('保存の直前に上流が足されたら、保存は何も書かずに 409（どちらの順でも、全体は 50 枚を超えない）',async()=>{
  // A→下49 の保存の検査の後に B→A が入る。
  const down=await chain(STAMP_CHAIN_LIMIT-1,milestone,'下');const a=await make('A',milestone);const b=await make('B',milestone);
  await expect(link(a,down[0].id,interrupting(()=>link(b,a.id)))).rejects.toMatchObject({status:409});
  expect(await total(a.id)).toBe(2);
  // B→A の保存の検査の後に A→下49 が入る。
  const down2=await chain(STAMP_CHAIN_LIMIT-1,milestone,'下2-');const a2=await make('A2',milestone);const b2=await make('B2',milestone);
  await expect(link(b2,a2.id,interrupting(()=>link(a2,down2[0].id)))).rejects.toMatchObject({status:409});
  expect(await total(a2.id)).toBe(STAMP_CHAIN_LIMIT);
 },120000);
});

describe('残高の決まりだけ（上流の枝分かれ・2枚足す道）',()=>{
 it('上流が枝分かれする時は最長の経路で数える（10枚と40枚の枝の下に、9枚は通り10枚は断る）',async()=>{
  const c=await make('合流');
  for(const [n,label] of [[10,'短い枝'],[40,'長い枝']] as const){const branch=await chain(n,false,label);await link(branch.at(-1)!,c.id);}
  const nine=await chain(9,false,'下9-');const ten=await chain(10,false,'下10-');
  await expect(link(c,ten[0].id)).rejects.toMatchObject({status:400,message:TOO_LONG});
  await expect(link(c,nine[0].id)).resolves.toBeTruthy();
 },120000);
 it(`次の種類の口は元カードと次の種類の2枚で数える：末尾に足して ${STAMP_CHAIN_LIMIT} 枚は通り、${STAMP_CHAIN_LIMIT+1} 枚は断る`,async()=>{
  // 末尾のカードを元カードにすると、元カードはもう鎖にあるので1枚増える。
  const ok=await chain(STAMP_CHAIN_LIMIT-1,false,'49-');await expect(nextTierOn(ok.at(-1)!)).resolves.toBeTruthy();expect(await total(ok[0].id)).toBe(STAMP_CHAIN_LIMIT);
  const long=await chain(STAMP_CHAIN_LIMIT,false,'50-');
  await expect(nextTierOn(long.at(-1)!)).rejects.toMatchObject({status:400,message:TOO_LONG});
  expect(await total(long[0].id)).toBe(STAMP_CHAIN_LIMIT);
 },120000);
 it(`新しい元カードと次の種類を一緒に作り、${STAMP_CHAIN_LIMIT-2} 枚の鎖へつなぐ（2枚足して ${STAMP_CHAIN_LIMIT} 枚）は通り、${STAMP_CHAIN_LIMIT-1} 枚の鎖へは断る`,async()=>{
  const create=(next:string)=>saveStampCardWithNextTier(f.db,tenant,{newId:crypto.randomUUID()},
   {name:'新しい元カード',accountIds:['shop'],active:true,expectedVersion:0,settings:{...base,tier:'normal',completion:'next_card',nextCardId:null,upgradeAfterGoals:1}},
   {name:'次の種類',accountIds:['shop'],active:true,expectedVersion:0,settings:{...base,tier:'silver',completion:'next_card',nextCardId:next}});
  const ok=await chain(STAMP_CHAIN_LIMIT-2,false,'48-');const made=await create(ok[0].id);expect(await total(made.card.id)).toBe(STAMP_CHAIN_LIMIT);
  const long=await chain(STAMP_CHAIN_LIMIT-1,false,'49-');
  await expect(create(long[0].id)).rejects.toMatchObject({status:400,message:TOO_LONG});
 },120000);
 it('次の種類の口の検査の後に上流が足されたら、何も書かずに 409',async()=>{
  const cards=await chain(STAMP_CHAIN_LIMIT-1,false,'49-');const top=await make('上');
  await expect(nextTierOn(cards.at(-1)!,interrupting(()=>link(top,cards[0].id)))).rejects.toMatchObject({status:409});
  expect(await total(top.id)).toBe(STAMP_CHAIN_LIMIT);
 },120000);
});

describe('すでに 50 枚を超えている鎖（ふつうは無い）：長さを増やさない保存は通し、増やす保存だけ断る',()=>{
 /** 正規の保存では作れないので、60 枚の鎖を表へ直接書く。 */
 function overChain(n:number):Card[]{
  const ids=Array.from({length:n},()=>crypto.randomUUID());
  ids.forEach((id,i)=>{
   f.raw.prepare('INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active) VALUES(?,?,?,?,1)').run(id,tenant,`長い鎖${i+1}`,JSON.stringify(settingsOf(false,ids[i+1])));
   f.raw.prepare("INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) VALUES(?,'shop')").run(id);
  });
  return ids.map(id=>({id,milestone:false}));
 }
 it('途中のカードの名前だけ変える・先頭を変える・つなぐ先を外す・短くするは通る',async()=>{
  const cards=overChain(60);
  await expect(link(cards[29],cards[30].id,f.db,'名前だけ変えた')).resolves.toBeTruthy();
  await expect(link(cards[0],cards[1].id,f.db,'先頭の名前')).resolves.toBeTruthy();
  await expect(link(cards[29],cards[39].id)).resolves.toBeTruthy();
  await expect(link(cards[59],undefined)).resolves.toBeTruthy();
  const z=await make('短い先');await expect(link(cards[20],z.id)).resolves.toBeTruthy();
 },120000);
 it('末尾へ足す・長い先へつなぎ替える・次の種類を足すは断る',async()=>{
  const cards=overChain(60);const z=await make('足す');
  await expect(link(cards[59],z.id)).rejects.toMatchObject({status:400,message:TOO_LONG});
  const other=await chain(5,false,'別');
  await expect(link(cards[57],other[0].id)).rejects.toMatchObject({status:400,message:TOO_LONG});
  await expect(nextTierOn(cards[59])).rejects.toMatchObject({status:400,message:TOO_LONG});
 },120000);
 it('上流か下流をたどれる上限（100枚）に届く時は数えきれないので、長さを見る保存は断る。つなぐ先を外す保存は長さを見ないので通り、鎖を短くできる',async()=>{
  const cards=overChain(120);
  // 110 枚目は上流が 109 枚、先頭は下流が 100 枚で止まる。真ん中（上流 59・下流 60）は届かないので、長さを増やさなければ通る。
  await expect(link(cards[109],cards[110].id,f.db,'名前だけ変えた')).rejects.toMatchObject({status:400,message:TOO_LONG});
  await expect(link(cards[0],cards[1].id,f.db,'先頭の名前')).rejects.toMatchObject({status:400,message:TOO_LONG});
  await expect(link(cards[59],cards[60].id,f.db,'真ん中の名前')).resolves.toBeTruthy();
  await expect(link(cards[109],undefined)).resolves.toBeTruthy();
 },120000);
});
