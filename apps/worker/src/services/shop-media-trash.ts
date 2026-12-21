/** アーカイブとは別に明示的なゴミ箱入りを記録する。R2はここでは変更しない。 */
export async function trashShopMedia(db:D1Database,id:string,accountId:string,actorId:string|null,now=new Date()){
 const generation=crypto.randomUUID(),iso=now.toISOString();
 await db.batch([
  db.prepare(`INSERT OR IGNORE INTO shop_media_trash(media_id,line_account_id,generation,deleted_at,deleted_by)
   SELECT id,line_account_id,?,?,? FROM media WHERE id=? AND line_account_id=? AND NOT EXISTS(SELECT 1 FROM hq_media WHERE media_id=media.id) AND NOT EXISTS(SELECT 1 FROM hq_media_readonly_copies WHERE media_id=media.id)`)
   .bind(generation,iso,actorId,id,accountId),
  db.prepare(`UPDATE media SET archived_at=COALESCE(archived_at,?),archived_by=COALESCE(archived_by,?),archive_reason=COALESCE(archive_reason,'ゴミ箱') WHERE id=? AND line_account_id=? AND EXISTS(SELECT 1 FROM shop_media_trash WHERE media_id=media.id)`).bind(iso,actorId,id,accountId),
 ]);
 const found=await db.prepare('SELECT 1 FROM shop_media_trash WHERE media_id=? AND line_account_id=?').bind(id,accountId).first();
 if(!found)throw new Error('SHOP_MEDIA_CONFLICT');
}
