import type { HqMediaStorageQuota } from '@line-crm/shared';

export class HqMediaStorageError extends Error {
  constructor(readonly code = 'HQ_MEDIA_QUOTA_EXCEEDED', message = '統括の保存容量が足りません。不要な素材を整理してください') { super(message); }
}

export async function getHqMediaQuota(db: D1Database, tenantId: string): Promise<HqMediaStorageQuota> {
  const row = await db.prepare('SELECT * FROM hq_media_storage_usage WHERE tenant_id=?').bind(tenantId)
    .first<{ usage_bytes: number; reserved_bytes: number; limit_bytes: number }>();
  if (!row) throw new Error('統括の容量を取得できません');
  const usageBytes = Number(row.usage_bytes), reservedBytes = Number(row.reserved_bytes), limitBytes = Number(row.limit_bytes);
  const usageRate = limitBytes > 0 ? (usageBytes + reservedBytes) / limitBytes : 1;
  return { scope: 'hq-media-library', excludedScopes: ['hq-templates'], usageBytes, reservedBytes, limitBytes,
    remainingBytes: Math.max(0, limitBytes - usageBytes - reservedBytes), usageRate,
    state: usageRate >= 1 ? 'full' : usageRate >= .9 ? 'warning' : usageRate >= .8 ? 'notice' : 'normal' };
}

export async function reserveHqMedia(db: D1Database, tenantId: string, key: string, size: number): Promise<string> {
  const existing = await db.prepare("SELECT id FROM hq_media_storage_reservations WHERE tenant_id=? AND r2_key=? AND size_bytes=? AND julianday(expires_at)>julianday('now')")
    .bind(tenantId,key,size).first<{id:string}>();
  if (existing) return existing.id;
  if(await db.prepare('SELECT id FROM hq_media_storage_reservations WHERE r2_key=?').bind(key).first()) {
    throw new HqMediaStorageError('HQ_MEDIA_CLEANUP_PENDING','前の保存の後片付けを待っています。少し待って再試行してください');
  }
  const id = crypto.randomUUID();
  try {
    await db.prepare('INSERT INTO hq_media_storage_reservations(id,tenant_id,r2_key,size_bytes,expires_at) VALUES(?,?,?,?,?)')
      .bind(id, tenantId, key, size, new Date(Date.now() + 86_400_000).toISOString()).run();
  } catch (error) {
    const concurrent=await db.prepare("SELECT id FROM hq_media_storage_reservations WHERE tenant_id=? AND r2_key=? AND size_bytes=? AND julianday(expires_at)>julianday('now')")
      .bind(tenantId,key,size).first<{id:string}>();
    if(concurrent)return concurrent.id;
    if (String(error).includes('HQ_MEDIA_QUOTA_EXCEEDED')) throw new HqMediaStorageError();
    throw error;
  }
  return id;
}

/** 保存済みの余剰予約だけ解放する。不明な実体は消さず後日の掃除へ残す。 */
export async function abandonHqMedia(db:D1Database,_bucket:R2Bucket,reservationId:string,key:string):Promise<void> {
  const saved=await db.prepare('SELECT id FROM media WHERE r2_key=? UNION ALL SELECT id FROM hq_media_publications WHERE r2_key=? LIMIT 1').bind(key,key).first();
  if(saved){await db.prepare('DELETE FROM hq_media_storage_reservations WHERE id=?').bind(reservationId).run();return;}
  await db.prepare("UPDATE hq_media_storage_reservations SET last_error='PURGE_DEFERRED' WHERE id=?").bind(reservationId).run();
}

export function reservationFence(db: D1Database, id: string): D1PreparedStatement {
  return db.prepare("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM hq_media_storage_reservations WHERE id=? AND julianday(expires_at)>julianday('now')) THEN '{}' ELSE 'HQ_MEDIA_RESERVATION_EXPIRED' END)").bind(id);
}

/** D1のJSON fenceはSQLiteでは malformed JSON として返る。容量の競合へ正規化する。 */
export function rethrowHqMediaStorageError(error: unknown): never {
  if (/HQ_MEDIA_(?:RESERVATION|QUOTA)|malformed JSON/.test(String(error))) throw new HqMediaStorageError('HQ_MEDIA_RESERVATION_CONFLICT','容量の予約が変わりました。もう一度お試しください');
  throw error;
}


/** 競合などで残った書込は、消さずに容量台帳へ保留する。通常の保存予約には使わない。 */
export async function retainHqMediaObject(db:D1Database,tenantId:string,key:string,size:number):Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO hq_media_storage_reservations(id,tenant_id,r2_key,size_bytes,expires_at,last_error) VALUES(?,?,?,?,?,'PURGE_DEFERRED')")
    .bind(crypto.randomUUID(),tenantId,key,size,'1970-01-01T00:00:00Z').run();
}
