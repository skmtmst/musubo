import {toJstString,tenantDueForPurgeCondition,tenantDueForPurgeParams,tenantPurgeFinishedCondition} from '@line-crm/db';
import {HqMediaError} from './hq-media-errors.js';
import {createReferenceScan,referenceScanChunk,hqReferenceQueries,type ReferenceScan} from './hq-media-reference-scan.js';
import {cleanupEligibility} from './hq-media-cleanup-conditions.js';
import {queueHqMediaCleanupAlert} from './hq-media-cleanup-alerts.js';
import {purgeInvocationBudget,type HqMediaInvocation} from './hq-media-invocation.js';
import type {HqCleanupJob} from './hq-media-cleanup-types.js';
export type {HqCleanupJob} from './hq-media-cleanup-types.js';
import {assertReferenceCoverage} from './hq-media-references.js';
import {cleanupLease} from './hq-media-cleanup-lease.js';

// 契約終了後の全消去が優先。ジョブの作成/取得と同じSQLで検査し、
// tenant-data-purgeが所有台帳を回収中に816の実行者を増やさない。
// 消す対象の判定と消し終えた判定は全消去と同じ式を使う。消し終えた印が残ったまま契約に戻った統括では片付けを止めない。
// `?` は統括IDと tenantDueForPurgeParams の3つ（purgeDueParams が並べる）。
export const tenantPurgeDue=`EXISTS(SELECT 1 FROM tenants t WHERE t.id=? AND (${tenantPurgeFinishedCondition('t')} OR (${tenantDueForPurgeCondition('t')})))`;
export const purgeDueParams=(now:Date)=>tenantDueForPurgeParams(toJstString(now));
const held=(code:string)=>new HqMediaError(code,409,'保管期間中・使用中または確認できないため削除を保留しました');
export const privateHqKey=(key:string,tenant:string)=>key.startsWith(`private/hq-media/${tenant}/`) && !/[\\%\u0000-\u001f]/.test(key) && !key.split('/').some(p=>!p||p==='.'||p==='..');
export async function hqMediaKeys(db:D1Database,mediaId:string):Promise<string[]>{
  return (await db.prepare(`SELECT r2_key FROM media WHERE id=? UNION SELECT r2_key FROM media_versions WHERE media_id=? UNION SELECT r2_key FROM hq_media_publications WHERE media_id=?`)
    .bind(mediaId,mediaId,mediaId).all<{r2_key:string}>()).results.map(row=>row.r2_key);
}
export async function enqueueHqMediaCleanup(db:D1Database,input:{tenantId:string;mediaId:string;kind:HqCleanupJob['kind'];subjectId:string;keys:string[]}):Promise<string>{
  const id=`${input.kind}:${input.subjectId}`;
  await db.prepare(`INSERT INTO hq_media_cleanup_jobs(id,tenant_id,media_id,kind,subject_id,keys_json,next_attempt_at) SELECT ?,?,?,?,?,?,? WHERE NOT(${tenantPurgeDue})
    ON CONFLICT(kind,subject_id) DO UPDATE SET state='pending',destructive_started=0,keys_json=excluded.keys_json,next_attempt_at=excluded.next_attempt_at,last_error=NULL,scan_json=NULL,finished_at=NULL,hold_count=0,failure_count=0
    WHERE hq_media_cleanup_jobs.state='canceled' AND hq_media_cleanup_jobs.tenant_id=excluded.tenant_id`)
    .bind(id,input.tenantId,input.mediaId,input.kind,input.subjectId,JSON.stringify(input.keys),new Date(Date.now()+(input.kind==='reservation'?86_400_000:0)).toISOString(),input.tenantId,...purgeDueParams(new Date())).run();return id;
}
function check(db:D1Database,id:string,token:string,condition:string,bindings:unknown[]=[]){
  return db.prepare(`INSERT INTO hq_media_cleanup_checks(job_id,lease_token,code) SELECT ?,?,'CHECK_FAILED' WHERE NOT(${condition})`).bind(id,token,...bindings);
}
function owned(db:D1Database,job:HqCleanupJob,token:string){
  return check(db,job.id,token,"EXISTS(SELECT 1 FROM hq_media_cleanup_jobs WHERE id=? AND lease_token=? AND state IN('scanning','deleting') AND julianday(lease_expires_at)>julianday(?))",[job.id,token,new Date().toISOString()]);
}
function mutations(db:D1Database,job:HqCleanupJob):D1PreparedStatement[]{
  const {media_id:media,tenant_id:tenant}=job;
  if(job.kind==='reservation')return [db.prepare('DELETE FROM hq_media_storage_reservations WHERE id=? AND tenant_id=?').bind(job.subject_id,tenant)];
  if(job.kind==='version')return [db.prepare('DELETE FROM media_versions WHERE id=? AND media_id=? AND r2_key<>(SELECT r2_key FROM media WHERE id=?)').bind(job.subject_id,media,media)];
  return [
    db.prepare(`UPDATE banner_generations SET reference_image_id=NULL WHERE tenant_id=? AND status NOT IN ('queued','running')
      AND reference_image_id IN(SELECT id FROM banner_images WHERE tenant_id=? AND media_id=?)`).bind(tenant,tenant,media),
    db.prepare('DELETE FROM banner_image_deliveries WHERE banner_image_id IN(SELECT id FROM banner_images WHERE tenant_id=? AND media_id=?)').bind(tenant,media),
    db.prepare('DELETE FROM banner_images WHERE tenant_id=? AND media_id=? AND deleted_at IS NOT NULL').bind(tenant,media),
    db.prepare('DELETE FROM hq_media_deliveries WHERE hq_media_id IN(SELECT id FROM hq_media WHERE media_id=? AND tenant_id=?)').bind(media,tenant),
    db.prepare('DELETE FROM hq_media_trash WHERE hq_media_id IN(SELECT id FROM hq_media WHERE media_id=? AND tenant_id=?)').bind(media,tenant),
    db.prepare('DELETE FROM hq_media WHERE media_id=? AND tenant_id=?').bind(media,tenant),
    db.prepare('DELETE FROM media_versions WHERE media_id=?').bind(media),
    db.prepare('DELETE FROM media WHERE id=? AND line_account_id IS NULL').bind(media),
  ];
}
function preflightReady(error:unknown):boolean{
  for(let current=error,depth=0;depth<5 && current && typeof current==='object';depth++){
    const e=current as {message?:unknown;cause?:unknown};
    if(typeof e.message==='string' && e.message.replace(/^D1_ERROR: /,'').replace(/: SQLITE_CONSTRAINT(?:_TRIGGER)?$/,'')==='HQ_MEDIA_PREFLIGHT_READY')return true;
    current=e.cause;
  }return false;
}
async function retention(db:D1Database,job:HqCleanupJob,now:Date,enabled=false):Promise<string[]>{
  if(job.kind==='publication')throw held('PUBLICATION_PURGE_UNVERIFIED');
  const condition=cleanupEligibility(job,undefined,now,enabled);
  const source=job.kind==='reservation'?db.prepare('SELECT r2_key FROM hq_media_storage_reservations WHERE id=? AND tenant_id=?').bind(job.subject_id,job.tenant_id)
    :job.kind==='version'?db.prepare('SELECT r2_key FROM media_versions WHERE id=? AND media_id=?').bind(job.subject_id,job.media_id)
    :db.prepare('SELECT r2_key FROM media WHERE id=? UNION SELECT r2_key FROM media_versions WHERE media_id=? UNION SELECT r2_key FROM hq_media_publications WHERE media_id=? ORDER BY r2_key').bind(job.media_id,job.media_id,job.media_id);
  const result=await db.batch<{r2_key:string}>([db.prepare(`SELECT 1 AS allowed WHERE ${condition.sql}`).bind(...condition.values),source]);
  if(!result[0].results.length)throw held('RETENTION_ACTIVE');
  return result[1].results.map(row=>String(row.r2_key));
}

export type HqCleanupOutcome='done'|'held'|'failed'|'continued';
/** 専用起動の残り枠を渡し、表・行・R2の続きと破壊開始を保存する。 */
export async function runHqMediaCleanupJob(native:D1Database,nativeBucket:R2Bucket,id:string,now=new Date(),invocation?:HqMediaInvocation,enabled=false):Promise<HqCleanupOutcome>{
  const budget=invocation??purgeInvocationBudget(native,'paid'),db=budget.db,bucket=invocation?nativeBucket:budget.bucket(nativeBucket);
  const token=crypto.randomUUID(),iso=now.toISOString(),started=new Date(),deadline=Date.now()+15_000;
  const job=await db.prepare(`UPDATE hq_media_cleanup_jobs SET state=CASE WHEN destructive_started=1 THEN 'deleting' ELSE 'scanning' END,lease_token=?,lease_expires_at=?,attempts=attempts+1
    WHERE id=? AND state IN('pending','scanning','deleting') AND julianday(next_attempt_at)<=julianday(?)
    AND(lease_token IS NULL OR julianday(lease_expires_at)<=julianday(?))
    AND NOT(${tenantPurgeDue.replace('t.id=?','t.id=hq_media_cleanup_jobs.tenant_id')}) RETURNING *`)
    .bind(token,new Date(started.getTime()+300_000).toISOString(),id,iso,started.toISOString(),...purgeDueParams(started)).first<HqCleanupJob>();
  if(!job)return 'held';
  const lease=cleanupLease(db,id,token,started);
  let scan:ReferenceScan|undefined;
  const pause=async():Promise<HqCleanupOutcome>=>{
    await db.prepare(`UPDATE hq_media_cleanup_jobs SET scan_json=?,lease_token=NULL,lease_expires_at=NULL,next_attempt_at=? WHERE id=? AND lease_token=?`)
      .bind(scan?JSON.stringify(scan):null,iso,id,token).run();return 'continued';
  };
  const room=()=>budget.remaining>7 && Date.now()<deadline && budget.r2Remaining>0;
  const save=()=>db.prepare('UPDATE hq_media_cleanup_jobs SET scan_json=?,keys_json=? WHERE id=? AND lease_token=?')
    .bind(JSON.stringify(scan),JSON.stringify(scan!.keys),id,token).run();
  try{
    const keys=await retention(db,job,now,enabled);
    if(!keys.length || !keys.every(key=>privateHqKey(key,job.tenant_id)))throw held('LEGACY_OBJECT_PROTECTED');
    const context={jobId:id,tenantId:job.tenant_id,mediaId:job.media_id,keys,identity:job.kind==='media',versionId:job.kind==='version'?job.subject_id:undefined};
    await assertReferenceCoverage(db);
    scan=job.scan_json?JSON.parse(job.scan_json) as ReferenceScan:await createReferenceScan(db,context);
    if(JSON.stringify(scan.keys)!==JSON.stringify([...keys].sort()))throw held('SOURCE_CHANGED');
    // 初期確認を続きから進め、確定batchで全ての限定参照先を読み直す。
    do{
      if(!room())return await pause();
      await lease.refresh();
      scan=await referenceScanChunk(db,bucket,context,scan);await save();
      if(scan.steps>10_000 && !scan.progressAlerted){
        scan.progressAlerted=true;await queueHqMediaCleanupAlert(db,job,'SCAN_PROGRESS_LIMIT',job.hold_count,job.failure_count);await save();
      }
    }while(scan.stage!=='ready');
    const eligible=()=>{const c=cleanupEligibility(job,scan,now,enabled);return [check(db,id,token,c.sql,c.values),...hqReferenceQueries(context,scan!).map(q=>check(db,id,token,`NOT EXISTS(${q.sql})`,q.values))];};
    const commit=()=>[owned(db,job,token),...eligible(),
      db.prepare("INSERT INTO hq_media_cleanup_checks(job_id,lease_token,code) VALUES(?,?,'COMMIT')").bind(id,token),...mutations(db,job),
      db.prepare('DELETE FROM hq_media_cleanup_checks WHERE job_id=? AND lease_token=?').bind(id,token)];
    if(!room())return await pause();
    if(!job.destructive_started){
      try{
        await db.batch([...commit(),db.prepare("INSERT INTO hq_media_cleanup_checks(job_id,lease_token,code) VALUES(?,?,'PREFLIGHT_READY')").bind(id,token)]);
        throw held('DB_COMMIT_UNVERIFIED');
      }catch(error){if(!preflightReady(error))throw held('DB_COMMIT_UNVERIFIED');}
      await db.batch([owned(db,job,token),...eligible(),db.prepare("UPDATE hq_media_cleanup_jobs SET destructive_started=1,state='deleting',tokens_json=? WHERE id=? AND lease_token=?").bind(JSON.stringify([...new Set([...scan.tokens,job.media_id,...scan.hqIds,...scan.bannerIds])]),id,token)]);
      job.destructive_started=1;
    }
    for(let i=scan.deleteIndex??0;i<keys.length;i++){
      if(!room())return await pause();
      await lease.refresh(true);await bucket.delete(keys[i]);scan.deleteIndex=i+1;await save();
    }
    // 最終batch内で参照と保持条件を再評価する。R2後の失敗は通知へ残す。
    do{
      if(!room())return await pause();
      scan=await referenceScanChunk(db,bucket,context,scan);await save();
    }while(scan.stage!=='ready');
    await db.batch([...commit(),db.prepare("UPDATE hq_media_cleanup_jobs SET state='done',finished_at=?,lease_token=NULL,lease_expires_at=NULL,last_error=NULL WHERE id=? AND lease_token=?").bind(lease.time().toISOString(),id,token)]);
    return 'done';
  }catch(error){
    const prior=await db.prepare('SELECT * FROM hq_media_cleanup_jobs WHERE id=? AND lease_token=? AND state IN(\'scanning\',\'deleting\')').bind(id,token).first<HqCleanupJob>();
    if(!prior)return 'held';
    const isHeld=error instanceof HqMediaError,reason=isHeld?error.code:'CLEANUP_RETRY_REQUIRED';
    const failures=prior.failure_count+(prior.destructive_started?1:0),holds=prior.hold_count+(prior.destructive_started?0:1);
    const manual=failures>=3 || holds>=10;
    await db.prepare(`UPDATE hq_media_cleanup_jobs SET state=?,hold_count=?,failure_count=?,scan_json=?,lease_token=NULL,lease_expires_at=NULL,next_attempt_at=?,last_error=? WHERE id=? AND lease_token=?`)
      .bind(manual?'manual':prior.destructive_started?'deleting':'pending',holds,failures,prior.destructive_started&&scan?JSON.stringify(scan):null,new Date(now.getTime()+3_600_000).toISOString(),reason,id,token).run();
    if(prior.destructive_started || [1,3,10].includes(holds))await queueHqMediaCleanupAlert(db,prior,reason,holds,failures);
    return isHeld?'held':'failed';
  }finally{await lease.stop();}
}
