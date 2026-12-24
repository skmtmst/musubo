import {readFileSync} from 'node:fs';
import {Miniflare} from 'miniflare';
import {afterAll,beforeAll,expect,it} from 'vitest';
import type {VisitStampSettings} from '@line-crm/shared';
import {saveStampCard} from './visit-stamps.js';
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
  {name:'B',accountIds:['shop'],active:true,expectedVersion:0,settings:{...link(c.id),tier:'silver'}})).rejects.toMatchObject({message:'次のカードが循環しています'});
 const d=await card('D');
 await expect(saveStampCard(db,tenant,{name:'A',accountIds:['shop'],active:true,expectedVersion:a.version,settings:link(d.id)},a.id)).resolves.toMatchObject({id:a.id});
},120000);

it(`実 D1：${STAMP_CHAIN_LIMIT} 枚の鎖の先も1回の問い合わせでたどり、上限で止める`,async()=>{
 const ids:string[]=[];for(let i=0;i<=STAMP_CHAIN_LIMIT;i++)ids.push((await card(`鎖${i}`)).id);
 for(let i=ids.length-2;i>=1;i--)await saveStampCard(db,tenant,{name:`鎖${i}`,accountIds:['shop'],active:true,expectedVersion:1,settings:link(ids[i+1])},ids[i]);
 await expect(saveStampCard(db,tenant,{name:'先頭',accountIds:['shop'],active:true,expectedVersion:1,settings:link(ids[1])},ids[0])).rejects.toMatchObject({message:'次のカードが循環しています'});
},120000);

it('実 D1：検査の後・batch の前に C を「次は A」に変える割り込みでも、先頭の文の条件で何も書かずに 409',async()=>{
 const a=await card('A2');const c=await card('C2');let done=false;
 const raced=new Proxy(db,{get(target,key){
  if(key==='batch')return async(s:D1PreparedStatement[])=>{if(!done){done=true;await saveStampCard(db,tenant,{name:'C2',accountIds:['shop'],active:true,expectedVersion:c.version,settings:link(a.id)},c.id);}return target.batch(s);};
  const value=(target as unknown as Record<PropertyKey,unknown>)[key];return typeof value==='function'?(value as (...x:unknown[])=>unknown).bind(target):value;
 }});
 await expect(saveStampCard(raced,tenant,{name:'A2',accountIds:['shop'],active:true,expectedVersion:a.version,settings:link(c.id)},a.id)).rejects.toMatchObject({status:409});
 expect(await db.prepare('SELECT version,settings_json FROM visit_stamp_cards WHERE id=?').bind(a.id).first()).toMatchObject({version:a.version,settings_json:JSON.stringify(base)});
},120000);
