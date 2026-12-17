import { getMediaById, toJstString } from '@line-crm/db';
import { abandonHqMedia, reserveHqMedia, reservationFence, rethrowHqMediaStorageError } from './hq-media-storage.js';

/** 容量予約→R2→原本・初版・統括台帳の一括確定。登録経路をまたいで同じ容量枠を守る。 */
export async function uploadHqMedia(db: D1Database, bucket: R2Bucket, input: {
  tenantId: string; filename: string; mimeType: string; bytes: Uint8Array; width: number | null; height: number | null;
  actorId: string | null; folderId?: string | null; banner?: { projectId: string; sequence: number };
}) {
  const id = crypto.randomUUID(), imageId = crypto.randomUUID();
  const key = `private/hq-media/${input.tenantId}/${id}.${input.mimeType === 'image/png' ? 'png' : input.mimeType === 'image/webp' ? 'webp' : 'jpg'}`;
  const reservation = await reserveHqMedia(db, input.tenantId, key, input.bytes.byteLength);
  const now = toJstString(new Date());
  try {
    await bucket.put(key, input.bytes, { httpMetadata: { contentType: input.mimeType } });
    const statements = [reservationFence(db, reservation),
      db.prepare(`INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,width,height,r2_key,uploaded_by,created_at)
        VALUES(?,NULL,'image',?,?,?,?,?,?,?,?)`).bind(id, input.filename, input.mimeType, input.bytes.byteLength, input.width, input.height, key, input.actorId, now),
      db.prepare(`INSERT INTO media_versions(id,media_id,version_no,r2_key,mime_type,size_bytes,width,height,scan_status,scanned_at,uploaded_by,created_at,published_at)
        VALUES(?,?,1,?,?,?,?,?,'verified',?,?,?,?)`).bind(crypto.randomUUID(), id, key, input.mimeType, input.bytes.byteLength, input.width, input.height, now, input.actorId, now, now),
    ];
    if (input.banner) statements.push(db.prepare(`INSERT INTO banner_images(id,tenant_id,project_id,media_id,sequence,source,created_by,created_at)
      VALUES(?,?,?,?,?,'upload',?,?)`).bind(imageId, input.tenantId, input.banner.projectId, id, input.banner.sequence, input.actorId, now));
    else statements.push(db.prepare("INSERT INTO hq_media(id,tenant_id,media_id,folder_id,source,created_by) VALUES(?,?,?,?,'upload',?)")
      .bind(`hqm-${id}`, input.tenantId, id, input.folderId ?? null, input.actorId));
    await db.batch(statements);
    return { media: (await getMediaById(db, id, null))!, imageId, hqMediaId: `hqm-${id}` };
  } catch (error) {
    await abandonHqMedia(db, bucket, reservation, key);
    rethrowHqMediaStorageError(error);
  }
}
