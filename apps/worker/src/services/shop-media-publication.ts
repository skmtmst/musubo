/** 公開の記録と、既に削除されたキーの拒否を同じtransactionで行う。 */
export async function markShopMediaPublished(db:D1Database,key:string){
 await db.batch([
  db.prepare("INSERT INTO shop_media_cleanup_checks(job_id,lease_token,code) SELECT 'public','public','DELETED_REFERENCE' WHERE EXISTS(SELECT 1 FROM shop_media_deleted_tokens WHERE token=lower(?))").bind(key),
  db.prepare("UPDATE shop_media_publication_history SET state='published',observed_at=? WHERE r2_key=? AND state<>'published'").bind(new Date().toISOString(),key),
 ]);
}
