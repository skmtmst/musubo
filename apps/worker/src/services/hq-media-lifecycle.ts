import { HqMediaError } from './hq-media-errors.js';

/** ゴミ箱は印だけ。原本・版・公開画像・配布先の実体と容量を維持する。 */
export async function trashHqMedia(db:D1Database,tenantId:string,id:string):Promise<void> {
  if(!await db.prepare('SELECT id FROM hq_media WHERE id=? AND tenant_id=?').bind(id,tenantId).first())throw new HqMediaError('NOT_FOUND',404,'メディアが見つかりません');
  await db.prepare("INSERT OR IGNORE INTO hq_media_trash(hq_media_id,tenant_id,deleted_at,reason) VALUES(?,?,?,'manual')").bind(id,tenantId,new Date().toISOString()).run();
}

export function restoreHqMediaStatements(db:D1Database,tenantId:string,id:string):D1PreparedStatement[] {
  return [db.prepare('DELETE FROM hq_media_trash WHERE tenant_id=? AND hq_media_id=?').bind(tenantId,id),
    db.prepare("UPDATE hq_media_cleanup_jobs SET state='canceled',finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id=? AND subject_id=? AND kind='media' AND state IN('pending','scanning','manual') AND destructive_started=0").bind(tenantId,id)];
}


/** 公開の取消は新しい選択だけを止め、既発行URL・実体・容量は保つ。 */
export async function unpublishHqMedia(db:D1Database,_bucket:R2Bucket,tenantId:string,id:string) {
  const row=await db.prepare('SELECT media_id FROM hq_media WHERE id=? AND tenant_id=?').bind(id,tenantId).first<{media_id:string}>();
  if(!row)throw new HqMediaError('NOT_FOUND',404,'メディアが見つかりません');
  await db.prepare("UPDATE hq_media_publications SET state='withdrawn' WHERE media_id=? AND tenant_id=?").bind(row.media_id,tenantId).run();
  return {status:'withdrawn' as const,existingDeliveryUrlsRemainAvailable:true,message:'取消済み・送信済みのメッセージの画像は表示され続けます'};
}
