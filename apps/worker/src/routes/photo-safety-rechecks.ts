import { photoSafetySql } from '../services/photo-safety-state.js';
import { photoExternalEvidenceStatement } from '../services/photo-external-evidence.js';
import { Hono, type Context } from 'hono';
import { logger } from '@line-crm/shared/server';
import type { Env } from '../worker-env.js';
import { canAccessAllLineAccounts } from '../services/account-access.js';
import { hasStaffPermission } from '../middleware/role-guard.js';
import { UNLOCKED_SCAN_SQL } from '../services/file-deletion-lock.js';
import { builtinFileScan, getFileScanConfig, resolveExternalScanner } from '../services/file-scan.js';
import { stripImageMetadata, imageDimensions } from '../features/media/media-metadata/index.js';
import { getPinnedMediaObject } from '../services/media-upload-storage.js';
import { publicDeliveryContentType } from '../services/image-access.js';

export const photoSafetyRechecks = new Hono<Env>();
const blocked = { success: false, code: 'PHOTO_SAFETY_PENDING', error: '写真の安全性を確認中です' };
const RECHECK_PROOF_SQL = `EXISTS (SELECT 1 FROM photo_safety_recheck_events proof
 WHERE proof.photo_id=r.photo_id AND proof.line_account_id=r.line_account_id AND proof.action='external_ready_v1' AND proof.outcome='clean'
 AND proof.revision=r.revision AND proof.original_etag=r.original_etag AND proof.original_sha256=r.original_sha256
 AND proof.review_etag=r.review_etag AND proof.public_etag=r.public_etag)`;
const hex = (data: ArrayBuffer) => Array.from(new Uint8Array(data), b => b.toString(16).padStart(2, '0')).join('');
async function digest(bytes: Uint8Array) { return hex(await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource)); }

async function access(c: Context<Env>, account: string) {
 const staff = c.get('staff');
 return !!staff && !staff.readOnly && (staff.role === 'owner' || staff.role === 'admin') && hasStaffPermission(c, 'photo.publication.manage') && await canAccessAllLineAccounts(c.env.DB, staff, [account]);
}

type Photo = { id:string; line_account_id:string; r2_key:string; content_type:string; content_hash:string|null; review_r2_key:string|null; public_r2_key:string|null; status:string; revision:number; review_version:number; image_byte_size:number|null; scan_id:string|null; review_etag:string|null; original_etag:string|null; checked_review_key:string|null; checked_public_key:string|null; checked_original_key:string|null; checked_hash:string|null; lock_token:string|null; lock_acquired_at:string|null; lock_actor_id:string|null };
async function load(db:D1Database,id:string,account:string) {
 return db.prepare(`SELECT p.id,p.line_account_id,p.r2_key,p.content_type,p.content_hash,p.review_r2_key,p.public_r2_key,p.review_version,p.image_byte_size,r.status,r.revision,r.scan_id,r.review_etag,r.original_etag,r.review_key AS checked_review_key,r.public_key AS checked_public_key,r.original_key AS checked_original_key,r.original_sha256 AS checked_hash,r.lock_token,r.lock_acquired_at,r.lock_actor_id FROM nen_photo_submissions p JOIN photo_safety_rechecks r ON r.photo_id=p.id AND r.line_account_id=p.line_account_id WHERE p.id=? AND p.line_account_id=?`).bind(id,account).first<Photo>();
}
async function blockedScan(db:D1Database,photo:Photo, includePending = false) {
 return !!await db.prepare("SELECT 1 FROM media_file_scans WHERE subject_kind='photo' AND subject_id=? AND line_account_id=? AND (status IN ('rejected','quarantined') OR (?=1 AND status='pending')) LIMIT 1").bind(photo.id,photo.line_account_id,includePending ? 1 : 0).first();
}
class ExternalFlagged extends Error { constructor(readonly size:number) { super('external_flagged'); } }
async function snapshot(env:Env['Bindings'], photo:Photo, deadline:number) {
 const bucket = env.IMAGES;
 const checkDeadline = () => { if (Date.now() >= deadline) throw new Error('check timed out'); };
 checkDeadline();
 if (!photo.content_hash || !photo.review_r2_key || !photo.public_r2_key) return null;
 const original = await bucket.get(photo.r2_key);
 if (!original || original.size > 8 * 1024 * 1024) return null;
 const bytes = new Uint8Array(await original.arrayBuffer());
 checkDeadline();
 const hash = await digest(bytes);
 if (hash !== photo.content_hash) return null;
 const expected = await digest(stripImageMetadata(bytes,photo.content_type));
 const checked = [];
 let reviewBytes:Uint8Array|null = null;
 for (const key of [photo.review_r2_key,photo.public_r2_key]) {
  const object = await bucket.get(key);
  if (!object || object.size > 8 * 1024 * 1024) return null;
  const derivative = new Uint8Array(await object.arrayBuffer());
  checkDeadline();
  if (await digest(derivative) !== expected) return null;
  if (!reviewBytes) reviewBytes=derivative;
  checked.push(object.etag);
 }
 const dimensions = imageDimensions(bytes,photo.content_type);
 const extension = photo.content_type === 'image/jpeg' ? 'jpg' : photo.content_type.split('/')[1];
 const verdict = builtinFileScan(bytes,{filename:`photo.${extension}`,mimeType:photo.content_type,sizeBytes:bytes.length,width:dimensions?.width,height:dimensions?.height});
 if (verdict.verdict !== 'clean') return null;
 const config = await getFileScanConfig(env.DB, photo.line_account_id);
 checkDeadline();
 const remaining = deadline - Date.now();
 if (remaining < 1000) throw new Error('check timed out');
 const external = resolveExternalScanner(env as unknown as Record<string, string | undefined>, config ? { ...config, external_timeout_ms: Math.min(config.external_timeout_ms, 30_000, remaining) } : null);
 if (!external) throw new Error('scanner unavailable');
 if (!reviewBytes) throw new Error('review image unavailable');
 if (await external.scan(reviewBytes, { filename:`photo.${extension}`, mimeType:photo.content_type, sizeBytes:reviewBytes.length }) !== 'clean') throw new ExternalFlagged(bytes.length);
 checkDeadline();
 return { hash, size:bytes.length, originalEtag:original.etag, reviewEtag:checked[0], publicEtag:checked[1] };
}

async function boundedSnapshot(env:Env['Bindings'], photo:Photo) {
 let timer: ReturnType<typeof setTimeout> | undefined;
 try {
  return await Promise.race([snapshot(env,photo,Date.now()+40_000),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('check timed out')),40_000);})]);
 } finally { if (timer) clearTimeout(timer); }
}

async function recordExternalFlag(c:Context<Env>, photo:Photo, size:number, lockToken:string) {
 const now = new Date().toISOString(), scanId = crypto.randomUUID();
 const extension = photo.content_type === 'image/jpeg' ? 'jpg' : photo.content_type.split('/')[1];
 try {
  await c.env.DB.batch([
   c.env.DB.prepare(`INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status,reason_code,scanned_at,quarantined_at,created_at,updated_at)
     SELECT ?,?,'photo',?,?,?,?,'quarantined','external_flagged',?,?,?,? FROM nen_photo_submissions p WHERE p.id=? AND p.line_account_id=?`).bind(scanId,photo.line_account_id,photo.id,`photo.${extension}`,photo.content_type,size,now,now,now,now,photo.id,photo.line_account_id),
   c.env.DB.prepare("SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'PHOTO_SCAN_CONFLICT' END)"),
   c.env.DB.prepare(`UPDATE photo_safety_rechecks SET status='rejected',revision=revision+1,scan_id=?,scan_revision=1,lock_token=NULL,lock_acquired_at=NULL,lock_actor_id=NULL,updated_at=? WHERE photo_id=? AND line_account_id=? AND revision=? AND lock_token=? AND status IN ('pending','ready','reupload','approved','rejected')`).bind(scanId,now,photo.id,photo.line_account_id,photo.revision,lockToken),
   c.env.DB.prepare("SELECT json(CASE WHEN changes()=1 OR NOT EXISTS (SELECT 1 FROM photo_safety_rechecks WHERE photo_id=? AND line_account_id=? AND revision=? AND lock_token=?) THEN '{}' ELSE 'PHOTO_LOCK_CONFLICT' END)").bind(photo.id,photo.line_account_id,photo.revision,lockToken),
   c.env.DB.prepare(`INSERT INTO photo_safety_recheck_events(id,photo_id,line_account_id,actor_id,action,outcome,revision,scan_id,scan_revision,created_at)
     SELECT ?,?,?,?,'recheck','external_flagged',revision,?,1,? FROM photo_safety_rechecks WHERE photo_id=? AND line_account_id=?`).bind(crypto.randomUUID(),photo.id,photo.line_account_id,c.get('staff').id,scanId,now,photo.id,photo.line_account_id),
   c.env.DB.prepare("SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'PHOTO_AUDIT_CONFLICT' END)"),
  ]);
 } catch { logger.error('photo_safety.external_flag_record_failed'); }
}

async function claimCheck(db:D1Database,photo:Photo,actorId:string):Promise<string|null> {
 const token=crypto.randomUUID();
 const result=await db.prepare("UPDATE photo_safety_rechecks SET lock_token=?,lock_acquired_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),lock_actor_id=? WHERE photo_id=? AND line_account_id=? AND revision=? AND lock_token IS NULL").bind(token,actorId,photo.id,photo.line_account_id,photo.revision).run();
 return result.meta.changes === 1 ? token : null;
}
async function releaseCheck(db:D1Database,photo:Photo,token:string):Promise<void> {
 await db.prepare("UPDATE photo_safety_rechecks SET lock_token=NULL,lock_acquired_at=NULL,lock_actor_id=NULL WHERE photo_id=? AND line_account_id=? AND lock_token=? AND julianday('now') < julianday(lock_acquired_at) + (60.0/86400.0)").bind(photo.id,photo.line_account_id,token).run();
}

photoSafetyRechecks.post('/api/nen-members/photos/:id/safety/recheck', async c => {
 const body = await c.req.json<{ accountId?:string; revision?:number; reopen?:boolean; reason?:string }>().catch(() => null);
 const account = body?.accountId?.trim() ?? '';
 if (!account || !await access(c,account)) return c.json({success:false},403);
 if (body?.revision === 0) {
  const id = c.req.param('id'), now = new Date().toISOString();
  const started = await c.env.DB.batch([
   c.env.DB.prepare(`INSERT INTO photo_safety_rechecks(photo_id,line_account_id,status,updated_at)
     SELECT p.id,p.line_account_id,'pending',? FROM nen_photo_submissions p WHERE p.id=? AND p.line_account_id=?
       AND NOT EXISTS(SELECT 1 FROM photo_safety_rechecks r WHERE r.photo_id=p.id)`).bind(now,id,account),
   c.env.DB.prepare(`INSERT INTO photo_safety_recheck_events(id,photo_id,line_account_id,actor_id,action,outcome,revision,created_at)
     SELECT ?,?,?,?,'start','pending',revision,? FROM photo_safety_rechecks WHERE photo_id=? AND line_account_id=? AND revision=1 AND changes()=1`).bind(crypto.randomUUID(),id,account,c.get('staff').id,now,id,account),
  ]);
  if (started[0]?.meta.changes !== 1) return c.json(blocked,409);
 }
 const photo = await load(c.env.DB,c.req.param('id'),account);
 const explicitReopen = body?.reopen === true && typeof body.reason === 'string' && body.reason.trim().length > 0;
 const releasedFlag = photo?.status === 'rejected' && photo.scan_id ? await c.env.DB.prepare("SELECT 1 FROM media_file_scans WHERE id=? AND subject_kind='photo' AND subject_id=? AND line_account_id=? AND status='clean' AND reason_code IN ('external_flagged','check_interrupted') AND released_at IS NOT NULL").bind(photo.scan_id,photo.id,account).first() : null;
 const reopen = !!explicitReopen && (photo?.status === 'approved' || !!releasedFlag);
 if (!photo || photo.revision !== (body?.revision === 0 ? 1 : body?.revision) || (!['pending','ready','reupload'].includes(photo.status) && !reopen)) return c.json(blocked,409);
 if (await blockedScan(c.env.DB,photo)) return c.json(blocked,409);
 const pending = await c.env.DB.prepare("SELECT id,confirmation_revision FROM media_file_scans WHERE subject_kind='photo' AND subject_id=? AND line_account_id=? AND status='pending' ORDER BY id LIMIT 2").bind(photo.id,account).all<{id:string;confirmation_revision:number}>();
 if (pending.results.length > 1) return c.json(blocked,409);
 const oldScan = pending.results[0] ?? null;
 const lockToken = await claimCheck(c.env.DB,photo,c.get('staff').id);
 if (!lockToken) return c.json(blocked,409);
 let failed = false;
 let flagged: ExternalFlagged | null = null;
 const checked = await boundedSnapshot(c.env,photo).catch((error:unknown) => { if (error instanceof ExternalFlagged) flagged = error; else failed = true; return null; });
 if (flagged) { await recordExternalFlag(c,photo,(flagged as ExternalFlagged).size,lockToken); return c.json(blocked,409); }
 const now = new Date().toISOString();
 const next = checked ? 'ready' : failed ? 'pending' : 'reupload';
 const result = await c.env.DB.batch([
  c.env.DB.prepare(`UPDATE photo_safety_rechecks SET status=?,revision=revision+1,lock_token=NULL,lock_acquired_at=NULL,lock_actor_id=NULL,scan_id=?,scan_revision=?,original_key=?,original_etag=?,original_sha256=?,review_key=?,review_etag=?,public_key=?,public_etag=?,updated_at=? WHERE photo_id=? AND line_account_id=? AND revision=? AND lock_token=? AND julianday('now') < julianday(lock_acquired_at) + (60.0/86400.0) AND (status IN ('pending','ready','reupload') OR (status IN ('approved','rejected') AND ?=1)) AND (SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=photo_safety_rechecks.photo_id AND s.line_account_id=photo_safety_rechecks.line_account_id AND s.status='pending')=? AND (? IS NULL OR EXISTS (SELECT 1 FROM media_file_scans s WHERE s.id=? AND s.subject_kind='photo' AND s.subject_id=photo_safety_rechecks.photo_id AND s.line_account_id=photo_safety_rechecks.line_account_id AND s.status='pending' AND s.confirmation_revision=?)) AND NOT EXISTS (SELECT 1 FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=photo_safety_rechecks.photo_id AND s.line_account_id=photo_safety_rechecks.line_account_id AND s.status IN ('rejected','quarantined'))`).bind(next,oldScan?.id ?? null,oldScan?.confirmation_revision ?? null,photo.r2_key,checked?.originalEtag ?? null,checked?.hash ?? null,photo.review_r2_key,checked?.reviewEtag ?? null,photo.public_r2_key,checked?.publicEtag ?? null,now,photo.id,account,photo.revision,lockToken,reopen ? 1 : 0,oldScan ? 1 : 0,oldScan?.id ?? null,oldScan?.id ?? null,oldScan?.confirmation_revision ?? null),
  c.env.DB.prepare(`INSERT INTO photo_safety_recheck_events(id,photo_id,line_account_id,actor_id,action,outcome,reason,revision,scan_id,scan_revision,original_etag,original_sha256,review_etag,public_etag,created_at) SELECT ?,?,?,?,'recheck',?,?,revision,scan_id,scan_revision,?,?,?,?,? FROM photo_safety_rechecks WHERE photo_id=? AND line_account_id=? AND revision=? AND changes()=1`).bind(crypto.randomUUID(),photo.id,account,c.get('staff').id,next,reopen ? body!.reason!.trim().slice(0,500) : null,checked?.originalEtag ?? null,checked?.hash ?? null,checked?.reviewEtag ?? null,checked?.publicEtag ?? null,now,photo.id,account,photo.revision+1),
  ...(checked ? [
   c.env.DB.prepare(`INSERT INTO photo_safety_recheck_events(id,photo_id,line_account_id,actor_id,action,outcome,revision,original_etag,original_sha256,review_etag,public_etag,created_at)
     SELECT ?,photo_id,line_account_id,?,'external_ready_v1','clean',revision,original_etag,original_sha256,review_etag,public_etag,? FROM photo_safety_rechecks
     WHERE photo_id=? AND line_account_id=? AND revision=? AND status='ready' AND changes()=1`).bind(crypto.randomUUID(),c.get('staff').id,now,photo.id,account,photo.revision+1),
   c.env.DB.prepare("SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'PHOTO_EVIDENCE_CONFLICT' END)"),
  ] : []),
 ]).catch(() => null);
 if (!result || result[0]?.meta.changes !== 1) {
  if (photo.status !== 'approved') await releaseCheck(c.env.DB,photo,lockToken).catch(() => {});
  return c.json(blocked,409);
 }
 return checked ? c.json({success:true,data:{status:next,revision:photo.revision+1}}) : c.json({...blocked,code:failed ? 'PHOTO_RECHECK_FAILED' : 'PHOTO_REUPLOAD_REQUIRED'},409);
});

photoSafetyRechecks.post('/api/nen-members/photos/:id/safety/decision', async c => {
 const body = await c.req.json<{accountId?:string;revision?:number;decision?:string}>().catch(() => null);
 const account = body?.accountId?.trim() ?? '';
 if (!account || !await access(c,account)) return c.json({success:false},403);
 const photo = await load(c.env.DB,c.req.param('id'),account);
 if (!photo || photo.status !== 'ready' || photo.revision !== body?.revision || !['approved','rejected'].includes(body?.decision ?? '')) return c.json(blocked,409);
 if (body?.decision === 'rejected') {
  const token = await claimCheck(c.env.DB,photo,c.get('staff').id);
  if (!token) return c.json(blocked,409);
  const now = new Date().toISOString();
  const result = await c.env.DB.batch([
   c.env.DB.prepare(`UPDATE photo_safety_rechecks SET status='rejected',revision=revision+1,updated_at=? WHERE photo_id=? AND line_account_id=? AND revision=? AND lock_token=? AND status='ready' AND NOT EXISTS (SELECT 1 FROM media_file_scans WHERE subject_kind='photo' AND subject_id=? AND line_account_id=? AND status='pending' AND NOT ${UNLOCKED_SCAN_SQL})`).bind(now,photo.id,account,photo.revision,token,photo.id,account),
   c.env.DB.prepare("SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'PHOTO_DECISION_CONFLICT' END)"),
   c.env.DB.prepare("UPDATE media_file_scans SET status='rejected',reason_code='photo_safety_rejected',scanned_at=?,confirmation_revision=confirmation_revision+1,next_retry_at=NULL,updated_at=? WHERE subject_kind='photo' AND subject_id=? AND line_account_id=? AND status='pending' AND EXISTS (SELECT 1 FROM photo_safety_rechecks WHERE photo_id=? AND line_account_id=? AND lock_token=?)").bind(now,now,photo.id,account,photo.id,account,token),
   c.env.DB.prepare("INSERT INTO photo_safety_recheck_events(id,photo_id,line_account_id,actor_id,action,outcome,revision,scan_id,scan_revision,original_etag,original_sha256,review_etag,public_etag,created_at) SELECT ?,photo_id,line_account_id,?,'decision','rejected',revision,scan_id,scan_revision,original_etag,original_sha256,review_etag,public_etag,? FROM photo_safety_rechecks WHERE photo_id=? AND line_account_id=? AND lock_token=?").bind(crypto.randomUUID(),c.get('staff').id,now,photo.id,account,token),
   c.env.DB.prepare("SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'PHOTO_AUDIT_CONFLICT' END)"),
   c.env.DB.prepare("UPDATE photo_safety_rechecks SET lock_token=NULL,lock_acquired_at=NULL,lock_actor_id=NULL WHERE photo_id=? AND line_account_id=? AND lock_token=?").bind(photo.id,account,token),
  ]).catch(() => null);
  if (!result || result[0]?.meta.changes !== 1) { await releaseCheck(c.env.DB,photo,token).catch(() => {}); return c.json(blocked,409); }
  return c.json({success:true,data:{status:'rejected',revision:photo.revision+1}});
 }
 if (await blockedScan(c.env.DB,photo)) return c.json(blocked,409);
 const previewed = await c.env.DB.prepare(`SELECT 1 FROM photo_safety_rechecks r JOIN photo_safety_recheck_events e
   ON e.photo_id=r.photo_id AND e.line_account_id=r.line_account_id AND e.revision=r.revision AND e.review_etag=r.review_etag
   WHERE r.photo_id=? AND r.line_account_id=? AND r.status='ready' AND r.revision=?
     AND e.action='preview' AND e.outcome='loaded' AND e.actor_id=? AND e.review_etag IS NOT NULL AND ${RECHECK_PROOF_SQL} LIMIT 1`)
   .bind(photo.id,account,photo.revision,c.get('staff').id).first().catch(()=>null);
 if (!previewed) return c.json(blocked,409);
 const lockToken = await claimCheck(c.env.DB,photo,c.get('staff').id);
 if (!lockToken) return c.json(blocked,409);
 const saved = await c.env.DB.prepare(`SELECT original_etag,original_sha256,review_etag,public_etag,scan_id,scan_revision FROM photo_safety_rechecks WHERE photo_id=? AND line_account_id=?`).bind(photo.id,account).first<{original_etag:string;original_sha256:string;review_etag:string;public_etag:string;scan_id:string|null;scan_revision:number|null}>();
 const scanBefore = await c.env.DB.prepare("SELECT id,status,confirmation_revision FROM media_file_scans WHERE subject_kind='photo' AND subject_id=? AND line_account_id=? ORDER BY CASE WHEN id=? THEN 0 ELSE 1 END,id LIMIT 1").bind(photo.id,account,saved?.scan_id ?? null).first<{id:string;status:string;confirmation_revision:number}>();
 let flagged: ExternalFlagged | null = null;
 const checked = await boundedSnapshot(c.env,photo).catch((error:unknown) => { if (error instanceof ExternalFlagged) flagged = error; return null; });
 if (flagged) { await recordExternalFlag(c,photo,(flagged as ExternalFlagged).size,lockToken); return c.json(blocked,409); }
 if (!saved || !checked || checked.originalEtag !== saved.original_etag || checked.hash !== saved.original_sha256 || checked.reviewEtag !== saved.review_etag || checked.publicEtag !== saved.public_etag) { await releaseCheck(c.env.DB,photo,lockToken).catch(() => {}); return c.json(blocked,409); }
 const countRow = await c.env.DB.prepare("SELECT COUNT(*) AS count FROM media_file_scans WHERE subject_kind='photo' AND subject_id=? AND line_account_id=?").bind(photo.id,account).first<{count:number}>();
 if (!countRow) { await releaseCheck(c.env.DB,photo,lockToken).catch(() => {}); return c.json(blocked,409); }
 const newScanId = body!.decision === 'approved' && !saved.scan_id && countRow.count === 0 ? crypto.randomUUID() : null;
 const scanId = newScanId ?? scanBefore?.id;
 const expectedRevision = newScanId ? (scanBefore ? null : 1)
  : saved.scan_id ? (scanBefore?.id === saved.scan_id && scanBefore.status === 'pending' && scanBefore.confirmation_revision === saved.scan_revision ? scanBefore.confirmation_revision + 1 : null)
  : (scanBefore?.status === 'clean' ? scanBefore.confirmation_revision : null);
 if (!scanId || expectedRevision === null || expectedRevision === undefined || !photo.review_r2_key || !photo.public_r2_key || !checked.originalEtag || !checked.reviewEtag || !checked.publicEtag) {
  await releaseCheck(c.env.DB,photo,lockToken).catch(() => {});return c.json({...blocked,code:'PHOTO_EVIDENCE_RECORD_FAILED'},409);
 }
 const evidenceStatement=photoExternalEvidenceStatement(c.env.DB,{photoId:photo.id,accountId:account,scanId,scanRevision:expectedRevision,
  originalKey:photo.r2_key,reviewKey:photo.review_r2_key,publicKey:photo.public_r2_key,originalEtag:checked.originalEtag,
  reviewEtag:checked.reviewEtag,publicEtag:checked.publicEtag,originalHash:checked.hash,actorId:c.get('staff').id});
 const now = new Date().toISOString();
 const result = await c.env.DB.batch([
  c.env.DB.prepare(`UPDATE photo_safety_rechecks SET status=?,revision=revision+1,lock_token=NULL,lock_acquired_at=NULL,lock_actor_id=NULL,scan_id=COALESCE(scan_id,?),scan_revision=CASE WHEN ? IS NOT NULL THEN 1 ELSE scan_revision END,updated_at=? WHERE photo_id=? AND line_account_id=? AND revision=? AND lock_token=? AND julianday('now') < julianday(lock_acquired_at) + (60.0/86400.0) AND status='ready' AND EXISTS (SELECT 1 FROM photo_safety_recheck_events e WHERE e.photo_id=photo_safety_rechecks.photo_id AND e.line_account_id=photo_safety_rechecks.line_account_id AND e.action='preview' AND e.outcome='loaded' AND e.actor_id=? AND e.revision=photo_safety_rechecks.revision AND e.review_etag=photo_safety_rechecks.review_etag AND e.review_etag IS NOT NULL) AND EXISTS (SELECT 1 FROM nen_photo_submissions p WHERE p.id=photo_safety_rechecks.photo_id AND p.line_account_id=photo_safety_rechecks.line_account_id AND p.r2_key=photo_safety_rechecks.original_key AND p.review_r2_key IS photo_safety_rechecks.review_key AND p.public_r2_key IS photo_safety_rechecks.public_key AND p.content_hash=photo_safety_rechecks.original_sha256 AND p.content_hash IS NOT NULL) AND (SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=photo_safety_rechecks.photo_id AND s.line_account_id=photo_safety_rechecks.line_account_id)=? AND NOT EXISTS (SELECT 1 FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=photo_safety_rechecks.photo_id AND s.line_account_id=photo_safety_rechecks.line_account_id AND s.status IN ('rejected','quarantined')) AND (SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=photo_safety_rechecks.photo_id AND s.line_account_id=photo_safety_rechecks.line_account_id AND s.status='pending')=? AND (? IS NULL OR EXISTS (SELECT 1 FROM media_file_scans s WHERE s.id=? AND s.subject_kind='photo' AND s.subject_id=photo_safety_rechecks.photo_id AND s.line_account_id=photo_safety_rechecks.line_account_id AND s.status='pending' AND s.confirmation_revision=?))`).bind(body!.decision,newScanId,newScanId,now,photo.id,account,photo.revision,lockToken,c.get('staff').id,countRow.count,saved.scan_id ? 1 : 0,saved.scan_id,saved.scan_id,saved.scan_revision),
  ...(newScanId ? [
    c.env.DB.prepare(`INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status,scanned_at,released_at,released_by,release_reason,created_at,updated_at)
      SELECT ?,?,'photo',?,?,?,?,'clean',?,?,?,'photo_safety_recheck',?,? WHERE changes()=1 AND NOT EXISTS(SELECT 1 FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=? AND s.line_account_id=?)`).bind(newScanId,account,photo.id,`photo.${photo.content_type === 'image/jpeg' ? 'jpg' : photo.content_type.split('/')[1]}`,photo.content_type,checked.size,now,now,c.get('staff').id,now,now,photo.id,account),
    c.env.DB.prepare("SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'PHOTO_SCAN_CONFLICT' END)"),
  ] : []),
  ...((body!.decision === 'approved' && saved.scan_id) ? [
    c.env.DB.prepare(`UPDATE media_file_scans SET status='clean',confirmation_revision=confirmation_revision+1,scanned_at=?,next_retry_at=NULL,released_at=?,released_by=?,release_reason='photo_safety_recheck',updated_at=? WHERE id=? AND line_account_id=? AND status='pending' AND confirmation_revision=? AND ${UNLOCKED_SCAN_SQL} AND changes()=1`).bind(now,now,c.get('staff').id,now,saved.scan_id,account,saved.scan_revision),
    c.env.DB.prepare("SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'PHOTO_SCAN_CONFLICT' END)"),
  ] : []),
  c.env.DB.prepare(`INSERT INTO photo_safety_recheck_events(id,photo_id,line_account_id,actor_id,action,outcome,revision,scan_id,scan_revision,original_etag,original_sha256,review_etag,public_etag,created_at) SELECT ?,?,?,?,'decision',?,revision,scan_id,scan_revision,original_etag,original_sha256,review_etag,public_etag,? FROM photo_safety_rechecks WHERE photo_id=? AND line_account_id=? AND revision=? AND changes()=1`).bind(crypto.randomUUID(),photo.id,account,c.get('staff').id,body!.decision,now,photo.id,account,photo.revision+1),
  c.env.DB.prepare("SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'PHOTO_DECISION_AUDIT_CONFLICT' END)"),
  evidenceStatement,
  c.env.DB.prepare("SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'PHOTO_EVIDENCE_CONFLICT' END)"),
 ]).catch(() => null);
 if (!result || result[0]?.meta.changes !== 1) { await releaseCheck(c.env.DB,photo,lockToken).catch(() => {}); logger.error('photo_safety.external_evidence_record_failed'); return c.json({...blocked,code:'PHOTO_EVIDENCE_RECORD_FAILED'},409); }
 return c.json({success:true,data:{status:body!.decision,revision:photo.revision+1}});
});
photoSafetyRechecks.post('/api/nen-members/photos/:id/safety/interrupt', async c => {
 const body = await c.req.json<{accountId?:string;revision?:number;reason?:string}>().catch(() => null);
 const account = body?.accountId?.trim() ?? '';
 if (!account || !await access(c,account)) return c.json({success:false},403);
 const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0,500) : '';
 if (!reason) return c.json({success:false,error:'理由を入力してください'},400);
 const photo = await load(c.env.DB,c.req.param('id'),account);
 if (!photo || photo.revision !== body?.revision || !photo.lock_token) return c.json(blocked,409);
 const now = new Date().toISOString(), scanId = crypto.randomUUID();
 const extension = photo.content_type === 'image/jpeg' ? 'jpg' : photo.content_type.split('/')[1];
 const result = await c.env.DB.batch([
  c.env.DB.prepare(`UPDATE photo_safety_rechecks SET status='rejected',revision=revision+1,scan_id=?,scan_revision=1,lock_token=NULL,lock_acquired_at=NULL,lock_actor_id=NULL,updated_at=? WHERE photo_id=? AND line_account_id=? AND revision=? AND lock_token=? AND julianday(lock_acquired_at) <= julianday('now') - (660.0/86400.0)`).bind(scanId,now,photo.id,account,photo.revision,photo.lock_token),
  c.env.DB.prepare(`INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status,reason_code,scanned_at,quarantined_at,created_at,updated_at)
    SELECT ?,?,'photo',?,?,?,?,'quarantined','check_interrupted',?,?,?,? WHERE changes()=1`).bind(scanId,account,photo.id,`photo.${extension}`,photo.content_type,photo.image_byte_size ?? 0,now,now,now,now),
  c.env.DB.prepare("SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'PHOTO_LOCK_CONFLICT' END)"),
  c.env.DB.prepare(`INSERT INTO photo_safety_recheck_events(id,photo_id,line_account_id,actor_id,action,outcome,reason,interrupted_actor_id,interrupted_at,revision,scan_id,scan_revision,created_at)
    SELECT ?,?,?,?,'interrupt','check_interrupted',?,?,?,revision,scan_id,scan_revision,? FROM photo_safety_rechecks WHERE photo_id=? AND line_account_id=? AND revision=? AND changes()=1`).bind(crypto.randomUUID(),photo.id,account,c.get('staff').id,reason,photo.lock_actor_id,photo.lock_acquired_at,now,photo.id,account,photo.revision+1),
  c.env.DB.prepare("SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'PHOTO_AUDIT_CONFLICT' END)"),
 ]).catch(() => null);
 if (!result || result[0]?.meta.changes !== 1) return c.json(blocked,409);
 return c.json({success:true,data:{status:'rejected',revision:photo.revision+1}});
});

photoSafetyRechecks.get('/api/nen-members/photos/:id/safety/preview', async c => {
 const account=c.req.query('accountId')?.trim() ?? '';
 if (!account || !await access(c,account)) return c.json({success:false},403);
 const rawRevision=c.req.query('revision') ?? '';
 if (!/^[1-9]\d*$/.test(rawRevision) || !Number.isSafeInteger(Number(rawRevision))) return c.json(blocked,409);
 const id=c.req.param('id'), revision=Number(rawRevision);
 const saved=await c.env.DB.prepare(`SELECT r.review_key,r.review_etag,r.public_key,r.public_etag,r.original_key,r.original_etag,r.original_sha256,p.content_type
   FROM photo_safety_rechecks r JOIN nen_photo_submissions p ON p.id=r.photo_id AND p.line_account_id=r.line_account_id
   WHERE r.photo_id=? AND r.line_account_id=? AND r.status='ready' AND r.revision=? AND r.lock_token IS NULL
     AND r.review_key IS NOT NULL AND r.review_etag IS NOT NULL AND r.review_etag<>'' AND r.original_etag IS NOT NULL AND r.original_etag<>''
     AND r.review_key=p.review_r2_key AND r.public_key=p.public_r2_key AND r.original_key=p.r2_key AND r.original_sha256=p.content_hash
     AND ${RECHECK_PROOF_SQL}
     AND NOT EXISTS (SELECT 1 FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=p.id AND s.line_account_id=p.line_account_id AND s.status IN ('rejected','quarantined'))`).bind(id,account,revision).first<{review_key:string;review_etag:string;public_key:string;public_etag:string;original_key:string;original_etag:string;original_sha256:string;content_type:string}>().catch(()=>null);
 if (!saved || !saved.content_type.startsWith('image/') || !publicDeliveryContentType(saved.content_type)) return c.json(blocked,409);
 const [original,published]=await Promise.all([c.env.IMAGES.head(saved.original_key),c.env.IMAGES.head(saved.public_key)]).catch(()=>[null,null] as const);
 if (!original || original.etag !== saved.original_etag || !published || published.etag !== saved.public_etag) return c.json(blocked,409);
 const object=await getPinnedMediaObject(c.env.IMAGES,saved.review_key,saved.review_etag).catch(()=>null);
 if (!object || object.etag !== saved.review_etag || object.size > 8*1024*1024) return c.json(blocked,409);
 const bytes=await object.arrayBuffer().catch(()=>null);
 if (!bytes || bytes.byteLength !== object.size) return c.json(blocked,409);
 const recorded=await c.env.DB.prepare(`INSERT INTO photo_safety_recheck_events(id,photo_id,line_account_id,actor_id,action,outcome,revision,original_etag,original_sha256,review_etag,created_at)
   SELECT ?,r.photo_id,r.line_account_id,?,'preview','loaded',r.revision,r.original_etag,r.original_sha256,r.review_etag,?
   FROM photo_safety_rechecks r JOIN nen_photo_submissions p ON p.id=r.photo_id AND p.line_account_id=r.line_account_id
   WHERE r.photo_id=? AND r.line_account_id=? AND r.status='ready' AND r.revision=? AND r.lock_token IS NULL
     AND r.review_key=? AND r.review_etag=? AND r.original_key=? AND r.original_etag=? AND r.original_sha256=?
     AND p.review_r2_key=r.review_key AND p.public_r2_key=r.public_key AND p.r2_key=r.original_key AND p.content_hash=r.original_sha256
     AND ${RECHECK_PROOF_SQL}
     AND NOT EXISTS (SELECT 1 FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=p.id AND s.line_account_id=p.line_account_id AND s.status IN ('rejected','quarantined'))`)
   .bind(crypto.randomUUID(),c.get('staff').id,new Date().toISOString(),id,account,revision,saved.review_key,saved.review_etag,saved.original_key,saved.original_etag,saved.original_sha256).run().catch(()=>null);
 if (!recorded || recorded.meta.changes !== 1) return c.json(blocked,409);
 return new Response(bytes,{headers:{'Content-Type':saved.content_type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
});

photoSafetyRechecks.get('/api/nen-members/photos/safety', async c => {
 const account = c.req.query('accountId')?.trim() ?? '';
 if (!account || !await access(c,account)) return c.json({success:false},403);
 const rawLimit = c.req.query('limit');
 const rawOffset = c.req.query('offset');
 if ((rawLimit && !/^\d+$/.test(rawLimit)) || (rawOffset && !/^\d+$/.test(rawOffset))) return c.json({success:false,error:'ページ指定を確認してください'},400);
 const limit = Number(rawLimit || 50);
 const offset = Number(rawOffset || 0);
 if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return c.json({success:false,error:'ページ指定を確認してください'},400);
 const rows = await c.env.DB.prepare(`WITH scan_summary AS MATERIALIZED (
   SELECT subject_id,COUNT(*) AS scans,
     SUM(CASE WHEN status='clean' THEN 1 ELSE 0 END) AS clean,
     SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending_scans,
     SUM(CASE WHEN status IN ('quarantined','rejected') THEN 1 ELSE 0 END) AS blocked_scans,
     SUM(CASE WHEN status='quarantined' THEN 1 ELSE 0 END) AS quarantined_scans
   FROM media_file_scans WHERE subject_kind='photo' AND line_account_id=? GROUP BY subject_id
 ), page AS MATERIALIZED (
   SELECT ps.id, ps.created_at, ps.friend_id, ps.pet_id, ps.line_account_id, r.status, r.revision,
     r.lock_token, r.lock_actor_id, r.lock_acquired_at,
     COALESCE(s.scans,0) AS scans,COALESCE(s.clean,0) AS clean,
     COALESCE(s.pending_scans,0) AS pending_scans,COALESCE(s.blocked_scans,0) AS blocked_scans,
     COALESCE(s.quarantined_scans,0) AS quarantined_scans,
     CASE r.status WHEN 'ready' THEN 0 WHEN 'pending' THEN 1 WHEN 'reupload' THEN 2 WHEN 'rejected' THEN 3 WHEN 'approved' THEN 5 ELSE 4 END AS priority
   FROM nen_photo_submissions ps
   LEFT JOIN photo_safety_rechecks r ON r.photo_id=ps.id AND r.line_account_id=ps.line_account_id
   LEFT JOIN scan_summary s ON s.subject_id=ps.id
   WHERE ps.line_account_id=?
     AND (r.status IS NOT NULL OR NOT (${photoSafetySql('ps')}))
   ORDER BY priority,ps.created_at DESC,ps.id LIMIT ? OFFSET ?
 ) SELECT page.id,page.created_at,pet.name AS pet_name,page.status,page.revision,page.lock_token,page.lock_actor_id,page.lock_acquired_at,page.scans,page.clean,page.pending_scans,page.blocked_scans,page.quarantined_scans
 FROM page LEFT JOIN friends f ON f.id=page.friend_id AND f.line_account_id=page.line_account_id
 LEFT JOIN nen_pet_profiles pet ON pet.id=page.pet_id AND pet.friend_id=f.id
 ORDER BY page.priority,page.created_at DESC,page.id`).bind(account,account,limit,offset).all<{id:string;created_at:string;pet_name:string|null;status:string|null;revision:number|null;lock_token:string|null;lock_actor_id:string|null;lock_acquired_at:string|null;scans:number;clean:number;pending_scans:number;blocked_scans:number;quarantined_scans:number}>();
 return c.json({success:true,data:{items:rows.results.map(row=>({id:row.id,status:row.status ?? 'missing',revision:row.revision ?? 0,checking:!!row.lock_token,checkingBy:row.lock_actor_id,checkingAt:row.lock_acquired_at,createdAt:row.created_at,petName:row.pet_name,scanStatus:row.quarantined_scans ? 'quarantined' : row.blocked_scans ? 'rejected' : row.pending_scans ? 'pending' : row.clean ? 'clean' : 'missing',scanCounts:{total:row.scans,clean:row.clean,pending:row.pending_scans,blocked:row.blocked_scans}})),limit,offset}});
});

photoSafetyRechecks.get('/api/nen-members/photos/:id/safety/history', async c => {
 const account = c.req.query('accountId')?.trim() ?? '';
 if (!account || !await access(c,account)) return c.json({success:false},403);
 const photo = await load(c.env.DB,c.req.param('id'),account);
 if (!photo) {
  const missing = await c.env.DB.prepare(`SELECT ps.id FROM nen_photo_submissions ps WHERE ps.id=? AND ps.line_account_id=? AND NOT (${photoSafetySql('ps')})`).bind(c.req.param('id'),account).first();
  return missing ? c.json({success:true,data:{status:'missing',revision:0,previewAvailable:false,events:[]}}) : c.json({success:false},404);
 }
 const events = await c.env.DB.prepare(`SELECT actor_id,action,outcome,reason,interrupted_actor_id,interrupted_at,revision,scan_id,scan_revision,original_etag,original_sha256,review_etag,public_etag,created_at FROM photo_safety_recheck_events WHERE photo_id=? AND line_account_id=? AND action NOT IN ('external_clean_v1','external_ready_v1') ORDER BY created_at,id`).bind(photo.id,account).all();
 return c.json({success:true,data:{status:photo.status,revision:photo.revision,previewAvailable:photo.status==='ready' && !photo.lock_token && !!photo.review_r2_key && !!photo.public_r2_key && !!photo.review_etag && !!photo.original_etag && !!photo.content_hash && photo.review_r2_key===photo.checked_review_key && photo.public_r2_key===photo.checked_public_key && photo.r2_key===photo.checked_original_key && photo.content_hash===photo.checked_hash && !await blockedScan(c.env.DB,photo) && !!await c.env.DB.prepare(`SELECT 1 FROM photo_safety_rechecks r WHERE r.photo_id=? AND r.line_account_id=? AND ${RECHECK_PROOF_SQL}`).bind(photo.id,account).first().catch(()=>null),reviewVersion:photo.review_version,checking:!!photo.lock_token,checkingAt:photo.lock_acquired_at,checkingBy:photo.lock_actor_id,events:events.results}});
});
