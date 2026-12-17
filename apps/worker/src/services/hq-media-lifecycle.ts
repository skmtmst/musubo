import { HqMediaError } from './hq-media-errors.js';
import { assertHqMediaUnused } from './hq-media-references.js';

export async function hqMediaKeys(db: D1Database, mediaId: string): Promise<string[]> {
  return (await db.prepare(`SELECT r2_key FROM media WHERE id=? UNION SELECT r2_key FROM media_versions WHERE media_id=? UNION SELECT r2_key FROM hq_media_publications WHERE media_id=?`)
    .bind(mediaId,mediaId,mediaId).all<{r2_key:string}>()).results.map(row=>row.r2_key);
}

/** 削除要求はゴミ箱へ入れる。30日の猶予を省略して原本を物理削除しない。 */
export async function trashHqMedia(db:D1Database,tenantId:string,id:string):Promise<void> {
  const row=await db.prepare('SELECT media_id FROM hq_media WHERE id=? AND tenant_id=?').bind(id,tenantId).first<{media_id:string}>();
  if(!row)throw new HqMediaError('NOT_FOUND',404,'メディアが見つかりません');
  if(await db.prepare('SELECT 1 FROM banner_images WHERE media_id=? AND deleted_at IS NULL LIMIT 1').bind(row.media_id).first())throw new HqMediaError('SHARED_BANNER_IN_USE',409,'プロジェクトで使用中の画像は先にプロジェクトから外してください');
  await assertHqMediaUnused(db,row.media_id,await hqMediaKeys(db,row.media_id));
  await db.prepare("INSERT OR IGNORE INTO hq_media_trash(hq_media_id,tenant_id,deleted_at,reason) VALUES(?,?,?,'manual')").bind(id,tenantId,new Date().toISOString()).run();
}

export function restoreHqMediaStatements(db:D1Database,tenantId:string,id:string):D1PreparedStatement[] {
  return [
    db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j JOIN hq_media h ON h.media_id=j.media_id WHERE h.id=? AND h.tenant_id=? AND j.kind='media' AND j.state='deleting') THEN 'HQ_MEDIA_DELETING' ELSE '{}' END)").bind(id,tenantId),
    db.prepare('DELETE FROM hq_media_trash WHERE tenant_id=? AND hq_media_id=?').bind(tenantId,id),
    db.prepare("UPDATE hq_media_cleanup_jobs SET state='canceled' WHERE tenant_id=? AND kind='media' AND state='pending' AND media_id=(SELECT media_id FROM hq_media WHERE id=? AND tenant_id=?)").bind(tenantId,id,tenantId),
  ];
}

export type HqCleanupJob={id:string;tenant_id:string;media_id:string;kind:'media'|'publication'|'version';subject_id:string;keys_json:string;lease_token:string|null;state:string};

export async function enqueueHqMediaCleanup(db:D1Database,input:{tenantId:string;mediaId:string;kind:HqCleanupJob['kind'];subjectId:string;keys:string[]}):Promise<string> {
  const id=`${input.kind}:${input.subjectId}`;
  await db.prepare(`INSERT INTO hq_media_cleanup_jobs(id,tenant_id,media_id,kind,subject_id,keys_json) VALUES(?,?,?,?,?,?)
    ON CONFLICT(kind,subject_id) DO UPDATE SET state='pending',keys_json=excluded.keys_json,next_attempt_at=excluded.next_attempt_at,last_error=NULL WHERE hq_media_cleanup_jobs.state='canceled'`)
    .bind(id,input.tenantId,input.mediaId,input.kind,input.subjectId,JSON.stringify([...new Set(input.keys)])).run();
  return id;
}

/** 予定を台帳へ確定→R2を消す→台帳と容量を確定。途中の失敗は同じジョブを再開する。 */
export async function runHqMediaCleanupJob(db:D1Database,bucket:R2Bucket,id:string,now=new Date()):Promise<'done'|'held'|'failed'> {
  const lease=crypto.randomUUID(),iso=now.toISOString();
  const claimed=await db.prepare(`UPDATE hq_media_cleanup_jobs SET state='deleting',lease_token=?,lease_expires_at=?,attempts=attempts+1
    WHERE id=? AND state IN ('pending','deleting') AND julianday(next_attempt_at)<=julianday(?) AND (lease_token IS NULL OR julianday(lease_expires_at)<=julianday(?)) RETURNING *`)
    .bind(lease,new Date(now.getTime()+120_000).toISOString(),id,iso,iso).first<HqCleanupJob>();
  if(!claimed)return 'held';
  const job=claimed;
  try {
    const keys=JSON.parse(job.keys_json) as string[];
    if(job.kind==='media') {
      const allowed=await db.prepare(`SELECT 1 FROM hq_media_trash t JOIN hq_media h ON h.id=t.hq_media_id
        WHERE h.media_id=? AND t.tenant_id=? AND julianday(t.deleted_at)<=julianday(?)-30 AND NOT EXISTS(SELECT 1 FROM banner_images b WHERE b.media_id=h.media_id AND b.deleted_at IS NULL)
          AND NOT EXISTS(SELECT 1 FROM media_versions v JOIN media m ON m.id=v.media_id WHERE v.media_id=h.media_id AND v.r2_key<>m.r2_key AND julianday(v.created_at)>julianday(?)-90)`)
        .bind(job.media_id,job.tenant_id,iso,iso).first();
      if(!allowed)throw new HqMediaError('RETENTION_ACTIVE',409,'保管期間中または使用中です');
    }
    if(job.kind==='version') {
      const allowed=await db.prepare(`SELECT 1 FROM media_versions v JOIN media m ON m.id=v.media_id JOIN hq_media h ON h.media_id=m.id
        WHERE v.id=? AND h.tenant_id=? AND v.r2_key<>m.r2_key AND julianday(v.created_at)<=julianday(?)-90
        AND NOT EXISTS(SELECT 1 FROM hq_media_publications p WHERE p.source_key=v.r2_key)`)
        .bind(job.subject_id,job.tenant_id,iso).first();
      if(!allowed)throw new HqMediaError('RETENTION_ACTIVE',409,'版の保管期間中または使用中です');
    }
    await assertHqMediaUnused(db,job.media_id,keys,job.kind==='media');
    if(job.kind!=='version')await db.prepare("UPDATE hq_media_publications SET state='deleting' WHERE media_id=? AND (?='media' OR id=?)")
      .bind(job.media_id,job.kind,job.subject_id).run();
    await db.prepare('UPDATE hq_media_cleanup_jobs SET destructive_started=1 WHERE id=? AND lease_token=?').bind(id,lease).run();
    // 削除中の印を維持するので、部分削除の後に原本を復元・再公開しない。
    for(const key of keys)await bucket.delete(key);
    const mutations:D1PreparedStatement[]=[];
    if(job.kind==='publication')mutations.push(db.prepare('DELETE FROM hq_media_publications WHERE id=? AND tenant_id=?').bind(job.subject_id,job.tenant_id));
    else if(job.kind==='version')mutations.push(db.prepare('DELETE FROM media_versions WHERE id=? AND media_id=? AND r2_key<>(SELECT r2_key FROM media WHERE id=?)').bind(job.subject_id,job.media_id,job.media_id));
    else mutations.push(
      db.prepare('DELETE FROM hq_media_publications WHERE media_id=?').bind(job.media_id),
      db.prepare('DELETE FROM banner_image_deliveries WHERE banner_image_id IN (SELECT id FROM banner_images WHERE media_id=?)').bind(job.media_id),
      db.prepare('DELETE FROM banner_images WHERE media_id=? AND deleted_at IS NOT NULL').bind(job.media_id),
      db.prepare('DELETE FROM hq_media_deliveries WHERE hq_media_id IN (SELECT id FROM hq_media WHERE media_id=?)').bind(job.media_id),
      db.prepare('DELETE FROM hq_media_trash WHERE hq_media_id IN (SELECT id FROM hq_media WHERE media_id=?)').bind(job.media_id),
      db.prepare('DELETE FROM hq_media WHERE media_id=? AND tenant_id=?').bind(job.media_id,job.tenant_id),
      db.prepare('DELETE FROM media_versions WHERE media_id=?').bind(job.media_id),
      db.prepare('DELETE FROM media WHERE id=? AND line_account_id IS NULL').bind(job.media_id),
    );
    await db.batch([
      db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM hq_media_cleanup_jobs WHERE id=? AND lease_token=?) THEN '{}' ELSE 'HQ_MEDIA_CLEANUP_CONFLICT' END)").bind(id,lease),
      ...mutations,
      db.prepare("UPDATE hq_media_cleanup_jobs SET state='done',lease_token=NULL,lease_expires_at=NULL,last_error=NULL WHERE id=? AND lease_token=?").bind(id,lease),
    ]);
    return 'done';
  } catch(error) {
    const held=error instanceof HqMediaError;
    const prior=await db.prepare('SELECT destructive_started FROM hq_media_cleanup_jobs WHERE id=? AND lease_token=?').bind(id,lease).first<{destructive_started:number}>();
    // 走査で保留した工程はR2未着手。R2またはDB確定の失敗ではdeletingのまま再試行する。
    await db.prepare(`UPDATE hq_media_cleanup_jobs SET state=?,lease_token=NULL,lease_expires_at=NULL,next_attempt_at=?,last_error=? WHERE id=? AND lease_token=?`)
      .bind(held && !prior?.destructive_started?'pending':'deleting',new Date(now.getTime()+3_600_000).toISOString(),held?error.code:'CLEANUP_RETRY_REQUIRED',id,lease).run();
    return held?'held':'failed';
  }
}

export async function unpublishHqMedia(db:D1Database,bucket:R2Bucket,tenantId:string,id:string):Promise<void> {
  if(!await db.prepare('SELECT id FROM hq_media WHERE id=? AND tenant_id=?').bind(id,tenantId).first())throw new HqMediaError('NOT_FOUND',404,'メディアが見つかりません');
  const row=await db.prepare(`SELECT p.* FROM hq_media_publications p JOIN hq_media h ON h.media_id=p.media_id WHERE h.id=? AND h.tenant_id=? AND p.tenant_id=?`)
    .bind(id,tenantId,tenantId).first<{id:string;media_id:string;r2_key:string}>();
  if(!row)return;
  await assertHqMediaUnused(db,row.media_id,[row.r2_key],false);
  const job=await enqueueHqMediaCleanup(db,{tenantId,mediaId:row.media_id,kind:'publication',subjectId:row.id,keys:[row.r2_key]});
  const result=await runHqMediaCleanupJob(db,bucket,job);
  if(result!=='done')throw new HqMediaError('CLEANUP_PENDING',409,'公開取り消しの処理を記録しました。確認または再試行を待ってください');
}
