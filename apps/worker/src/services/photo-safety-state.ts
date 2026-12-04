import { photoSafetySql } from '@line-crm/db/photo-safety-sql';
export { photoSafetySql } from '@line-crm/db/photo-safety-sql';

export type VerifiedPhotoEvidence = {
 originalKey:string; reviewKey:string; publicKey:string;
 originalEtag:string; reviewEtag:string; publicEtag:string;
};

/** DBの検査記録だけでなく、R2の実物が検査した版のままか確かめる。 */
export async function verifiedPhotoEvidence(db:D1Database, photoId:string, accountId:string, bucket?:Pick<R2Bucket,'head'>):Promise<VerifiedPhotoEvidence | null> {
 if (!bucket) return null;
 try {
  const evidence = await db.prepare(`SELECT ps.r2_key,ps.review_r2_key,ps.public_r2_key,e.original_etag,e.review_etag,e.public_etag
   FROM nen_photo_submissions ps JOIN photo_safety_recheck_events e ON e.photo_id=ps.id AND e.line_account_id=ps.line_account_id
   JOIN media_file_scans s ON s.id=e.scan_id AND s.subject_kind='photo' AND s.subject_id=ps.id
     AND s.line_account_id=ps.line_account_id AND s.status='clean' AND s.confirmation_revision=e.scan_revision
   WHERE ps.id=? AND ps.line_account_id=? AND ${photoSafetySql('ps')}
     AND e.action='external_clean_v1' AND e.outcome='clean' AND e.original_sha256=ps.content_hash
     AND length(e.original_etag)>0 AND length(e.review_etag)>0 AND length(e.public_etag)>0
     AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.originalKey')=ps.r2_key
     AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.reviewKey')=ps.review_r2_key
     AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.publicKey')=ps.public_r2_key
     AND (NOT EXISTS (SELECT 1 FROM photo_safety_rechecks r WHERE r.photo_id=ps.id AND r.line_account_id=ps.line_account_id)
       OR EXISTS (SELECT 1 FROM photo_safety_rechecks r WHERE r.photo_id=ps.id AND r.line_account_id=ps.line_account_id AND r.status='approved' AND r.lock_token IS NULL AND r.original_etag=e.original_etag AND r.review_etag=e.review_etag AND r.public_etag=e.public_etag))
   ORDER BY e.created_at DESC,e.id DESC LIMIT 1`).bind(photoId,accountId).first<{r2_key:string;review_r2_key:string;public_r2_key:string;original_etag:string;review_etag:string;public_etag:string}>();
  if (!evidence) return null;
  const [original,review,published] = await Promise.all([bucket.head(evidence.r2_key),bucket.head(evidence.review_r2_key),bucket.head(evidence.public_r2_key)]);
  if (!original || !review || !published || original.etag!==evidence.original_etag || review.etag!==evidence.review_etag || published.etag!==evidence.public_etag) return null;
  return { originalKey: evidence.r2_key, reviewKey: evidence.review_r2_key, publicKey: evidence.public_r2_key, originalEtag: evidence.original_etag, reviewEtag: evidence.review_etag, publicEtag: evidence.public_etag };
 } catch { return null; }
}

export async function photoSafetyAllowed(db:D1Database, photoId:string, accountId:string, bucket?:Pick<R2Bucket,'head'>):Promise<boolean> {
 return Boolean(await verifiedPhotoEvidence(db, photoId, accountId, bucket));
}

export function photoImageUrl(env: { WORKER_PUBLIC_URL?: string; WORKER_URL?: string }, key: string | undefined): string | null {
 if (!key || !/^(?:nen-photo-review|nen-photo-public)\//.test(key) || /[\\%?#\s\x00-\x1f]/.test(key) || key.includes('..')) return null;
 try { const url = new URL(env.WORKER_PUBLIC_URL || env.WORKER_URL || ''); if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null; return `${url.origin}/images/${key}`; } catch { return null; }
}

export type VerifiedPhotoKeys = { reviewKey:string; publicKey:string };
type PhotoProof = {id:string;r2_key:string;review_r2_key:string;public_r2_key:string;original_etag:string;review_etag:string;public_etag:string};
/** 一覧は証明を一括で読み、R2の確認を制限付きで行う。障害は空一覧に化けさせない。 */
export async function filterSafePhotoIds(db:D1Database, ids:string[], accountId:string, bucket:Pick<R2Bucket,'head'> | undefined, surface:'review'|'public'|'both'):Promise<Map<string,VerifiedPhotoKeys>> {
 if (!ids.length) return new Map();
 if (!bucket) throw new Error('photo_storage_unavailable');
 const rows=await db.prepare(`SELECT ps.id,ps.r2_key,ps.review_r2_key,ps.public_r2_key,e.original_etag,e.review_etag,e.public_etag
  FROM nen_photo_submissions ps JOIN photo_safety_recheck_events e ON e.photo_id=ps.id AND e.line_account_id=ps.line_account_id
  JOIN media_file_scans s ON s.id=e.scan_id AND s.subject_kind='photo' AND s.subject_id=ps.id
    AND s.line_account_id=ps.line_account_id AND s.status='clean' AND s.confirmation_revision=e.scan_revision
  WHERE ps.line_account_id=? AND ps.id IN (SELECT value FROM json_each(?)) AND ${photoSafetySql('ps')}
    AND e.action='external_clean_v1' AND e.outcome='clean' AND e.original_sha256=ps.content_hash
    AND length(e.original_etag)>0 AND length(e.review_etag)>0 AND length(e.public_etag)>0
    AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.originalKey')=ps.r2_key
    AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.reviewKey')=ps.review_r2_key
    AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.publicKey')=ps.public_r2_key
    AND (NOT EXISTS (SELECT 1 FROM photo_safety_rechecks r WHERE r.photo_id=ps.id AND r.line_account_id=ps.line_account_id)
      OR EXISTS (SELECT 1 FROM photo_safety_rechecks r WHERE r.photo_id=ps.id AND r.line_account_id=ps.line_account_id AND r.status='approved' AND r.lock_token IS NULL AND r.original_etag=e.original_etag AND r.review_etag=e.review_etag AND r.public_etag=e.public_etag))
  ORDER BY e.created_at DESC,e.id DESC`).bind(accountId,JSON.stringify(ids)).all<PhotoProof>();
 const byId=new Map<string,PhotoProof>();for (const row of rows.results) if (!byId.has(row.id)) byId.set(row.id,row);
 const proofs=[...byId.values()];const safe=new Map<string,VerifiedPhotoKeys>();const heads=new Map<string,Promise<R2Object|null>>();
 const head=(key:string)=>{let p=heads.get(key);if (!p) {p=bucket.head(key);heads.set(key,p);}return p;};
 let cursor=0;
 await Promise.all(Array.from({length:Math.min(6,proofs.length)},async()=>{
  while (cursor<proofs.length) {
   const row=proofs[cursor++];
   const original=await head(row.r2_key);
   const review=surface==='public' ? null : await head(row.review_r2_key);
   const published=surface==='review' ? null : await head(row.public_r2_key);
   if (original?.etag===row.original_etag && (surface==='public' || review?.etag===row.review_etag) && (surface==='review' || published?.etag===row.public_etag)) safe.set(row.id,{reviewKey:row.review_r2_key,publicKey:row.public_r2_key});
  }
 }));
 return safe;
}
