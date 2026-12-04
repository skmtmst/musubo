import type Database from 'better-sqlite3';
/** 実SQLテスト用: 指定写真の現在の版に外部検査成功を付ける。 */
export function insertPhotoExternalEvidence(raw: Database.Database, photoId: string, accountId: string, scanId: string): void {
  const row = raw.prepare('SELECT r2_key,review_r2_key,public_r2_key,content_hash FROM nen_photo_submissions WHERE id=? AND line_account_id=?').get(photoId,accountId) as {r2_key:string;review_r2_key:string|null;public_r2_key:string|null;content_hash:string|null};
  if (!row.review_r2_key || !row.public_r2_key) throw new Error('fixture needs valid photo image URLs');
  const hash = row.content_hash ?? `fixture-${photoId}`;
  raw.prepare('UPDATE nen_photo_submissions SET content_hash=? WHERE id=? AND line_account_id=?').run(hash,photoId,accountId);
  raw.prepare(`INSERT INTO photo_safety_recheck_events(id,photo_id,line_account_id,actor_id,action,outcome,reason,revision,scan_id,scan_revision,original_etag,original_sha256,review_etag,public_etag,created_at)
    VALUES (?,?,?,'fixture','external_clean_v1','clean',?,0,?,1,'original-etag',?,'review-etag',?,'2026')`)
    .run(`evidence-${photoId}`,photoId,accountId,JSON.stringify({originalKey:row.r2_key,reviewKey:row.review_r2_key,publicKey:row.public_r2_key}),scanId,hash,row.public_r2_key === row.review_r2_key ? 'review-etag' : 'public-etag');
}
/** テスト用の画像置き場。証明に記録した版を返す。 */
export function photoEvidenceBucket(raw: Database.Database): Pick<R2Bucket,'head'> {
 return {head: async (key: string) => {
  const row=raw.prepare(`SELECT ps.r2_key,ps.review_r2_key,ps.public_r2_key,e.original_etag,e.review_etag,e.public_etag
    FROM nen_photo_submissions ps JOIN photo_safety_recheck_events e ON e.photo_id=ps.id AND e.line_account_id=ps.line_account_id AND e.action='external_clean_v1'
    WHERE ps.r2_key=? OR ps.review_r2_key=? OR ps.public_r2_key=? LIMIT 1`).get(key,key,key) as {r2_key:string;review_r2_key:string;public_r2_key:string;original_etag:string;review_etag:string;public_etag:string}|undefined;
  if (!row) return null;
  const etag=key===row.r2_key ? row.original_etag : key===row.review_r2_key ? row.review_etag : row.public_etag;
  return {etag} as R2Object;
 }};
}
