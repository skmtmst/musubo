import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { getHqMedia } from './hq-media-library.js';
import { checkMediaGate } from './file-scan.js';
import { getPinnedMediaObject } from './media-upload-storage.js';
import { abandonHqMedia, HqMediaStorageError, reserveHqMedia, reservationFence, rethrowHqMediaStorageError } from './hq-media-storage.js';

/** 認可は呼出元の統括ルートで行い、DBの所属と検査結果を読み直す。 */
export async function hqMediaContent(c: Context<Env>, publish: boolean) {
  const tenantId = c.get('staff')!.tenantId!;
  const row = await getHqMedia(c.env.DB, tenantId, c.req.param('id')!);
  if (!row || publish && (row.archived_at || row.deleted_at)) return c.json({ success: false, error: 'メディアが見つかりません' }, 404);
  if(await c.env.DB.prepare("SELECT 1 FROM hq_media_cleanup_jobs WHERE tenant_id=? AND media_id=? AND kind='media' AND (state='deleting' OR(state='manual' AND destructive_started=1))").bind(tenantId,row.media_id).first())
    return c.json({success:false,code:'HQ_MEDIA_DELETING',error:'完全削除の処理中です。完了または再試行をお待ちください'},409);
  const existing=()=>c.env.DB.prepare('SELECT id,r2_key,state FROM hq_media_publications WHERE media_id=? AND tenant_id=?').bind(row.media_id,tenantId).first<{id:string;r2_key:string;state:string}>();
  const response=(receipt:{id:string;r2_key:string},status:200|201=200)=>c.json({success:true,data:{id:receipt.id,status:'active',purpose:'line-delivery',url:`${c.env.WORKER_URL || new URL(c.req.url).origin}/images/${receipt.r2_key}`}},status);
  if(publish){const prior=await existing();if(prior){
    await c.env.DB.prepare("UPDATE hq_media_publications SET state='active' WHERE id=? AND tenant_id=?").bind(prior.id,tenantId).run();
    return response(prior);
  }}
  const gate = await checkMediaGate(c.env.DB, c.env.IMAGES, { id: row.media_id, lineAccountId: null, r2Key: row.r2_key,
    filename: row.filename, mimeType: row.mime_type, sizeBytes: row.size_bytes, width: row.width, height: row.height });
  if (!gate.allowed) return c.json({ success: false, code: gate.code, error: gate.message }, 409);
  const object = await getPinnedMediaObject(c.env.IMAGES, row.r2_key, gate.etag);
  if (!object) return c.json({ success: false, error: 'ファイルが見つかりません' }, 404);
  if (!publish) return new Response(object.body, { headers: { 'Content-Type': row.mime_type,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
  // 明示されたLINE配信用の公開操作だけが、原本とは別の不変キーを作る。
  const id = crypto.randomUUID(), ext = row.mime_type === 'image/png' ? 'png' : row.mime_type === 'image/webp' ? 'webp' : 'jpg';
  const key = `hq-media-published/${id}.${ext}`;
  const bytes = new Uint8Array(await object.arrayBuffer());
  let reservation: string;
  try { reservation = await reserveHqMedia(c.env.DB, tenantId, key, bytes.byteLength); }
  catch (error) { if (error instanceof HqMediaStorageError) return c.json({ success: false, code: error.code, error: error.message }, 409); throw error; }
  try {
    await c.env.IMAGES.put(key, bytes, { httpMetadata: { contentType: row.mime_type } });
    await c.env.DB.batch([reservationFence(c.env.DB, reservation),
      c.env.DB.prepare('INSERT INTO hq_media_publications(id,tenant_id,media_id,r2_key,source_key,size_bytes) VALUES(?,?,?,?,?,?)')
        .bind(id, tenantId, row.media_id, key, row.r2_key, bytes.byteLength),
      c.env.DB.prepare('DELETE FROM hq_media_storage_reservations WHERE id=?').bind(reservation),
    ]);
  } catch(error) {
    await abandonHqMedia(c.env.DB,c.env.IMAGES,reservation,key);
    const committed=await existing();if(committed?.state==='active')return response(committed);
    rethrowHqMediaStorageError(error);
  }
  const base = c.env.WORKER_URL || new URL(c.req.url).origin;
  return c.json({ success: true, data: { id, status:'active', purpose: 'line-delivery', url: `${base}/images/${key}` } }, 201);
}
