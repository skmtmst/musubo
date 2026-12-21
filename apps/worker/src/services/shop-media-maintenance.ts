import {shopKeys,type ShopJob} from './shop-media-eligibility.js';
import {runShopMediaCleanup} from './shop-media-cleanup.js';
import type {HqMediaInvocation} from './hq-media-invocation.js';
/** 1件の候補発見。期限不明・現在版・公開版は対象外。 */
export async function discoverShopMediaCleanup(db:D1Database,now:Date){
 const row=await db.prepare(`SELECT * FROM(
 SELECT t.media_id AS subject_id,t.media_id,t.line_account_id,a.tenant_id,'media' kind,t.generation,t.deleted_at due FROM shop_media_trash t JOIN line_accounts a ON a.id=t.line_account_id
 WHERE a.tenant_id IS NOT NULL AND julianday(t.deleted_at)<=julianday(?)-30
 UNION ALL SELECT v.id,v.media_id,m.line_account_id,a.tenant_id,'version',v.superseded_at,v.superseded_at FROM media_versions v JOIN media m ON m.id=v.media_id JOIN line_accounts a ON a.id=m.line_account_id
 WHERE a.tenant_id IS NOT NULL AND v.r2_key<>m.r2_key AND EXISTS(SELECT 1 FROM shop_media_publication_history h WHERE h.version_id=v.id AND h.r2_key=v.r2_key AND h.state='unpublished') AND julianday(v.superseded_at)<=julianday(?)-90
 ) c WHERE NOT EXISTS(SELECT 1 FROM shop_media_cleanup_jobs j WHERE j.kind=c.kind AND j.subject_id=c.subject_id AND j.generation=c.generation) ORDER BY due,subject_id LIMIT 1`)
 .bind(now.toISOString(),now.toISOString()).first<ShopJob>();
 if(!row)return null;
 const id=crypto.randomUUID();
 let keys:string[];
 try{keys=await shopKeys(db,row);}catch{
  await db.prepare("INSERT OR IGNORE INTO shop_media_cleanup_jobs(id,line_account_id,tenant_id,media_id,kind,subject_id,generation,keys_json,tokens_json,next_attempt_at,state,last_error) VALUES(?,?,?,?,?,?,?,'[]','[]',?,'manual','SHOP_MEDIA_KEYS_UNVERIFIED')").bind(id,row.line_account_id,row.tenant_id,row.media_id,row.kind,row.subject_id,row.generation,now.toISOString()).run();
  await db.prepare("INSERT OR IGNORE INTO shop_media_cleanup_alerts(id,job_id,reason_code,created_at) VALUES(?,?,'SHOP_MEDIA_KEYS_UNVERIFIED',?)").bind(crypto.randomUUID(),id,now.toISOString()).run();
  return null;
 }
 const versions=row.kind==='media'?(await db.prepare('SELECT id FROM media_versions WHERE media_id=?').bind(row.media_id).all<{id:string}>()).results.map(v=>v.id):[row.subject_id];
 const tokens=[...new Set([...keys,...versions,...(row.kind==='media'?[row.media_id]:[])].flatMap(x=>[x,encodeURIComponent(x)]))];
 await db.prepare(`INSERT OR IGNORE INTO shop_media_cleanup_jobs(id,line_account_id,tenant_id,media_id,kind,subject_id,generation,keys_json,tokens_json,next_attempt_at) VALUES(?,?,?,?,?,?,?,?,?,?)`)
 .bind(id,row.line_account_id,row.tenant_id,row.media_id,row.kind,row.subject_id,row.generation,JSON.stringify(keys),JSON.stringify(tokens),now.toISOString()).run();
 return id;
}
export async function runShopMediaMaintenance(db:D1Database,bucket:R2Bucket,budget:HqMediaInvocation,now=new Date()){
 const due=()=>db.prepare("SELECT id FROM shop_media_cleanup_jobs WHERE state IN('pending','scanning','deleting') AND julianday(next_attempt_at)<=julianday(?) AND(lease_token IS NULL OR julianday(lease_expires_at)<=julianday(?)) ORDER BY CASE WHEN state='deleting' THEN 0 ELSE 1 END,next_attempt_at,id LIMIT 1").bind(now.toISOString(),new Date().toISOString()).first<{id:string}>();
 // 再開があるときはそれを優先。新規候補は1件ずつ増やす。
 const running=await db.prepare("SELECT id FROM shop_media_cleanup_jobs WHERE state IN('scanning','deleting') AND julianday(next_attempt_at)<=julianday(?) ORDER BY next_attempt_at,id LIMIT 1").bind(now.toISOString()).first<{id:string}>();
 const id=running?.id??(await due())?.id??await discoverShopMediaCleanup(db,now);
 if(id && budget.remaining>12)return runShopMediaCleanup(db,bucket,id,now,budget);
 return 'idle';
}
