import { retainHqMediaObject } from './hq-media-storage.js';
import { toJstString } from '@line-crm/db';

/** コピーの原本・初版・配布記録を同時確定し、競合時に編集可能な孤児を店へ残さない。 */
export async function saveHqMediaDelivery(db: D1Database, bucket: R2Bucket, input: {
  tenantId: string; hqMediaId: string; bannerImageId?: string; accountId: string; bytes: Uint8Array;
  filename: string; mimeType: string; width: number | null; height: number | null;
  folderId?: string | null; actorId: string | null;
}): Promise<{lineAccountId: string; mediaId: string; alreadyDelivered: boolean}> {
  const id = crypto.randomUUID(), now = toJstString(new Date());
  const ext = input.mimeType === 'image/png' ? 'png' : input.mimeType === 'image/webp' ? 'webp' : 'jpg';
  const key = `media/${crypto.randomUUID()}.${ext}`;
  const receipt = () => db.prepare('SELECT media_id FROM hq_media_deliveries WHERE hq_media_id=? AND line_account_id=?')
    .bind(input.hqMediaId, input.accountId).first<{media_id:string}>();
  const ensureBannerReceipt = async(mediaId: string) => {
    if(input.bannerImageId) await db.prepare('INSERT OR IGNORE INTO banner_image_deliveries(id,banner_image_id,line_account_id,media_id,delivered_by,created_at) VALUES(?,?,?,?,?,?)')
      .bind(crypto.randomUUID(),input.bannerImageId,input.accountId,mediaId,input.actorId,now).run();
  };
  const previous = await receipt();
  if (previous) { await ensureBannerReceipt(previous.media_id); return { lineAccountId: input.accountId, mediaId: previous.media_id, alreadyDelivered: true }; }
  try {
    await bucket.put(key, input.bytes, { httpMetadata: {contentType:input.mimeType} });
    const statements = [
      db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM line_accounts a JOIN hq_media h ON h.tenant_id=a.tenant_id WHERE a.id=? AND a.tenant_id=? AND h.id=?) THEN '{}' ELSE 'HQ_MEDIA_DELIVERY_SCOPE_INVALID' END)")
        .bind(input.accountId,input.tenantId,input.hqMediaId),
      db.prepare(`INSERT INTO media(id,line_account_id,folder_id,kind,filename,mime_type,size_bytes,width,height,r2_key,uploaded_by,created_at)
        VALUES(?,?,?,'image',?,?,?,?,?,?,?,?)`).bind(id,input.accountId,input.folderId ?? null,input.filename,input.mimeType,input.bytes.length,input.width,input.height,key,input.actorId,now),
      db.prepare(`INSERT INTO media_versions(id,media_id,version_no,r2_key,mime_type,size_bytes,width,height,scan_status,scanned_at,uploaded_by,created_at,published_at)
        VALUES(?,?,1,?,?,?,?,?,'verified',?,?,?,?)`).bind(crypto.randomUUID(),id,key,input.mimeType,input.bytes.length,input.width,input.height,now,input.actorId,now,now),
    ];
    if (input.bannerImageId) statements.push(db.prepare(`INSERT INTO banner_image_deliveries(id,banner_image_id,line_account_id,media_id,delivered_by,created_at) VALUES(?,?,?,?,?,?)`)
      .bind(crypto.randomUUID(),input.bannerImageId,input.accountId,id,input.actorId,now));
    else statements.push(db.prepare('INSERT INTO hq_media_deliveries(hq_media_id,line_account_id,media_id,delivered_by,created_at) VALUES(?,?,?,?,?)')
      .bind(input.hqMediaId,input.accountId,id,input.actorId,now));
    await db.batch(statements);
    return {lineAccountId:input.accountId,mediaId:id,alreadyDelivered:false};
  } catch (error) {
    const existing = await receipt();
    // 確定済みの応答喪失と、別要求が先に配布した競合を区別する。
    if (existing?.media_id !== id) await retainHqMediaObject(db,input.tenantId,key,input.bytes.length);
    if (existing) { await ensureBannerReceipt(existing.media_id); return {lineAccountId:input.accountId,mediaId:existing.media_id,alreadyDelivered:existing.media_id !== id}; }
    throw error;
  }
}
