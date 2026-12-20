import {ShopMediaHold} from './shop-media-coverage.js';
export type ShopJob={id:string;media_id:string;line_account_id:string;tenant_id:string;kind:'media'|'version';subject_id:string;generation:string;revision:number;state:string;destructive_started:number;keys_json:string;tokens_json:string;scan_json:string|null;lease_token:string;failure_count:number};
export function shopEligibility(job:ShopJob,now:Date){
 const sql=`EXISTS(SELECT 1 FROM media m JOIN line_accounts a ON a.id=m.line_account_id WHERE m.id=? AND m.line_account_id=? AND a.tenant_id=? AND (?='version' OR COALESCE(m.public_url,'')=''))
 AND NOT EXISTS(SELECT 1 FROM hq_media WHERE media_id=?) AND NOT EXISTS(SELECT 1 FROM hq_media_readonly_copies WHERE media_id=?)
 AND NOT EXISTS(SELECT 1 FROM hq_media_deliveries WHERE media_id=?) AND NOT EXISTS(SELECT 1 FROM banner_image_deliveries WHERE media_id=?)
 AND NOT EXISTS(SELECT 1 FROM hq_media_publications WHERE media_id=?) AND (?='version' OR NOT EXISTS(SELECT 1 FROM media_usages WHERE media_id=?))
 AND NOT EXISTS(SELECT 1 FROM media_upload_sessions WHERE target_media_id=? AND status IN('pending','verified'))
 AND NOT EXISTS(SELECT 1 FROM incoming_webhook_queue q JOIN incoming_webhooks w ON w.id=q.webhook_id WHERE q.status='pending' AND q.payload_encrypted IS NOT NULL AND(w.line_account_id IS NULL OR w.line_account_id=?))`;
 const values:unknown[]=[job.media_id,job.line_account_id,job.tenant_id,job.kind,...Array(5).fill(job.media_id),job.kind,job.media_id,job.media_id,job.line_account_id];
 const temporal=job.kind==='version'
 ? `EXISTS(SELECT 1 FROM media_versions v JOIN media m ON m.id=v.media_id WHERE v.id=? AND v.media_id=? AND v.r2_key<>m.r2_key AND EXISTS(SELECT 1 FROM shop_media_publication_history h WHERE h.version_id=v.id AND h.r2_key=v.r2_key AND h.state='unpublished') AND julianday(v.superseded_at)<=julianday(?)-90 AND v.superseded_at=?)`
 : `EXISTS(SELECT 1 FROM shop_media_trash t JOIN media m ON m.id=t.media_id WHERE t.media_id=? AND t.line_account_id=? AND m.archived_at IS NOT NULL AND julianday(t.deleted_at)<=julianday(?)-30 AND t.generation=?)
 AND EXISTS(SELECT 1 FROM media_versions v JOIN media m ON m.id=v.media_id WHERE v.media_id=? AND v.r2_key=m.r2_key)
 AND NOT EXISTS(SELECT 1 FROM media_versions v WHERE v.media_id=? AND NOT EXISTS(SELECT 1 FROM shop_media_publication_history h WHERE h.version_id=v.id AND h.r2_key=v.r2_key AND h.state='unpublished')) `;
 values.push(job.kind==='version'?job.subject_id:job.media_id,job.kind==='version'?job.media_id:job.line_account_id,now.toISOString(),job.generation);
 if(job.kind==='media')values.push(job.media_id,job.media_id);
 return {sql:`(${sql}) AND (${temporal})`,values};
}
export const safeShopKey=(key:string,account:string)=>key.length<=256 && key.startsWith(`media/${account}/final/`) && /^media\/[A-Za-z0-9_-]+\/final\/[A-Za-z0-9._-]+$/.test(key) && !/[\\%\u0000-\u001f]/.test(key) && !key.split('/').some(x=>!x||x==='.'||x==='..');
export async function shopKeys(db:D1Database,job:ShopJob){
 const q=job.kind==='version'?db.prepare('SELECT r2_key FROM media_versions WHERE id=? AND media_id=?').bind(job.subject_id,job.media_id)
 :db.prepare('SELECT r2_key FROM media WHERE id=? UNION SELECT r2_key FROM media_versions WHERE media_id=? ORDER BY r2_key').bind(job.media_id,job.media_id);
 const rows=await q.all<{r2_key:string}>(),keys=rows.results.map(r=>r.r2_key).sort();
 if(!keys.length || keys.length>100 || !keys.every(k=>safeShopKey(k,job.line_account_id)))throw new ShopMediaHold('SHOP_MEDIA_KEYS_UNVERIFIED');
 return keys;
}
