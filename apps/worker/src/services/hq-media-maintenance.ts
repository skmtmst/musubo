import type {Env} from '../worker-env.js';
import {enqueueHqMediaCleanup,hqMediaKeys,runHqMediaCleanupJob} from './hq-media-cleanup.js';

/** 全列の検査を行うため、D1の1実行の問い合わせ上限内で1件ずつ進める。 */
export async function runHqMediaMaintenance(env:Pick<Env['Bindings'],'DB'|'IMAGES'>,options:{now?:Date;limit?:number}={}){
  const now=options.now??new Date(),limit=1,db=env.DB,iso=now.toISOString();
  // 予定済み・完了済みを候補から除く。保留行で後続の発見を詰まらせない。
  const missing=(kind:string,subject:string)=>`NOT EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE j.kind='${kind}' AND j.subject_id=${subject} AND j.state<>'canceled')`;
  const trash=await db.prepare(`SELECT h.id,h.media_id,h.tenant_id FROM hq_media_trash t JOIN hq_media h ON h.id=t.hq_media_id JOIN media m ON m.id=h.media_id
    WHERE julianday(t.deleted_at)<=julianday(?)-30 AND m.r2_key LIKE 'private/hq-media/'||h.tenant_id||'/%'
    AND ${missing('media','h.id')} ORDER BY t.deleted_at,h.id LIMIT ?`).bind(iso,limit).all<{id:string;media_id:string;tenant_id:string}>();
  for(const row of trash.results)await enqueueHqMediaCleanup(db,{tenantId:row.tenant_id,mediaId:row.media_id,kind:'media',subjectId:row.id,keys:await hqMediaKeys(db,row.media_id)});
  const versions=await db.prepare(`SELECT v.id,v.media_id,v.r2_key,h.tenant_id FROM media_versions v JOIN media m ON m.id=v.media_id JOIN hq_media h ON h.media_id=m.id
    WHERE v.r2_key<>m.r2_key AND julianday(v.created_at)<=julianday(?)-90 AND v.r2_key LIKE 'private/hq-media/'||h.tenant_id||'/%'
    AND ${missing('version','v.id')} ORDER BY v.created_at,v.id LIMIT ?`).bind(iso,limit).all<{id:string;media_id:string;r2_key:string;tenant_id:string}>();
  for(const row of versions.results)await enqueueHqMediaCleanup(db,{tenantId:row.tenant_id,mediaId:row.media_id,kind:'version',subjectId:row.id,keys:[row.r2_key]});
  const reservations=await db.prepare(`SELECT r.id,r.tenant_id,r.r2_key FROM hq_media_storage_reservations r WHERE julianday(r.expires_at)<=julianday(?)
    AND r.r2_key LIKE 'private/hq-media/'||r.tenant_id||'/%' AND ${missing('reservation','r.id')} ORDER BY r.expires_at,r.id LIMIT ?`)
    .bind(iso,limit).all<{id:string;tenant_id:string;r2_key:string}>();
  for(const row of reservations.results)await enqueueHqMediaCleanup(db,{tenantId:row.tenant_id,mediaId:`reservation:${row.id}`,kind:'reservation',subjectId:row.id,keys:[row.r2_key]});
  const jobs=await db.prepare(`SELECT id FROM hq_media_cleanup_jobs WHERE state IN('pending','deleting') AND julianday(next_attempt_at)<=julianday(?)
    AND(lease_token IS NULL OR julianday(lease_expires_at)<=julianday(?))
    ORDER BY CASE WHEN attempts=0 THEN 0 ELSE 1 END,next_attempt_at,created_at,id LIMIT ?`).bind(iso,iso,limit).all<{id:string}>();
  const result={done:0,held:0,failed:0};
  for(const row of jobs.results)result[await runHqMediaCleanupJob(db,env.IMAGES,row.id,now)]++;
  return result;
}
