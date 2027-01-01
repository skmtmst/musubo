import { expect, it } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge } from './tenant-data-purge.js';
const NOW='2026-06-01T00:00:00.000Z';
it.each<[number,number,boolean]>([[500,1000,false],[1100,1000,false],[500,1000,true]])('振込データ%s件・1回の上限%s',async(n,limit,removed)=>{
  const sq=createTestD1({foreignKeys:true});const raw=sq.raw;
  raw.prepare("INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES('t','会社','canceled','2026-01-01T00:00:00.000Z')").run();
  raw.prepare("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a','c','店','x','x','t')").run();
  const fill=(table:string,row:Record<string,unknown>)=>{for(const c of raw.prepare(`PRAGMA table_info(${table})`).all() as any[])if(c.notnull&&c.dflt_value==null&&!(c.name in row))row[c.name]=/INT|REAL/.test(c.type)?1:/_at$|period/.test(c.name)?NOW:`${table}-${row.id}-${c.name}`;const k=Object.keys(row);raw.prepare(`INSERT INTO ${table}(${k.join(',')}) VALUES(${k.map(()=>'?').join(',')})`).run(...k.map(x=>row[x]));};
  const files=new Set<string>();
  raw.pragma('foreign_keys = OFF');raw.exec('BEGIN');
  for(let i=0;i<n;i++){fill('affiliate_settlements',{id:`s${i}`,organization_id:'t',line_account_id:'a',state:'closed'});fill('affiliate_payout_batches',{id:`b${i}`,organization_id:'t',line_account_id:'a',settlement_id:`s${i}`,state:'exported',bank_format:'zengin_csv',export_object_key:`affiliate-payouts/a/b${i}-f.csv`});files.add(`affiliate-payouts/a/b${i}-f.csv`);}
  raw.exec('COMMIT');raw.pragma('foreign_keys = ON');
  if(removed){raw.pragma('foreign_keys = OFF');raw.exec("DELETE FROM line_accounts WHERE id='a'");raw.pragma('foreign_keys = ON');}
  let used=0,list=0,del=0,d1=0;const hit=()=>{if(++used>limit)throw new Error('Too many subrequests');};
  const wrap=(s:any):any=>new Proxy(s,{get(t,p){if(['all','first','run','raw'].includes(String(p)))return(...a:any[])=>{hit();d1++;return t[p](...a);};if(p==='bind')return(...a:any[])=>{const x=wrap(t.bind(...a));x.__raw;return x;};if(p==='__raw')return t;return Reflect.get(t,p);}});
  const DB:any=new Proxy(sq.db,{get(t:any,p){if(p==='prepare')return(q:string)=>wrap(t.prepare(q));if(p==='batch')return(x:any[])=>{hit();d1++;return t.batch(x.map(y=>y.__raw??y));};return Reflect.get(t,p);}});
  const IMAGES:any={list:async({prefix,cursor,limit:pageLimit}:any)=>{hit();list++;expect(pageLimit).toBe(1000);const keys=[...files].filter(k=>k.startsWith(prefix)&&(!cursor||k>cursor)).sort();const page=keys.slice(0,1000);return{objects:page.map(key=>({key})),truncated:keys.length>1000,cursor:page.at(-1)};},delete:async(k:any)=>{hit();del++;for(const x of [k].flat())files.delete(x);},head:async()=>{hit();return null;}};
  const runs=[];for(let i=0;i<8;i++){used=list=del=d1=0;let r:any;try{r=await processTenantDataPurge({DB,IMAGES},{now:new Date(Date.parse(NOW)+i*6*3600e3).toISOString()});}catch(e){r={error:String(e)};}
    runs.push({used,list,del,d1,completed:r.completed,failed:r.failedTenants,error:r.error,files:files.size,batches:(raw.prepare('SELECT count(*) n FROM affiliate_payout_batches').get() as any).n});if(r.tenants===0||r.completed)break;}
  expect(runs[0].completed).toBe(1);expect(runs[0].files).toBe(0);expect(runs[0].used).toBeLessThanOrEqual(1000);raw.close();
},300000);
