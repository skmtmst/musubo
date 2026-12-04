import { photoSafetySql } from './photo-safety-state.js';

export type PhotoImageEvidence =
  | { kind: 'unreferenced' | 'blocked' }
  | { kind: 'allowed'; originalKey: string; originalEtag: string; reviewKey: string; reviewEtag: string; publicKey: string; publicEtag: string; imageEtag: string };

/** 旧URLを含む写真の参照を解決し、外部検査済みの正確なオブジェクト版を返す。 */
export async function photoImageEvidence(db: D1Database, key: string): Promise<PhotoImageEvidence> {
  const suffix = `/images/${key}`;
  const queryPrefix = `${suffix}?`;
  const matches = await db.prepare(`SELECT ps.id, ps.line_account_id,
    CASE WHEN ${photoSafetySql('ps')} THEN 1 ELSE 0 END AS allowed
    FROM nen_photo_submissions ps WHERE ps.r2_key=? OR ps.review_r2_key=? OR ps.public_r2_key=?
      OR substr(ps.image_url,-length(?))=? OR substr(ps.review_image_url,-length(?))=?
      OR substr(ps.public_image_url,-length(?))=?
      OR instr(ps.image_url,?)>0 OR instr(ps.review_image_url,?)>0 OR instr(ps.public_image_url,?)>0
      OR EXISTS (SELECT 1 FROM nen_photo_derivatives d WHERE d.photo_id=ps.id AND d.r2_key=?) LIMIT 2`)
    .bind(key,key,key,suffix,suffix,suffix,suffix,suffix,suffix,queryPrefix,queryPrefix,queryPrefix,key)
    .all<{id:string;line_account_id:string;allowed:number}>();
  if (!matches.results.length) return {kind:'unreferenced'};
  if (matches.results.length !== 1 || matches.results[0]?.allowed !== 1) return {kind:'blocked'};
  const p = matches.results[0];
  const evidence = await db.prepare(`SELECT e.original_etag, e.review_etag, e.public_etag,
    ps.r2_key, ps.review_r2_key, ps.public_r2_key
    FROM nen_photo_submissions ps JOIN photo_safety_recheck_events e ON e.photo_id=ps.id AND e.line_account_id=ps.line_account_id
    JOIN media_file_scans s ON s.id=e.scan_id AND s.subject_kind='photo' AND s.subject_id=ps.id
      AND s.line_account_id=ps.line_account_id AND s.status='clean' AND s.confirmation_revision=e.scan_revision
    WHERE ps.id=? AND ps.line_account_id=? AND ${photoSafetySql('ps')}
      AND e.action='external_clean_v1' AND e.outcome='clean' AND e.original_sha256=ps.content_hash
      AND e.original_etag IS NOT NULL AND e.review_etag IS NOT NULL AND e.public_etag IS NOT NULL
      AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.originalKey')=ps.r2_key
      AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.reviewKey')=ps.review_r2_key
      AND json_extract(CASE WHEN json_valid(e.reason) THEN e.reason ELSE '{}' END,'$.publicKey')=ps.public_r2_key
     AND (NOT EXISTS (SELECT 1 FROM photo_safety_rechecks r WHERE r.photo_id=ps.id AND r.line_account_id=ps.line_account_id)
       OR EXISTS (SELECT 1 FROM photo_safety_rechecks r WHERE r.photo_id=ps.id AND r.line_account_id=ps.line_account_id AND r.status='approved' AND r.lock_token IS NULL AND r.original_etag=e.original_etag AND r.review_etag=e.review_etag AND r.public_etag=e.public_etag))
    ORDER BY e.created_at DESC,e.id DESC LIMIT 1`).bind(p.id,p.line_account_id)
    .first<{original_etag:string;review_etag:string;public_etag:string;r2_key:string;review_r2_key:string;public_r2_key:string}>();
  if (!evidence) return {kind:'blocked'};
  const imageEtag = key === evidence.review_r2_key ? evidence.review_etag : key === evidence.public_r2_key ? evidence.public_etag : null;
  if (!imageEtag || !evidence.original_etag) return {kind:'blocked'};
  return {kind:'allowed',originalKey:evidence.r2_key,originalEtag:evidence.original_etag,reviewKey:evidence.review_r2_key,reviewEtag:evidence.review_etag,publicKey:evidence.public_r2_key,publicEtag:evidence.public_etag,imageEtag};
}
