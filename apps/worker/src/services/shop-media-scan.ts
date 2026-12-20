import {shopReferences,shopMatch,shopOwnRow,quoteShop} from './shop-media-plan.js';
import {ShopMediaHold} from './shop-media-coverage.js';
import type {ShopJob} from './shop-media-eligibility.js';
let plan:Promise<string>|undefined;
export function shopScanPlan(){
 return plan??=crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['817-5-decoded-fenced-rescan',shopReferences]))).then(bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join(''));
}
export type ShopScan={table:number;cursor:number;revision:number;deleteIndex:number;plan?:string;fenced?:boolean;pages?:Record<number,{cursor:number;done:boolean}>};
/** 各ページの続きと完了を保存。大きい表の隣にある小さい表を読み直さない。 */
export async function scanShopPage(db:D1Database,job:ShopJob,scan:ShopScan){
 const pages={...scan.pages};
 const refs=shopReferences.slice(scan.table,scan.table+10).map((ref,i)=>({ref,index:scan.table+i})).filter(({index})=>!pages[index]?.done);
 const queries=refs.map(({ref,index})=>{
  const own=shopOwnRow(ref.table,job.kind),predicate=shopMatch(ref.columns,'r','?');
  const values:unknown[]=[pages[index]?.cursor??(index===scan.table?scan.cursor:0)];
  if(own!=='1=1')values.push(ref.table==='media_versions' && job.kind==='version'?job.subject_id:job.media_id);
  values.push(job.tokens_json);
  return db.prepare(`WITH page AS(SELECT rowid AS _rid,* FROM ${quoteShop(ref.table)} WHERE rowid>? AND (${own}) ORDER BY rowid LIMIT 100)
  SELECT max(_rid) AS cursor,count(*) AS n,coalesce(max(${predicate}),0) AS used FROM page r`).bind(...values);
 });
 const results=await db.batch<{cursor:number|null;n:number;used:number}>(queries);
 if(results.some(r=>r.results[0]?.used))throw new ShopMediaHold('SHOP_MEDIA_IN_USE');
 for(let i=0;i<results.length;i++){
  const row=results[i].results[0];if(!row)throw new ShopMediaHold('SHOP_MEDIA_SCAN_UNVERIFIED');
  pages[refs[i].index]={cursor:row.cursor??0,done:row.n<100};
 }
 let table=scan.table;while(pages[table]?.done){delete pages[table];table++;}
 return {...scan,table,cursor:pages[table]?.cursor??0,pages};
}
export const shopScanDone=(scan:ShopScan)=>scan.table>=shopReferences.length;
