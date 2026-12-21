import {shopActiveJobs} from './shop-media-plan.js';
import {purgeInvocationBudget,type HqMediaInvocation} from './hq-media-invocation.js';
import {assertShopMediaCoverage,ShopMediaHold} from './shop-media-coverage.js';
import {shopEligibility,shopKeys,type ShopJob} from './shop-media-eligibility.js';
import {scanShopPage,shopScanDone,shopScanPlan,type ShopScan} from './shop-media-scan.js';
export type ShopOutcome='done'|'held'|'continued'|'failed';
function check(db:D1Database,job:ShopJob,condition:string,values:unknown[]=[]){
 return db.prepare(`INSERT INTO shop_media_cleanup_checks(job_id,lease_token,code) SELECT ?,?,'CHECK_FAILED' WHERE NOT(${condition})`).bind(job.id,job.lease_token,...values);
}
function owned(db:D1Database,job:ShopJob){return check(db,job,`EXISTS(SELECT 1 FROM shop_media_cleanup_jobs WHERE id=? AND lease_token=? AND revision=? AND state IN('scanning','deleting') AND julianday(lease_expires_at)>julianday(?))`,[job.id,job.lease_token,job.revision,new Date().toISOString()]);}
function mutations(db:D1Database,j:ShopJob){
 const where=j.kind==='version'?'version_id=?':'media_id=?',id=j.kind==='version'?j.subject_id:j.media_id;
 const receipts=[db.prepare(`INSERT OR IGNORE INTO shop_media_deleted_tokens SELECT token FROM shop_media_reference_tokens WHERE version_id IN(SELECT version_id FROM shop_media_publication_history WHERE ${where}) AND (?='media' OR kind<>'media')`).bind(id,j.kind),db.prepare(`DELETE FROM shop_media_publication_history WHERE ${where}`).bind(id)];
 const scans=db.prepare("UPDATE media_file_scans SET confirmation_revision=confirmation_revision+1 WHERE media_id=? OR(subject_kind='media' AND subject_id=?)").bind(j.media_id,j.media_id);
 return [...receipts,scans,...(j.kind==='version'
 ?[db.prepare('DELETE FROM media_versions WHERE id=? AND media_id=?').bind(j.subject_id,j.media_id)]
 :[db.prepare('DELETE FROM shop_media_trash WHERE media_id=? AND line_account_id=?').bind(j.media_id,j.line_account_id),db.prepare('DELETE FROM media_versions WHERE media_id=?').bind(j.media_id),db.prepare('DELETE FROM media WHERE id=? AND line_account_id=?').bind(j.media_id,j.line_account_id)])];
}
function readyError(error:unknown){return String(error).includes('SHOP_MEDIA_PREFLIGHT_READY') || String((error as {cause?:unknown})?.cause).includes('SHOP_MEDIA_PREFLIGHT_READY');}
/** 参照走査・破壊開始・R2進捗を永続化。再開中も同じ所有と期限を再検証する。 */
export async function runShopMediaCleanup(native:D1Database,images:R2Bucket,id:string,now=new Date(),invocation?:HqMediaInvocation):Promise<ShopOutcome>{
 const budget=invocation??purgeInvocationBudget(native,'paid'),db=budget.db,bucket=invocation?images:budget.bucket(images);
 await assertShopMediaCoverage(db);
 const scanPlan=await shopScanPlan();
 const wall=new Date(),token=crypto.randomUUID();
 const job=await db.prepare(`UPDATE shop_media_cleanup_jobs SET state=CASE WHEN destructive_started=1 OR state='deleting' THEN 'deleting' ELSE 'scanning' END,lease_token=?,lease_expires_at=?,attempts=attempts+1
 WHERE id=? AND NOT EXISTS(SELECT 1 FROM shop_media_cleanup_jobs active WHERE (${shopActiveJobs}) AND active.id<>shop_media_cleanup_jobs.id) AND state IN('pending','scanning','deleting') AND julianday(next_attempt_at)<=julianday(?) AND(lease_token IS NULL OR julianday(lease_expires_at)<=julianday(?)) RETURNING *`)
 .bind(token,new Date(wall.getTime()+300000).toISOString(),id,now.toISOString(),wall.toISOString()).first<ShopJob>();
 if(!job)return 'held';
 let scan:ShopScan=job.scan_json?JSON.parse(job.scan_json):{table:0,cursor:0,revision:job.revision,deleteIndex:0,plan:scanPlan};
 if(scan.revision!==job.revision && !job.destructive_started)scan={table:0,cursor:0,revision:job.revision,deleteIndex:0,plan:scanPlan};
 if(scan.plan!==scanPlan)scan={table:0,cursor:0,revision:job.revision,deleteIndex:scan.deleteIndex,plan:scanPlan};
 const deadline=Date.now()+15000;
 const room=()=>budget.remaining>6 && Date.now()<deadline;
 const save=()=>db.prepare('UPDATE shop_media_cleanup_jobs SET scan_json=? WHERE id=? AND lease_token=?').bind(JSON.stringify(scan),id,token).run();
 const pause=async():Promise<ShopOutcome>=>{await db.prepare('UPDATE shop_media_cleanup_jobs SET scan_json=?,lease_token=NULL,lease_expires_at=NULL WHERE id=? AND lease_token=?').bind(JSON.stringify(scan),id,token).run();return 'continued';};
 try{
  const eligible=shopEligibility(job,now);
  if(!await db.prepare(`SELECT 1 WHERE ${eligible.sql}`).bind(...eligible.values).first())throw new ShopMediaHold('SHOP_MEDIA_RETENTION_ACTIVE');
  const keys=await shopKeys(db,job);
  if(JSON.stringify(keys)!==job.keys_json)throw new ShopMediaHold('SHOP_MEDIA_SOURCE_CHANGED');
  while(!shopScanDone(scan)){if(!room())return await pause();scan=await scanShopPage(db,job,scan);await save();}
  const commit=()=>[owned(db,job),check(db,job,eligible.sql,eligible.values),db.prepare("INSERT INTO shop_media_cleanup_checks(job_id,lease_token,code) VALUES(?,?,'COMMIT')").bind(id,token),...mutations(db,job),db.prepare('DELETE FROM shop_media_cleanup_checks WHERE job_id=?').bind(id)];
  if(!room())return await pause();
  if(!job.destructive_started){
   try{await db.batch([...commit(),db.prepare("INSERT INTO shop_media_cleanup_checks(job_id,lease_token,code) VALUES(?,?,'PREFLIGHT_READY')").bind(id,token)]);throw new ShopMediaHold('SHOP_MEDIA_PREFLIGHT_UNVERIFIED');}
   catch(error){if(!readyError(error))throw new ShopMediaHold('SHOP_MEDIA_PREFLIGHT_UNVERIFIED');}
   if(!scan.fenced){
    // 封鎖を先に確定し、その後のprimary走査が終わるまでR2へ触らない。
    await db.batch([owned(db,job),check(db,job,eligible.sql,eligible.values),db.prepare("UPDATE shop_media_cleanup_jobs SET state='deleting' WHERE id=? AND lease_token=?").bind(id,token)]);
    scan={table:0,cursor:0,revision:job.revision,deleteIndex:0,plan:scanPlan,fenced:true};
    return await pause();
   }
   await db.batch([owned(db,job),check(db,job,eligible.sql,eligible.values),db.prepare("UPDATE shop_media_cleanup_jobs SET destructive_started=1 WHERE id=? AND lease_token=? AND state='deleting'").bind(id,token)]);
   job.destructive_started=1;
  }
  // 1回につき1キー。削除後のDB失敗は同じキーを再削除して確定する。
  if(scan.deleteIndex<keys.length){
   if(!room() || budget.r2Remaining<1)return await pause();
   await db.batch([owned(db,job),db.prepare('UPDATE shop_media_cleanup_jobs SET lease_expires_at=? WHERE id=? AND lease_token=?').bind(new Date(Date.now()+300000).toISOString(),id,token)]);
   await bucket.delete(keys[scan.deleteIndex]);scan.deleteIndex++;await save();
   if(scan.deleteIndex<keys.length)return await pause();
  }
  if(!room())return await pause();
  await db.batch([...commit(),db.prepare("UPDATE shop_media_cleanup_jobs SET state='done',finished_at=?,lease_token=NULL,lease_expires_at=NULL WHERE id=? AND lease_token=?").bind(now.toISOString(),id,token)]);
  return 'done';
 }catch(error){
  const latest=await db.prepare('SELECT revision,state FROM shop_media_cleanup_jobs WHERE id=? AND lease_token=?').bind(id,token).first<{revision:number;state:string}>();
  if(!latest || latest.state==='canceled')return 'held';
  if(!job.destructive_started && latest.revision!==job.revision){
   await db.prepare("UPDATE shop_media_cleanup_jobs SET state='pending',scan_json=NULL,lease_token=NULL,lease_expires_at=NULL WHERE id=? AND lease_token=?").bind(id,token).run();
   return 'continued';
  }
  const code=error instanceof ShopMediaHold?error.code:'SHOP_MEDIA_RETRY_REQUIRED';
  const failures=job.failure_count+1,manual=failures>=3 && !(error instanceof ShopMediaHold && !job.destructive_started);
  await db.prepare(`UPDATE shop_media_cleanup_jobs SET state=?,failure_count=?,last_error=?,scan_json=?,next_attempt_at=?,lease_token=NULL,lease_expires_at=NULL WHERE id=? AND lease_token=? AND state IN('scanning','deleting')`)
   .bind(manual?'manual':job.destructive_started?'deleting':'pending',failures,code,job.destructive_started?JSON.stringify(scan):null,new Date(now.getTime()+3600000).toISOString(),id,token).run();
  await db.prepare('INSERT OR IGNORE INTO shop_media_cleanup_alerts(id,job_id,reason_code,created_at) VALUES(?,?,?,?)').bind(crypto.randomUUID(),id,code,now.toISOString()).run();
  return error instanceof ShopMediaHold?'held':'failed';
 }
}
