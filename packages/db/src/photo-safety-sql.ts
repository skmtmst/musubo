/** 証明は外部検査が実行された特定の写真と検査行の版だけに有効。 */
export function photoExternalEvidenceSql(alias: string): string {
  if (alias !== 'ps') throw new Error('invalid photo alias');
  return `EXISTS (SELECT 1 FROM photo_safety_recheck_events e
    JOIN media_file_scans s ON s.id=e.scan_id AND s.subject_kind='photo'
      AND s.subject_id=ps.id AND s.line_account_id=ps.line_account_id
      AND s.status='clean' AND s.confirmation_revision=e.scan_revision
    WHERE e.photo_id=ps.id AND e.line_account_id=ps.line_account_id
      AND e.action='external_clean_v1' AND e.outcome='clean'
      AND e.original_sha256=ps.content_hash AND e.original_sha256 IS NOT NULL
      AND length(e.original_etag)>0 AND length(e.review_etag)>0 AND length(e.public_etag)>0
      AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.originalKey')=ps.r2_key
      AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.reviewKey')=ps.review_r2_key
      AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.publicKey')=ps.public_r2_key)`;
}

/** 隔離を最優先し、復旧対象は人が承認するまで通さない。 */
export function photoSafetySql(alias: string): string {
 if (alias !== 'ps') throw new Error('invalid photo alias');
 return `${photoExternalEvidenceSql(alias)} AND NOT EXISTS (SELECT 1 FROM media_file_scans blocked WHERE blocked.subject_kind='photo' AND blocked.subject_id=ps.id AND blocked.line_account_id=ps.line_account_id AND blocked.status IN ('pending','rejected','quarantined'))
 AND (EXISTS (SELECT 1 FROM photo_safety_rechecks r WHERE r.photo_id=ps.id AND r.line_account_id=ps.line_account_id AND r.status='approved' AND r.lock_token IS NULL AND r.original_key=ps.r2_key AND r.review_key IS NOT NULL AND r.public_key IS NOT NULL AND r.review_key=ps.review_r2_key AND r.public_key=ps.public_r2_key AND r.original_sha256=ps.content_hash AND r.original_sha256 IS NOT NULL
 AND EXISTS (SELECT 1 FROM photo_safety_recheck_events e JOIN media_file_scans s ON s.id=e.scan_id AND s.subject_kind='photo' AND s.subject_id=ps.id AND s.line_account_id=ps.line_account_id AND s.status='clean' AND s.confirmation_revision=e.scan_revision
   WHERE e.photo_id=ps.id AND e.line_account_id=ps.line_account_id AND e.action='external_clean_v1' AND e.outcome='clean'
     AND e.original_sha256=r.original_sha256 AND e.original_etag=r.original_etag AND e.review_etag=r.review_etag AND e.public_etag=r.public_etag
     AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.originalKey')=r.original_key
     AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.reviewKey')=r.review_key
     AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.publicKey')=r.public_key))
 OR (NOT EXISTS (SELECT 1 FROM photo_safety_rechecks r WHERE r.photo_id=ps.id AND r.line_account_id=ps.line_account_id)
 AND (SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=ps.id AND s.line_account_id=ps.line_account_id)=1
 AND EXISTS (SELECT 1 FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=ps.id AND s.line_account_id=ps.line_account_id AND s.status='clean')))`;
}
