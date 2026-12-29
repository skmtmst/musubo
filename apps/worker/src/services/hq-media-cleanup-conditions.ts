import { tenantPurgePermissionCondition, musuboContractLiveCondition } from '@line-crm/db';
import type {HqCleanupJob} from './hq-media-cleanup-types.js';
import type {ReferenceScan} from './hq-media-reference-scan.js';

type Condition={sql:string;values:unknown[]};
/** 同じ条件をR2着手と最終確定のbatch内で評価する。 */
export function cleanupEligibility(job:HqCleanupJob,scan:ReferenceScan|undefined,now:Date, enabled=false):Condition{
  const clauses:string[]=[],values:unknown[]=[];
  const add=(sql:string,...args:unknown[])=>{clauses.push(sql);values.push(...args);};
  const media=job.media_id,tenant=job.tenant_id,iso=now.toISOString();

  add(`EXISTS(SELECT 1 FROM tenants permission_t WHERE permission_t.id=? AND ${tenantPurgePermissionCondition('permission_t', enabled)} AND NOT (EXISTS (SELECT 1 FROM musubo_tenant_billing cleanup_ended WHERE cleanup_ended.tenant_id=permission_t.id AND cleanup_ended.status='ended') AND ${musuboContractLiveCondition('permission_t')}))`,tenant);
  add('NOT EXISTS(SELECT 1 FROM hq_media_publications WHERE media_id=?)',media);
  add('NOT EXISTS(SELECT 1 FROM media_usages WHERE media_id=?)',media);
  add("NOT EXISTS(SELECT 1 FROM media WHERE id=? AND COALESCE(public_url,'')<>'')",media);
  if(scan)add('(SELECT json_group_array(id) FROM(SELECT id FROM line_accounts WHERE tenant_id=? ORDER BY id))=?',tenant,JSON.stringify(scan.accounts));
  if(job.kind==='reservation'){
    // 期限後24hに加え発見後24hも待つ。旧来の1970年期限の保留にも猶予を保証する。
    add('EXISTS(SELECT 1 FROM hq_media_cleanup_jobs WHERE id=? AND julianday(created_at)<=julianday(?)-1)',job.id,iso);
    add("EXISTS(SELECT 1 FROM hq_media_storage_reservations WHERE id=? AND tenant_id=? AND julianday(expires_at)<=julianday(?)-1 AND (last_error IS NULL OR last_error='PURGE_DEFERRED'))",job.subject_id,tenant,iso);
    if(scan)add('EXISTS(SELECT 1 FROM hq_media_storage_reservations WHERE id=? AND r2_key=?)',job.subject_id,scan.keys[0]);
    add('NOT EXISTS(SELECT 1 FROM hq_media_storage_reservations r WHERE r.id=? AND(EXISTS(SELECT 1 FROM media WHERE r2_key=r.r2_key) OR EXISTS(SELECT 1 FROM media_versions WHERE r2_key=r.r2_key) OR EXISTS(SELECT 1 FROM hq_media_publications WHERE r2_key=r.r2_key)))',job.subject_id);
    return {sql:clauses.join(' AND '),values};
  }
  add('EXISTS(SELECT 1 FROM hq_media h JOIN media m ON m.id=h.media_id WHERE h.media_id=? AND h.tenant_id=? AND m.line_account_id IS NULL)',media,tenant);
  if(scan)add('(SELECT json_group_array(id) FROM(SELECT id FROM hq_media WHERE media_id=? AND tenant_id=? ORDER BY id))=?',media,tenant,JSON.stringify(scan.hqIds));
  if(scan)add('(SELECT json_group_array(id) FROM(SELECT id FROM banner_images WHERE media_id=? AND tenant_id=? ORDER BY id))=?',media,tenant,JSON.stringify(scan.bannerIds));
  if(job.kind==='version'){
    add(`EXISTS(SELECT 1 FROM media_versions v JOIN media m ON m.id=v.media_id WHERE v.id=? AND v.media_id=? AND v.r2_key<>m.r2_key AND julianday(v.created_at)<=julianday(?)-90)`,job.subject_id,media,iso);
    if(scan)add('EXISTS(SELECT 1 FROM media_versions WHERE id=? AND r2_key=?)',job.subject_id,scan.keys[0]);
  }else{
    add(`EXISTS(SELECT 1 FROM hq_media_trash t JOIN hq_media h ON h.id=t.hq_media_id WHERE h.id=? AND h.tenant_id=? AND h.media_id=? AND julianday(t.deleted_at)<=julianday(?)-30)`,job.subject_id,tenant,media,iso);
    add('NOT EXISTS(SELECT 1 FROM banner_images WHERE media_id=? AND deleted_at IS NULL)',media);
    add(`NOT EXISTS(SELECT 1 FROM banner_generations g JOIN banner_images b ON(g.reference_image_id=b.id OR g.id=b.generation_id) WHERE b.media_id=? AND g.status IN('queued','running'))`,media);
    add(`NOT EXISTS(SELECT 1 FROM banner_generations WHERE tenant_id=? AND status IN('queued','running') AND reference_images IS NOT NULL AND NOT json_valid(reference_images))`,tenant);
    add(`NOT EXISTS(SELECT 1 FROM banner_generations g,json_tree(CASE WHEN json_valid(g.reference_images) THEN g.reference_images ELSE '[]' END) ref JOIN banner_images b ON b.id=ref.value WHERE b.media_id=? AND g.tenant_id=? AND g.status IN('queued','running') AND ref.type='text')`,media,tenant);
    add('NOT EXISTS(SELECT 1 FROM media_versions v JOIN media m ON m.id=v.media_id WHERE v.media_id=? AND v.r2_key<>m.r2_key AND(julianday(v.created_at) IS NULL OR julianday(v.created_at)>julianday(?)-90))',media,iso);
    if(scan)add('(SELECT json_group_array(r2_key) FROM(SELECT r2_key FROM media WHERE id=? UNION SELECT r2_key FROM media_versions WHERE media_id=? UNION SELECT r2_key FROM hq_media_publications WHERE media_id=? ORDER BY r2_key))=?',media,media,media,JSON.stringify(scan.keys));
  }
  return {sql:clauses.join(' AND '),values};
}
