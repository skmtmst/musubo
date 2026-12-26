import {readFileSync} from 'node:fs';
import {Miniflare} from 'miniflare';
import {afterAll,beforeAll,expect,it} from 'vitest';
import type {VisitStampEntry} from '@line-crm/shared';
import {withLegacyRefunds} from './visit-stamp-legacy-refunds.js';

let mf:Miniflare,db:D1Database;
beforeAll(async()=>{
 mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB']});
 db=await mf.getD1Database('DB') as unknown as D1Database;
 const sql=readFileSync(new URL('../../../../packages/db/bootstrap.sql',import.meta.url),'utf8');
 const statements=sql.split('\n').filter(line=>!line.trimStart().startsWith('--')).reduce<string[]>((result,line)=>{
  result[result.length-1]+=`\n${line}`;if(line.trimEnd().endsWith(';'))result.push('');return result;
 },['']).map(s=>s.trim()).filter(Boolean);
 for(let i=0;i<statements.length;i+=50)await db.batch(statements.slice(i,i+50).map(s=>db.prepare(s)));
},120000);
afterAll(async()=>{await mf?.dispose()});

const entry=(i:number):VisitStampEntry=>({id:`r-${i}`,cardId:'c',friendId:'f',accountId:'shop',kind:'reverse',delta:1,actorId:null,reason:'返却',createdAt:'2026-12-01T00:00:00Z',originalId:null});

it('実D1（1文100変数まで）でも、返却の候補200件の印を1回の問い合わせで読める',async()=>{
 const probe=Array.from({length:101},()=>'?').join(',');
 await expect(db.prepare(`SELECT ${probe}`).bind(...Array.from({length:101},(_,i)=>i)).all()).rejects.toThrow();
 const items=Array.from({length:200},(_,i)=>entry(i));
 await expect(withLegacyRefunds(db,'shop',items)).resolves.toEqual(items);
},120000);
