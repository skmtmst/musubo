import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { getHqMedia } from './hq-media-library.js';
import { checkMediaGate } from './file-scan.js';
import { getPinnedMediaObject } from './media-upload-storage.js';
import { HqMediaStorageError } from './hq-media-storage.js';
import { withHqMediaMessagePublication } from './hq-media-publication.js';
import { HqMediaMessageUrlError } from './hq-media-message-url.js';
/** 認可は呼出元の統括ルートで行い、DBの所属と検査結果を読み直す。 */
export async function hqMediaContent(c: Context<Env>, publish: boolean) {
  const tenantId = c.get('staff')!.tenantId!;
  const row = await getHqMedia(c.env.DB, tenantId, c.req.param('id')!);
  if (!row || publish && (row.archived_at || row.deleted_at)) return c.json({ success: false, error: 'メディアが見つかりません' }, 404);
  if(await c.env.DB.prepare("SELECT 1 FROM hq_media_cleanup_jobs WHERE tenant_id=? AND media_id=? AND kind='media' AND (state='deleting' OR(state='manual' AND destructive_started=1))").bind(tenantId,row.media_id).first())
    return c.json({success:false,code:'HQ_MEDIA_DELETING',error:'完全削除の処理中です。完了または再試行をお待ちください'},409);
  if(publish) {
    const base=c.env.WORKER_URL||new URL(c.req.url).origin;
    const prior=await c.env.DB.prepare('SELECT id FROM hq_media_publications WHERE media_id=? AND tenant_id=?').bind(row.media_id,tenantId).first();
    try {
      const data=await withHqMediaMessagePublication(c.env.DB,tenantId,`${base}/api/hq/media/${encodeURIComponent(row.id)}/content`,{bucket:c.env.IMAGES,publicBaseUrl:base},async(url,commit)=>{
        await commit([]);
        const receipt=await c.env.DB.prepare('SELECT id FROM hq_media_publications WHERE media_id=? AND tenant_id=?').bind(row.media_id,tenantId).first<{id:string}>();
        return {id:receipt!.id,status:'active',purpose:'line-delivery',url};
      },true);
      return c.json({success:true,data},prior?200:201);
    }catch(error){if(error instanceof HqMediaStorageError)return c.json({success:false,code:error.code,error:error.message},409);if(error instanceof HqMediaMessageUrlError)return c.json({success:false,error:error.message},409);throw error;}
  }
  const gate = await checkMediaGate(c.env.DB, c.env.IMAGES, { id: row.media_id, lineAccountId: null, r2Key: row.r2_key,
    filename: row.filename, mimeType: row.mime_type, sizeBytes: row.size_bytes, width: row.width, height: row.height });
  if (!gate.allowed) return c.json({ success: false, code: gate.code, error: gate.message }, 409);
  const object = await getPinnedMediaObject(c.env.IMAGES, row.r2_key, gate.etag, {kind:'deliver',db:c.env.DB});
  if (!object) return c.json({ success: false, error: 'ファイルが見つかりません' }, 404);
  return new Response(object.body, { headers: { 'Content-Type': row.mime_type,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
}
