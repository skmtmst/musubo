import {HqMediaError} from './hq-media-errors.js';
import {assertHqMediaUnused} from './hq-media-references.js';
import {cleanupLease} from './hq-media-cleanup-lease.js';

export type HqCleanupJob={id:string;tenant_id:string;media_id:string;kind:'media'|'publication'|'version'|'reservation';subject_id:string;keys_json:string;lease_token:string|null;destructive_started:number;state:string};
const held=(code:string)=>new HqMediaError(code,409,'保管期間中・使用中または確認できないため削除を保留しました');
export const privateHqKey=(key:string,tenant:string)=>key.startsWith(`private/hq-media/${tenant}/`) && !/[\\%\u0000-\u001f]/.test(key) && !key.split('/').some(p=>!p||p==='.'||p==='..');
export async function hqMediaKeys(db:D1Database,mediaId:string):Promise<string[]>{
  return (await db.prepare(`SELECT r2_key FROM media WHERE id=? UNION SELECT r2_key FROM media_versions WHERE media_id=? UNION SELECT r2_key FROM hq_media_publications WHERE media_id=?`)
    .bind(mediaId,mediaId,mediaId).all<{r2_key:string}>()).results.map(row=>row.r2_key);
}
export async function enqueueHqMediaCleanup(db:D1Database,input:{tenantId:string;mediaId:string;kind:HqCleanupJob['kind'];subjectId:string;keys:string[]}):Promise<string>{
  const id=`${input.kind}:${input.subjectId}`;
  await db.prepare(`INSERT INTO hq_media_cleanup_jobs(id,tenant_id,media_id,kind,subject_id,keys_json) VALUES(?,?,?,?,?,?)
    ON CONFLICT(kind,subject_id) DO UPDATE SET state='pending',destructive_started=0,keys_json=excluded.keys_json,next_attempt_at=excluded.next_attempt_at,last_error=NULL
    WHERE hq_media_cleanup_jobs.state='canceled' AND hq_media_cleanup_jobs.tenant_id=excluded.tenant_id`)
    .bind(id,input.tenantId,input.mediaId,input.kind,input.subjectId,JSON.stringify(input.keys)).run();return id;
}
function check(db:D1Database,id:string,token:string,condition:string,bindings:unknown[]=[]){
  return db.prepare(`INSERT INTO hq_media_cleanup_checks(job_id,lease_token,code) SELECT ?,?,'CHECK_FAILED' WHERE NOT(${condition})`).bind(id,token,...bindings);
}
function owned(db:D1Database,job:HqCleanupJob,token:string){
  return check(db,job.id,token,"EXISTS(SELECT 1 FROM hq_media_cleanup_jobs WHERE id=? AND lease_token=? AND state='deleting' AND julianday(lease_expires_at)>julianday(?))",[job.id,token,new Date().toISOString()]);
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
async function retention(db:D1Database,job:HqCleanupJob,now:Date):Promise<string[]>{
  const iso=now.toISOString(),{media_id:media,tenant_id:tenant}=job;
  // 使用先の機械的な洗い出し・運用確認が完了するまでは公開済みの実体を消さない。
  if(job.kind==='publication' || await db.prepare('SELECT 1 FROM hq_media_publications WHERE media_id=? LIMIT 1').bind(media).first())throw held('PUBLICATION_PURGE_UNVERIFIED');
  if(job.kind==='reservation'){
    const row=await db.prepare('SELECT r2_key FROM hq_media_storage_reservations WHERE id=? AND tenant_id=? AND julianday(expires_at)<=julianday(?)')
      .bind(job.subject_id,tenant,iso).first<{r2_key:string}>();
    if(!row)throw held('RETENTION_ACTIVE');
    if(await db.prepare('SELECT 1 FROM media WHERE r2_key=? UNION ALL SELECT 1 FROM media_versions WHERE r2_key=? UNION ALL SELECT 1 FROM hq_media_publications WHERE r2_key=? LIMIT 1').bind(row.r2_key,row.r2_key,row.r2_key).first())throw held('OBJECT_COMMITTED');
    return [row.r2_key];
  }
  if(!await db.prepare('SELECT 1 FROM hq_media h JOIN media m ON m.id=h.media_id WHERE h.media_id=? AND h.tenant_id=? AND m.line_account_id IS NULL').bind(media,tenant).first())throw held('OWNER_UNVERIFIED');
  if(job.kind==='version'){
    const row=await db.prepare(`SELECT v.r2_key FROM media_versions v JOIN media m ON m.id=v.media_id WHERE v.id=? AND v.media_id=?
      AND v.r2_key<>m.r2_key AND julianday(v.created_at)<=julianday(?)-90`).bind(job.subject_id,media,iso).first<{r2_key:string}>();
    if(!row)throw held('RETENTION_ACTIVE');return [row.r2_key];
  }
  if(await db.prepare('SELECT 1 FROM banner_generations WHERE tenant_id=? AND reference_images IS NOT NULL AND NOT json_valid(reference_images) LIMIT 1').bind(tenant).first())throw held('USAGE_UNVERIFIED');
  const allowed=await db.prepare(`SELECT 1 FROM hq_media_trash t JOIN hq_media h ON h.id=t.hq_media_id WHERE h.media_id=? AND h.id=? AND h.tenant_id=?
    AND julianday(t.deleted_at)<=julianday(?)-30
    AND NOT EXISTS(SELECT 1 FROM banner_images WHERE media_id=h.media_id AND deleted_at IS NULL)
    AND NOT EXISTS(SELECT 1 FROM banner_generations g JOIN banner_images b ON b.id=g.reference_image_id WHERE b.media_id=h.media_id AND g.status IN('queued','running'))
    AND NOT EXISTS(SELECT 1 FROM banner_generations g,json_tree(CASE WHEN json_valid(g.reference_images) THEN g.reference_images ELSE '[]' END) ref
      JOIN banner_images b ON b.id=ref.value WHERE b.media_id=h.media_id AND g.tenant_id=h.tenant_id AND ref.type='text')
    AND NOT EXISTS(SELECT 1 FROM media_versions v JOIN media m ON m.id=v.media_id WHERE v.media_id=h.media_id AND v.r2_key<>m.r2_key AND julianday(v.created_at)>julianday(?)-90)`)
    .bind(media,job.subject_id,tenant,iso,iso).first();
  if(!allowed)throw held('RETENTION_ACTIVE');return hqMediaKeys(db,media);
}

/** 台帳を確保→実際のDB確定をロールバック試験→R2削除→台帳・容量確定。 */
export async function runHqMediaCleanupJob(db:D1Database,bucket:R2Bucket,id:string,now=new Date()):Promise<'done'|'held'|'failed'>{
  const token=crypto.randomUUID(),iso=now.toISOString(),started=new Date();
  const job=await db.prepare(`UPDATE hq_media_cleanup_jobs SET state='deleting',lease_token=?,lease_expires_at=?,attempts=attempts+1
    WHERE id=? AND state IN('pending','deleting') AND julianday(next_attempt_at)<=julianday(?)
      AND(lease_token IS NULL OR julianday(lease_expires_at)<=julianday(?)) RETURNING *`)
    .bind(token,new Date(started.getTime()+300_000).toISOString(),id,iso,started.toISOString()).first<HqCleanupJob>();
  if(!job)return 'held';
  const lease=cleanupLease(db,id,token,started);
  try{
    const keys=await retention(db,job,now);
    if(!keys.length || !keys.every(key=>privateHqKey(key,job.tenant_id)))throw held('LEGACY_OBJECT_PROTECTED');
    await db.prepare('UPDATE hq_media_cleanup_jobs SET keys_json=? WHERE id=? AND lease_token=?').bind(JSON.stringify(keys),id,token).run();
    await assertHqMediaUnused(db,job.media_id,keys,job.kind==='media',{tenantId:job.tenant_id,bucket,heartbeat:lease.refresh,versionId:job.kind==='version'?job.subject_id:undefined});
    const commit=()=>[owned(db,job,token),
      db.prepare("INSERT INTO hq_media_cleanup_checks(job_id,lease_token,code) VALUES(?,?,'COMMIT')").bind(id,token),...mutations(db,job),
      db.prepare('DELETE FROM hq_media_cleanup_checks WHERE job_id=? AND lease_token=?').bind(id,token)];
    // 最後の専用トリガーで意図的に全変更を巻き戻す。それ以前のFK/保護トリガーの失敗は保留。
    try{
      await db.batch([...commit(),db.prepare("INSERT INTO hq_media_cleanup_checks(job_id,lease_token,code) VALUES(?,?,'PREFLIGHT_READY')").bind(id,token)]);
      throw held('DB_COMMIT_UNVERIFIED');
    }catch(error){if(!preflightReady(error))throw held('DB_COMMIT_UNVERIFIED');}
    await lease.refresh(true);
    await db.batch([owned(db,job,token),db.prepare('UPDATE hq_media_cleanup_jobs SET destructive_started=1 WHERE id=? AND lease_token=?').bind(id,token)]);
    for(const key of keys){await lease.refresh(true);await bucket.delete(key);}
    await lease.refresh(true);
    await db.batch([...commit(),db.prepare("UPDATE hq_media_cleanup_jobs SET state='done',lease_token=NULL,lease_expires_at=NULL,last_error=NULL WHERE id=? AND lease_token=?").bind(id,token)]);
    return 'done';
  }catch(error){
    const prior=await db.prepare('SELECT destructive_started FROM hq_media_cleanup_jobs WHERE id=? AND lease_token=?').bind(id,token).first<{destructive_started:number}>();
    const isHeld=error instanceof HqMediaError;
    await db.prepare(`UPDATE hq_media_cleanup_jobs SET state=?,lease_token=NULL,lease_expires_at=NULL,next_attempt_at=?,last_error=? WHERE id=? AND lease_token=?`)
      .bind(prior?.destructive_started?'deleting':'pending',new Date(lease.time().getTime()+3_600_000).toISOString(),isHeld?error.code:'CLEANUP_RETRY_REQUIRED',id,token).run();
    return isHeld?'held':'failed';
  }finally{await lease.stop();}
}
