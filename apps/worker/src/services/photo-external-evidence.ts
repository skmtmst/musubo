/** 写真の安全な版と外部検査結果を、既存の検査イベントに記録する。 */
export type PhotoExternalEvidence = {
  photoId: string; accountId: string; scanId: string; scanRevision: number;
  originalKey: string; reviewKey: string; publicKey: string;
  originalEtag: string; reviewEtag: string; publicEtag: string; originalHash: string;
  actorId: string;
};

/** 呼び出し前に検査したものから写真・検査行が変わった場合は記録しない。 */
export function photoExternalEvidenceStatement(db: D1Database, e: PhotoExternalEvidence): D1PreparedStatement {
  if (!Number.isSafeInteger(e.scanRevision) || e.scanRevision < 1 || !e.photoId || !e.accountId || !e.scanId || !e.originalKey || !e.reviewKey || !e.publicKey || !e.originalEtag || !e.reviewEtag || !e.publicEtag || !e.originalHash || !e.actorId) throw new Error('invalid_photo_evidence');
  const keys = JSON.stringify({ originalKey: e.originalKey, reviewKey: e.reviewKey, publicKey: e.publicKey });
  return db.prepare(`INSERT INTO photo_safety_recheck_events
    (id,photo_id,line_account_id,actor_id,action,outcome,reason,revision,scan_id,scan_revision,original_etag,original_sha256,review_etag,public_etag,created_at)
    SELECT ?,p.id,p.line_account_id,?,'external_clean_v1','clean',?,0,s.id,s.confirmation_revision,?,?,?,?,?
    FROM nen_photo_submissions p JOIN media_file_scans s ON s.subject_kind='photo' AND s.subject_id=p.id
      AND s.line_account_id=p.line_account_id AND s.id=? AND s.status='clean' AND s.confirmation_revision=?
    WHERE p.id=? AND p.line_account_id=? AND p.r2_key=? AND p.review_r2_key=? AND p.public_r2_key=? AND p.content_hash=?
      AND NOT EXISTS (SELECT 1 FROM media_file_scans x WHERE x.subject_kind='photo' AND x.subject_id=p.id AND x.line_account_id=p.line_account_id AND x.status IN ('pending','rejected','quarantined'))`)
    .bind(crypto.randomUUID(),e.actorId,keys,e.originalEtag,e.originalHash,e.reviewEtag,e.publicEtag,new Date().toISOString(),
      e.scanId,e.scanRevision,e.photoId,e.accountId,e.originalKey,e.reviewKey,e.publicKey,e.originalHash);
}

export async function recordPhotoExternalEvidence(db: D1Database, e: PhotoExternalEvidence): Promise<boolean> {
  return (await photoExternalEvidenceStatement(db,e).run()).meta.changes === 1;
}
