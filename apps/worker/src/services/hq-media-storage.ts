import type { HqMediaStorageQuota } from '@line-crm/shared';

export const HQ_MEDIA_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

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
  if(!(key.startsWith(`private/hq-media/${tenantId}/`) || key.startsWith('hq-media-published/')))
    throw new HqMediaStorageError('HQ_MEDIA_RESERVATION_SCOPE_INVALID','統括の保存先では予約できません');
  const existing = await db.prepare("SELECT id FROM hq_media_storage_reservations WHERE tenant_id=? AND r2_key=? AND size_bytes=? AND julianday(expires_at)>julianday('now')")
    .bind(tenantId,key,size).first<{id:string}>();
  if (existing) return existing.id;
  // 同じ処理の再試行では鍵を上書きで回収せず、予約の期限を原子的に取り直す。
  const renewed=await db.prepare(`UPDATE hq_media_storage_reservations SET expires_at=?,last_error=NULL
    WHERE tenant_id=? AND r2_key=? AND size_bytes=? AND julianday(expires_at)<=julianday('now')
      AND NOT EXISTS(SELECT 1 FROM hq_media_cleanup_jobs j WHERE j.kind='reservation' AND j.subject_id=hq_media_storage_reservations.id AND (j.state='deleting' OR(j.state='manual' AND j.destructive_started=1)))
      AND EXISTS(SELECT 1 FROM hq_media_storage_usage q WHERE q.tenant_id=hq_media_storage_reservations.tenant_id
        AND q.usage_bytes+q.reserved_bytes+size_bytes-CASE WHEN last_error='PURGE_DEFERRED' THEN size_bytes ELSE 0 END<=q.limit_bytes)
    RETURNING id`).bind(new Date(Date.now()+86_400_000).toISOString(),tenantId,key,size).first<{id:string}>();
  if(renewed){
    await db.prepare("UPDATE hq_media_cleanup_jobs SET state='canceled',finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE kind='reservation' AND subject_id=? AND state IN('pending','scanning','manual') AND destructive_started=0").bind(renewed.id).run();
    return renewed.id;
  }
  const concurrentRenewal=await db.prepare("SELECT id FROM hq_media_storage_reservations WHERE tenant_id=? AND r2_key=? AND size_bytes=? AND julianday(expires_at)>julianday('now')")
    .bind(tenantId,key,size).first<{id:string}>();
  if(concurrentRenewal)return concurrentRenewal.id;
  const expired=await db.prepare("SELECT id FROM hq_media_storage_reservations WHERE tenant_id=? AND r2_key=? AND size_bytes=? AND julianday(expires_at)<=julianday('now')")
    .bind(tenantId,key,size).first<{id:string}>();
  if(expired && !await db.prepare("SELECT 1 FROM hq_media_cleanup_jobs WHERE kind='reservation' AND subject_id=? AND(state='deleting' OR(state='manual' AND destructive_started=1))").bind(expired.id).first())throw new HqMediaStorageError();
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
    if (storageErrorCode(error)==='HQ_MEDIA_QUOTA_EXCEEDED') throw new HqMediaStorageError();
    throw error;
  }
  return id;
}

/** 保存済みの余剰予約だけ解放する。不明な実体は消さず後日の掃除へ残す。 */
export async function abandonHqMedia(db:D1Database,bucket:R2Bucket,reservationId:string,key:string):Promise<void> {
  const saved=await db.prepare('SELECT id FROM media WHERE r2_key=? UNION ALL SELECT id FROM hq_media_publications WHERE r2_key=? LIMIT 1').bind(key,key).first();
  if(saved){await db.prepare('DELETE FROM hq_media_storage_reservations WHERE id=?').bind(reservationId).run();return;}
  try {
    if(await bucket.head(key)===null){
      await db.prepare('DELETE FROM hq_media_storage_reservations WHERE id=?').bind(reservationId).run();
      return;
    }
  } catch { /* 実体の有無が不明なら予約を保つ。R2への削除・書込はしない。 */ }
  await db.prepare("UPDATE hq_media_storage_reservations SET last_error='PURGE_DEFERRED' WHERE id=?").bind(reservationId).run();
}

export function reservationFence(db: D1Database, id: string): D1PreparedStatement {
  // 不正な予約だけ専用triggerへ渡す。有効ならINSERTは0行で、副作用を起こさない。
  return db.prepare(`INSERT INTO hq_media_storage_reservations(id,tenant_id,r2_key,size_bytes,expires_at,last_error)
    SELECT 'reservation-check:'||?,'','reservation-check:'||?,1,'1970-01-01','RESERVATION_CHECK'
    WHERE NOT EXISTS(SELECT 1 FROM hq_media_storage_reservations WHERE id=? AND julianday(expires_at)>julianday('now'))`).bind(id,id,id);
}

/** SQLiteのRAISEコードとD1の同コードの包みだけを完全一致で判別する。 */
function storageErrorCode(error:unknown):'HQ_MEDIA_RESERVATION_EXPIRED'|'HQ_MEDIA_QUOTA_EXCEEDED'|null {
  let current=error;
  for(let depth=0;depth<5 && current && typeof current==='object';depth++) {
    const value=current as {code?:unknown;message?:unknown;cause?:unknown};
    for(const candidate of [value.code,value.message]) {
      if(typeof candidate!=='string')continue;
      const code=candidate.replace(/^D1_ERROR: /,'').replace(/: SQLITE_CONSTRAINT(?:_TRIGGER)?$/,'');
      if(code==='HQ_MEDIA_RESERVATION_EXPIRED' || code==='HQ_MEDIA_QUOTA_EXCEEDED')return code;
    }
    current=value.cause;
  }
  return null;
}

export function rethrowHqMediaStorageError(error: unknown): never {
  if(error instanceof HqMediaStorageError)throw error;
  const code=storageErrorCode(error);
  if(code==='HQ_MEDIA_QUOTA_EXCEEDED')throw new HqMediaStorageError();
  if(code==='HQ_MEDIA_RESERVATION_EXPIRED')throw new HqMediaStorageError(code,'容量の予約が失効しました。もう一度お試しください');
  throw error;
}


/** 競合などで残った書込は、消さずに容量台帳へ保留する。通常の保存予約には使わない。 */
export async function retainHqMediaObject(db:D1Database,tenantId:string,key:string,size:number):Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO hq_media_storage_reservations(id,tenant_id,r2_key,size_bytes,expires_at,last_error) VALUES(?,?,?,?,?,'PURGE_DEFERRED')")
    .bind(crypto.randomUUID(),tenantId,key,size,new Date(Date.now()+86_400_000).toISOString()).run();
}
