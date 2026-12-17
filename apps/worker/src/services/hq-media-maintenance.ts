import type { Env } from '../worker-env.js';
import { cleanExpiredHqMedia } from './hq-media-storage.js';
import { enqueueHqMediaCleanup, hqMediaKeys, runHqMediaCleanupJob } from './hq-media-lifecycle.js';

/** 統括だけを掃除する。失敗行の次回時刻を延ばし、他の行を進める。 */
export async function runHqMediaMaintenance(env:Pick<Env['Bindings'],'DB'|'IMAGES'>,options:{now?:Date;limit?:number}={}) {
  const now=options.now ?? new Date(),limit=Math.max(1,Math.min(50,Math.trunc(options.limit ?? 10))),db=env.DB,iso=now.toISOString();
  await cleanExpiredHqMedia(db,env.IMAGES,undefined,now,limit);
  const trash=await db.prepare(`SELECT h.id,h.media_id,h.tenant_id FROM hq_media_trash t JOIN hq_media h ON h.id=t.hq_media_id
    WHERE julianday(t.deleted_at)<=julianday(?)-30 ORDER BY t.deleted_at,h.id LIMIT ?`).bind(iso,limit).all<{id:string;media_id:string;tenant_id:string}>();
  for(const row of trash.results)await enqueueHqMediaCleanup(db,{tenantId:row.tenant_id,mediaId:row.media_id,kind:'media',subjectId:row.id,keys:await hqMediaKeys(db,row.media_id)});
  const versions=await db.prepare(`SELECT v.id,v.media_id,v.r2_key,h.tenant_id FROM media_versions v JOIN media m ON m.id=v.media_id JOIN hq_media h ON h.media_id=m.id
    WHERE v.r2_key<>m.r2_key AND julianday(v.created_at)<=julianday(?)-90 AND NOT EXISTS(SELECT 1 FROM hq_media_publications p WHERE p.source_key=v.r2_key)
    ORDER BY v.created_at,v.id LIMIT ?`).bind(iso,limit).all<{id:string;media_id:string;r2_key:string;tenant_id:string}>();
  for(const row of versions.results)await enqueueHqMediaCleanup(db,{tenantId:row.tenant_id,mediaId:row.media_id,kind:'version',subjectId:row.id,keys:[row.r2_key]});
  const jobs=await db.prepare(`SELECT id FROM hq_media_cleanup_jobs WHERE state IN ('pending','deleting') AND julianday(next_attempt_at)<=julianday(?)
    AND (lease_token IS NULL OR julianday(lease_expires_at)<=julianday(?)) ORDER BY next_attempt_at,created_at,id LIMIT ?`).bind(iso,iso,limit).all<{id:string}>();
  const result={done:0,held:0,failed:0};
  for(const row of jobs.results)result[await runHqMediaCleanupJob(db,env.IMAGES,row.id,now)]++;
  return result;
}
