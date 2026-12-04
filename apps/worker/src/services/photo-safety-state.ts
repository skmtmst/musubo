/** 隔離を最優先し、復旧対象は人が承認するまで通さない。 */
export function photoSafetySql(alias: string): string {
 if (alias !== 'ps') throw new Error('invalid photo alias');
 return `NOT EXISTS (SELECT 1 FROM media_file_scans blocked WHERE blocked.subject_kind='photo' AND blocked.subject_id=ps.id AND blocked.line_account_id=ps.line_account_id AND blocked.status IN ('pending','rejected','quarantined'))
 AND (EXISTS (SELECT 1 FROM photo_safety_rechecks r WHERE r.photo_id=ps.id AND r.line_account_id=ps.line_account_id AND r.status='approved' AND r.lock_token IS NULL AND r.original_key=ps.r2_key AND r.review_key IS NOT NULL AND r.public_key IS NOT NULL AND r.review_key=ps.review_r2_key AND r.public_key=ps.public_r2_key AND r.original_sha256=ps.content_hash AND r.original_sha256 IS NOT NULL)
 OR (NOT EXISTS (SELECT 1 FROM photo_safety_rechecks r WHERE r.photo_id=ps.id AND r.line_account_id=ps.line_account_id)
 AND (SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=ps.id AND s.line_account_id=ps.line_account_id)=1
 AND EXISTS (SELECT 1 FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=ps.id AND s.line_account_id=ps.line_account_id AND s.status='clean')))`;
}
export async function photoSafetyAllowed(db:D1Database, photoId:string, accountId:string):Promise<boolean> {
 return !!await db.prepare(`SELECT ps.id FROM nen_photo_submissions ps WHERE ps.id=? AND ps.line_account_id=? AND ${photoSafetySql('ps')}`).bind(photoId,accountId).first();
}
