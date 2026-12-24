import {readFileSync} from 'node:fs';
import {Miniflare} from 'miniflare';
import {afterAll,beforeAll,expect,it} from 'vitest';
import type {VisitStampSettings} from '@line-crm/shared';
import {saveStampCard,grantStamps} from './visit-stamps.js';
import {saveStampCardWithNextTier,STAMP_CHAIN_LIMIT} from './visit-stamp-definition-save.js';

/* 次のカードの鎖の確かめ（再帰の読み取り）を、実 D1 の上で動かす。条件は batch の先頭の文の中にあり、上限まで たどる。 */
const tenant='00000000-0000-4000-8000-000000000001';
const base:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:1,firstVisitBonus:0,expiryMonths:null,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'reward',name:'特典',stamps:1}]};
let mf:Miniflare,db:D1Database;
beforeAll(async()=>{
 mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB']});
 db=await mf.getD1Database('DB') as unknown as D1Database;
 const sql=readFileSync(new URL('../../../../packages/db/bootstrap.sql',import.meta.url),'utf8');
 const statements=sql.split('\n').filter(line=>!line.trimStart().startsWith('--')).reduce<string[]>((result,line)=>{
  result[result.length-1]+=`\n${line}`;if(line.trimEnd().endsWith(';'))result.push('');return result;
 },['']).map(s=>s.trim()).filter(Boolean);
 for(let i=0;i<statements.length;i+=50)await db.batch(statements.slice(i,i+50).map(s=>db.prepare(s)));
 await db.prepare("INSERT OR IGNORE INTO tenants(id,name) VALUES(?,'試験')").bind(tenant).run().catch(()=>undefined);
 await db.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id,login_channel_id) VALUES('shop','shop','shop','unused','token',?,'login-shop')").bind(tenant).run();
},120000);
afterAll(async()=>{await mf?.dispose()});
const card=(name:string,settings:VisitStampSettings=base)=>saveStampCard(db,tenant,{name,accountIds:['shop'],active:true,expectedVersion:0,settings});
const link=(next:string):VisitStampSettings=>({...base,completion:'next_card',nextCardId:next});

it('実 D1：次の種類の口と ふだんの保存の両方で、鎖の条件つきの文が動き、循環になる保存は書かない',async()=>{
 const a=await card('A');const c=await card('C');
 // C→A にしてから、A の次の種類の次を C にすると A→B→C→A。先頭の文が0件で 409。
 await saveStampCard(db,tenant,{name:'C',accountIds:['shop'],active:true,expectedVersion:c.version,settings:link(a.id)},c.id);
 await expect(saveStampCardWithNextTier(db,tenant,{id:a.id},{name:'A',accountIds:['shop'],active:true,expectedVersion:a.version,settings:{...base,tier:'normal',completion:'next_card',nextCardId:null}},
  {name:'B',accountIds:['shop'],active:true,expectedVersion:0,settings:{...link(c.id),tier:'silver'}})).rejects.toMatchObject({message:'次のカードが循環しています。別のカードを選んでください'});
 const d=await card('D');
 await expect(saveStampCard(db,tenant,{name:'A',accountIds:['shop'],active:true,expectedVersion:a.version,settings:link(d.id)},a.id)).resolves.toMatchObject({id:a.id});
},120000);

/** start から長さ length の鎖にする（start→k2→…）。50 枚を超える鎖は保存の口では作れないので、表へ直接書く。末尾の id を返す。 */
async function chainFrom(start:string,length:number):Promise<string>{
 let tail=start;
 for(let i=2;i<=length;i++){
  const id=crypto.randomUUID();
  await db.batch([db.prepare('INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active) VALUES(?,?,?,?,1)').bind(id,tenant,`鎖${i}`,JSON.stringify(base)),
   db.prepare("INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) VALUES(?,'shop')").bind(id),
   db.prepare("UPDATE visit_stamp_cards SET settings_json=json_set(settings_json,'$.completion','next_card','$.nextCardId',?) WHERE id=?").bind(id,tail)]);
  tail=id;
 }
 return tail;
}
const LONG=`続くカードが多すぎます。${STAMP_CHAIN_LIMIT}種類までにしてください`;
const newCard=(target:D1Database,next:string)=>saveStampCard(target,tenant,{name:'新しいカード',accountIds:['shop'],active:true,expectedVersion:0,settings:link(next)});
const nextTier=async(target:D1Database,next:string)=>{const p=await card('元カード');return saveStampCardWithNextTier(target,tenant,{id:p.id},{name:'元カード',accountIds:['shop'],active:true,expectedVersion:p.version,settings:{...base,tier:'normal',completion:'next_card',nextCardId:null,upgradeAfterGoals:1}},
 {name:'次の種類',accountIds:['shop'],active:true,expectedVersion:0,settings:{...link(next),tier:'silver'}});};
for(const [name,run,added] of [['新しいカードの保存（1枚足す）',newCard,1],['次の種類の口（2枚足す）',nextTier,2]] as const){
 for(const total of [STAMP_CHAIN_LIMIT,STAMP_CHAIN_LIMIT+1,STAMP_CHAIN_LIMIT+2]){
  it(`実 D1：${name}で、合わせて ${total} 枚は${total<=STAMP_CHAIN_LIMIT?'通る':'上限を超えるので断る（循環なしと扱わない）'}`,async()=>{
   const head=await card(`${name}${total}`);await chainFrom(head.id,total-added);
   if(total<=STAMP_CHAIN_LIMIT)await expect(run(db,head.id)).resolves.toBeTruthy();
   else await expect(run(db,head.id)).rejects.toMatchObject({status:400,message:LONG});
  },120000);
 }
 it(`実 D1：${name}で、検査の時は ${STAMP_CHAIN_LIMIT} 枚でも、batch の前に1枚伸びたら何も書かずに 409`,async()=>{
  const head=await card(`${name}伸びる`);const tail=await chainFrom(head.id,STAMP_CHAIN_LIMIT-added);let done=false;
  const raced=new Proxy(db,{get(target,key){
   if(key==='batch')return async(s:D1PreparedStatement[])=>{if(!done){done=true;await chainFrom(tail,2);}return target.batch(s);};
   const value=(target as unknown as Record<PropertyKey,unknown>)[key];return typeof value==='function'?(value as (...x:unknown[])=>unknown).bind(target):value;
  }});
  const before=await db.prepare("SELECT COUNT(*) AS n FROM visit_stamp_cards WHERE name IN ('新しいカード','次の種類')").first<{n:number}>();
  await expect(run(raced,head.id)).rejects.toMatchObject({status:409});
  expect(await db.prepare("SELECT COUNT(*) AS n FROM visit_stamp_cards WHERE name IN ('新しいカード','次の種類')").first<{n:number}>()).toEqual(before);
 },120000);
}

it('実 D1：検査の後・batch の前に C を「次は A」に変える割り込みでも、先頭の文の条件で何も書かずに 409',async()=>{
 const a=await card('A2');const c=await card('C2');let done=false;
 const raced=new Proxy(db,{get(target,key){
  if(key==='batch')return async(s:D1PreparedStatement[])=>{if(!done){done=true;await saveStampCard(db,tenant,{name:'C2',accountIds:['shop'],active:true,expectedVersion:c.version,settings:link(a.id)},c.id);}return target.batch(s);};
  const value=(target as unknown as Record<PropertyKey,unknown>)[key];return typeof value==='function'?(value as (...x:unknown[])=>unknown).bind(target):value;
 }});
 await expect(saveStampCard(raced,tenant,{name:'A2',accountIds:['shop'],active:true,expectedVersion:a.version,settings:link(c.id)},a.id)).rejects.toMatchObject({status:409});
 expect(await db.prepare('SELECT version,settings_json FROM visit_stamp_cards WHERE id=?').bind(a.id).first()).toMatchObject({version:a.version,settings_json:JSON.stringify(base)});
},120000);

it(`実 D1：本物の保存で組んだ ${STAMP_CHAIN_LIMIT} 枚の紙のカードの鎖で、押印が上限の中で通る（問い合わせの数を数える）`,async()=>{
 await db.batch([db.prepare("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('chain-friend','U-chain','shop')"),
  db.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('chain-staff','店員','admin','unused',?)").bind(tenant)]);
 const ms:VisitStampSettings={...base,slotCount:2,expiryBasis:'none',rewards:[{id:'r2',name:'特典',stamps:2}]};
 const save=(name:string,settings:VisitStampSettings,id?:string,version=0)=>saveStampCard(db,tenant,{name,rewardRule:'milestone',accountIds:['shop'],active:true,expectedVersion:version,settings},id);
 let prev=await save('押印の鎖1',ms);const head=prev.id;
 for(let i=2;i<=STAMP_CHAIN_LIMIT;i++){const c=await save(`押印の鎖${i}`,ms);await save(`押印の鎖${i-1}`,{...ms,completion:'next_card',nextCardId:c.id,upgradeAfterGoals:1},prev.id,prev.version);prev=c;}
 let queries=0;
 const counted=new Proxy(db,{get(target,key){const value=(target as unknown as Record<PropertyKey,unknown>)[key];
  if(key==='prepare')return (sql:string)=>{queries++;return (value as (s:string)=>D1PreparedStatement).call(target,sql);};
  return typeof value==='function'?(value as (...x:unknown[])=>unknown).bind(target):value;}});
 await expect(grantStamps(counted,{cardId:head,friendId:'chain-friend',accountId:'shop',count:1,requestId:'chain-grant',kind:'manual',reason:'来店',actorId:'chain-staff'})).resolves.toBeTruthy();
 // 押印は鎖を全部たどる（1枚あたり数回）。50 枚で約 600 回。D1 の1回の呼び出しの上限（1000）の中に収まること。
 expect(queries).toBeLessThan(1000);
},300000);
