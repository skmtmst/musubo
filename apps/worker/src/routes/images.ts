import { imageUploadAccount } from '../services/image-upload-account.js';
import { getPinnedMediaObject } from '../services/media-upload-storage.js';
import { photoImageScanAllowed } from '../services/photo-image-gate.js';
import {
  isPhotoSubmissionImageKey,
  isStoredPhotoImageKey,
  pausedPhotoImageResponse,
  photoPublicPipelineEnabled,
} from '../lib/photo-public-pipeline.js';
import { inputError, inputJsonBoundary, readBoundedBytes } from '../lib/input-errors.js';
import { Hono, type Context } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { canAccessAllLineAccounts } from '../services/account-access.js';
import type { Env } from '../worker-env.js';
import { requireRole } from '../middleware/role-guard.js';
import { builtinFileScan, checkKeyGate, checkMediaGate } from '../services/file-scan.js';
import { isWebinarSource, privateImageKey, privateImageSignatureValid, publicDeliveryContentType, publicImageKey } from '../services/image-access.js';
import { imageDimensions } from '../features/media/media-metadata/index.js';
import { fail } from '../lib/fail.js';
import { jstNow } from '@line-crm/db';
import { findMediaReferences, publicReferences } from '../features/media/index.js';
const images = new Hono<Env>();

// 汎用画像の管理口は所有者をR2の記録から読む。未記録の古い画像は操作しない。
async function ownedImage(c: Context<Env>, key: string) {
  if (!key || key.includes('/') || key.includes('..')) return null;
  const object = await c.env.IMAGES.head(key);
  const accountId = object?.customMetadata?.lineAccountId;
  const tenantId = object?.customMetadata?.tenantId;
  if (tenantId !== (c.get('staff')?.tenantId ?? DEFAULT_TENANT_ID)) return null;
  if (!accountId) {
    // アカウントを渡さない既存のアップロードは作成者本人だけが管理する。
    return object?.customMetadata?.ownerStaffId === c.get('staff')?.id ? object : null;
  }
  if (!await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [accountId])) return null;
  const requested = c.req.query('account_id');
  return requested && requested !== accountId ? null : object;
}


// POST /api/images — upload image (base64 or binary)
images.post('/api/images', requireRole('owner', 'admin', 'staff'), async (c, next) => {
  const json = /^application\/json(?:\s*;|$)/i.test(c.req.header('content-type') ?? '');
  // base64 は3バイトを4文字へ増やすため、JSON の項目分も余裕を見て制限する。
  const max = json ? Math.ceil((10 * 1024 * 1024) / 3) * 4 + 4096 : 10 * 1024 * 1024;
  const bytes = await readBoundedBytes(c.req.raw, max);
  if (bytes === null) return c.json({ success: false, code: 'image_too_large', error: 'Image too large (max 10MB)' }, 413);
  c.req.raw = new Request(c.req.raw, { body: bytes });
  await next();
}, inputJsonBoundary({"data":["string"],"mimeType":["string"],"filename":["string"]}), async (c) => {
  try {
    const staff = c.get('staff');
    const { accountId, accountMismatch } = await imageUploadAccount(c);
    if (accountMismatch) return inputError(c, { success: false, error: 'LINEアカウントの指定が一致しません' }, 400, []);
    if (accountId && !await canAccessAllLineAccounts(c.env.DB, staff, [accountId])) {
      return c.json({ success: false, error: '対象が見つかりません' }, 404);
    }
    const contentType = c.req.header('Content-Type') || '';

    let data: ArrayBuffer;
    let mimeType: string;
    let filename: string | undefined;

    if (contentType.includes('application/json')) {
      const body = await c.req.json<{
        data: string;
        mimeType?: string;
        filename?: string;
      }>();

      if (!body.data) {
        return inputError(c, { success: false, error: 'data (base64) is required' }, 400, ["data"]);
      }

      let base64 = body.data;
      if (base64.startsWith('data:')) {
        const match = base64.match(/^data:([^;]+);base64,(.+)$/);
        if (match) {
          mimeType = match[1];
          base64 = match[2];
        }
      }
      mimeType ??= body.mimeType ?? 'image/png';
      filename = body.filename;

      try {
        const binary = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
        data = binary.buffer;
      } catch {
        return inputError(c, { success: false, error: '画像のbase64データが正しくありません' }, 400, ["data"]);
      }
    } else {
      data = await c.req.arrayBuffer();
      mimeType = contentType.split(';')[0] || 'image/png';
    }

    if (data.byteLength > 10 * 1024 * 1024) {
      return inputError(c, { success: false, error: 'Image too large (max 10MB)' }, 400, ["data"]);
    }

    const allowedTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
    if (!allowedTypes.includes(mimeType)) {
      return inputError(c, { success: false, error: `Unsupported image type: ${mimeType}. Allowed: ${allowedTypes.join(', ')}` }, 400, ["mimeType"]);
    }

    // 保存の前に検査の段を入れる。危険な中身は保存せず、URL も返さない。
    const rawBytes = new Uint8Array(data);
    const rawDims = imageDimensions(rawBytes, mimeType);
    const preCheck = builtinFileScan(rawBytes, {
      filename: filename ?? `image.${mimeType.split('/')[1]}`,
      mimeType,
      sizeBytes: rawBytes.byteLength,
      width: rawDims?.width ?? null,
      height: rawDims?.height ?? null,
    });
    if (preCheck.verdict !== 'clean') {
      const message = preCheck.verdict === 'quarantined'
        ? '確認のため受け付けできません'
        : `受け付けできません（${preCheck.detail}）`;
      return inputError(c, { success: false, code: 'file_scan_blocked', error: message }, 422, []);
    }

    const ext = mimeType.split('/')[1] === 'jpeg' ? 'jpg' : mimeType.split('/')[1];
    const id = crypto.randomUUID();
    const key = `${id}.${ext}`;

    await c.env.IMAGES.put(key, data, {
      httpMetadata: { contentType: mimeType },
      customMetadata: { originalFilename: filename ?? key, lineAccountId: accountId ?? '', ownerStaffId: staff.id, tenantId: staff.tenantId ?? DEFAULT_TENANT_ID },
    });

    const workerUrl = c.env.WORKER_URL || new URL(c.req.url).origin;
    const url = `${workerUrl}/images/${key}`;

    return c.json({
      success: true,
      data: { id, key, url, mimeType, size: data.byteLength },
    }, 201);
  } catch (err) {
    throw err;
  }
});

// 管理画面から原本を読む口も、削除と同じ所有権を確かめる。
images.get('/api/images/:key', requireRole('owner', 'admin'), async (c) => {
  const key = c.req.param('key');
  if (!await ownedImage(c, key)) return fail(c, 404, 'IMAGE_NOT_FOUND');
  if (!photoPublicPipelineEnabled(c.env) && c.env.DB) {
    try {
      if (await isStoredPhotoImageKey(c.env.DB, key)) return pausedPhotoImageResponse(c);
    } catch {
      return pausedPhotoImageResponse(c);
    }
  }
  const object = await c.env.IMAGES.get(key);
  if (!object) return fail(c, 404, 'IMAGE_NOT_FOUND');
  return new Response(object.body, { headers: {
    'Content-Type': object.httpMetadata?.contentType ?? 'image/png',
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
  } });
});

// GET /images/:key — LINEが表示する公開済み画像（公開URLの互換性を保つ）
images.get('/images/*', async (c) => {
  // NENのペット写真は `nen-pets/{friendId}/{file}` の階層キーで保存する。
  // `:key` では最初の `/` までしか一致せず404になっていたため、全パスを受け取る。
  const key = c.req.path.slice('/images/'.length);
  if (!key || key.includes('..')) {
    return c.json({ success: false, error: 'Invalid image key' }, 400);
  }
  // 写真審査の原本は公開配信しない。管理画面もreview/public派生画像だけを使う。
  if (key.startsWith('nen-photo-originals/') || key.startsWith('private/') || /^hq-templates\/[^/]+\/pending\//.test(key)) {
    return fail(c, 404, 'IMAGE_NOT_FOUND');
  }
  if (key.startsWith('hq-media-published/')) {
    const receipt = await c.env.DB.prepare(`SELECT m.id,m.filename,m.mime_type,m.size_bytes,m.width,m.height,p.source_key
      FROM hq_media_publications p JOIN media m ON m.id=p.media_id WHERE p.r2_key=?`).bind(key)
      .first<{id:string;filename:string;mime_type:string;size_bytes:number;width:number|null;height:number|null;source_key:string}>();
    if (!receipt) return fail(c, 404, 'IMAGE_NOT_FOUND');
    const gate = await checkMediaGate(c.env.DB,c.env.IMAGES,{id:receipt.id,lineAccountId:null,r2Key:receipt.source_key,
      filename:receipt.filename,mimeType:receipt.mime_type,sizeBytes:receipt.size_bytes,width:receipt.width,height:receipt.height});
    if (!gate.allowed) return c.json({success:false,code:gate.code,error:gate.message},409);
  }
  const isPrivate = privateImageKey(key);
  if (isPrivate ? !await privateImageSignatureValid(new URL(c.req.url), c.env.API_KEY) : !publicImageKey(key)) {
    return fail(c, 404, 'IMAGE_NOT_FOUND');
  }
  if (!photoPublicPipelineEnabled(c.env) && isPhotoSubmissionImageKey(key)) {
    return pausedPhotoImageResponse(c);
  }
  if (key.startsWith('nen-photo-review/') || key.startsWith('nen-photo-public/')) {
    let recovered: {status:string;original_key:string;original_etag:string;original_sha256:string;current_original_key:string;current_hash:string|null;current_review_key:string|null;current_public_key:string|null;blocked:number;lock_token:string|null;review_key:string;review_etag:string;public_key:string;public_etag:string} | null;
    try {
      recovered = await c.env.DB.prepare(`SELECT r.status,r.lock_token,r.original_key,r.original_etag,r.original_sha256,p.r2_key AS current_original_key,p.content_hash AS current_hash,p.review_r2_key AS current_review_key,p.public_r2_key AS current_public_key,EXISTS(SELECT 1 FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=p.id AND s.line_account_id=p.line_account_id AND s.status IN ('pending','rejected','quarantined')) AS blocked,r.review_key,r.review_etag,r.public_key,r.public_etag
      FROM photo_safety_rechecks r JOIN nen_photo_submissions p ON p.id=r.photo_id AND p.line_account_id=r.line_account_id
      WHERE p.review_r2_key=? OR p.public_r2_key=? OR substr(p.review_image_url,-length(?))=? OR substr(p.public_image_url,-length(?))=? LIMIT 1`)
      .bind(key,key,`/images/${key}`,`/images/${key}`,`/images/${key}`,`/images/${key}`)
      .first<{status:string;original_key:string;original_etag:string;original_sha256:string;current_original_key:string;current_hash:string|null;current_review_key:string|null;current_public_key:string|null;blocked:number;lock_token:string|null;review_key:string;review_etag:string;public_key:string;public_etag:string}>();
    } catch {
      return c.json({ success: false, error: 'ファイルの安全性を確かめています' }, 409);
    }
    if (recovered) {
      const etag = key === recovered.review_key ? recovered.review_etag : key === recovered.public_key ? recovered.public_etag : null;
      const original = recovered.original_key ? await c.env.IMAGES.head(recovered.original_key).catch(() => null) : null;
      if (recovered.status !== 'approved' || recovered.lock_token || recovered.blocked || !etag || !original || recovered.current_original_key !== recovered.original_key || recovered.current_hash !== recovered.original_sha256 || recovered.current_review_key !== recovered.review_key || recovered.current_public_key !== recovered.public_key || original.etag !== recovered.original_etag) return c.json({ success: false, error: 'ファイルの安全性を確かめています' }, 409);
      const pinned = await getPinnedMediaObject(c.env.IMAGES, key, etag).catch(() => null);
      if (!pinned || !publicDeliveryContentType(pinned.httpMetadata?.contentType ?? '')) return c.json({ success: false, error: 'ファイルの安全性を確かめています' }, 409);
      return new Response(pinned.body, { headers: { 'Content-Type': pinned.httpMetadata?.contentType ?? 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
    }
    try {
      const conflict = await c.env.DB.prepare(`SELECT 1 FROM nen_photo_submissions p JOIN media_file_scans s ON s.subject_kind='photo' AND s.subject_id=p.id AND s.line_account_id=p.line_account_id AND s.status IN ('pending','rejected','quarantined') WHERE p.review_r2_key=? OR p.public_r2_key=? OR substr(p.review_image_url,-length(?))=? OR substr(p.public_image_url,-length(?))=? LIMIT 1`).bind(key,key,`/images/${key}`,`/images/${key}`,`/images/${key}`,`/images/${key}`).first();
      if (conflict || !await photoImageScanAllowed(c.env.DB,key)) return c.json({ success: false, error: 'ファイルの安全性を確かめています' }, 409);
    } catch { return c.json({ success: false, error: 'ファイルの安全性を確かめています' }, 409); }
  }
  // ウェビナーが media キーも参照できるため、名前空間だけで公開とせず、元動画は参加者用の再生 API で守る。
  if (!isPrivate && await isWebinarSource(c.env.DB, key)) return fail(c, 404, 'IMAGE_NOT_FOUND');
  if (!photoPublicPipelineEnabled(c.env) && c.env.DB) {
    try {
      if (await isStoredPhotoImageKey(c.env.DB, key)) return pausedPhotoImageResponse(c);
    } catch {
      return pausedPhotoImageResponse(c);
    }
  }
  let mediaEtag: string | undefined;
  if (key.startsWith('media/')) {
    // 現在または公開履歴が参照する、完全一致のオブジェクトだけを公開する。
    const published = await c.env.DB.prepare(`
      SELECT m.id, m.line_account_id, m.filename,
        COALESCE(v.mime_type, m.mime_type) AS mime_type,
        COALESCE(v.size_bytes, m.size_bytes) AS size_bytes,
        COALESCE(v.width, m.width) AS width, COALESCE(v.height, m.height) AS height
      FROM media m LEFT JOIN media_versions v ON v.media_id = m.id AND v.r2_key = ? AND v.published_at IS NOT NULL
      WHERE m.r2_key = ? OR v.id IS NOT NULL LIMIT 1
    `).bind(key, key).first<{ id: string; line_account_id: string; filename: string; mime_type: string; size_bytes: number; width: number | null; height: number | null }>();
    if (!published) return fail(c, 404, 'IMAGE_NOT_FOUND');
    const gate = await checkMediaGate(c.env.DB, c.env.IMAGES, {
      id: published.id, lineAccountId: published.line_account_id, r2Key: key,
      filename: published.filename, mimeType: published.mime_type, sizeBytes: published.size_bytes,
      width: published.width, height: published.height,
    });
    if (!gate.allowed) return c.json({ success: false, code: gate.code, error: gate.message }, 409);
    mediaEtag = gate.etag;
  }
  // 検査が終わるまで出さない。記録が無い古いファイルは通す。
  const gateKind = key.startsWith('form-uploads/')
    ? 'form_file'
    : key.startsWith('broadcast-media/') || /^hq-templates\/[^/]+\/uploads\/[^/]+\.(mp4|m4a)$/.test(key)
      ? 'broadcast_asset'
      : null;
  if (gateKind) {
    if (key.startsWith('hq-templates/') && !await c.env.DB.prepare("SELECT 1 FROM media_file_scans WHERE subject_kind='broadcast_asset' AND subject_id=?").bind(key).first()) {
      return c.json({ success: false, error: 'ファイルの安全性を確かめています' }, 409);
    }
    const gate = await checkKeyGate(c.env.DB, c.env.IMAGES, gateKind, key);
    if (!gate.allowed) {
      return c.json({ success: false, code: gate.code, error: gate.message }, 409);
    }
  }
  const object = await getPinnedMediaObject(c.env.IMAGES, key, mediaEtag);

  if (!object) {
    return fail(c, 404, 'IMAGE_NOT_FOUND');
  }

  const contentType = object.httpMetadata?.contentType || 'image/png';
  if (!isPrivate && !publicDeliveryContentType(contentType)) return fail(c, 404, 'IMAGE_NOT_FOUND');
  const headers = new Headers();
  headers.set('Content-Type', contentType);
  headers.set('Cache-Control', isPrivate ? 'private, no-store' : 'public, max-age=300');
  headers.set('Referrer-Policy', 'no-referrer');
  const etag = object.httpEtag ?? `"${object.etag.replace(/^"|"$/g, '')}"`;
  headers.set('ETag', etag);
  // 判別不能なまま開かせない。画像以外はそのまま表示せず添付で渡す。
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set(
    'Content-Disposition',
    contentType.toLowerCase().startsWith('image/') ? 'inline' : 'attachment',
  );

  // 認可・公開・検査の判定をキャッシュ照合より先に行う。非公開の署名付き内容は no-store とし304で返さない。
  const validators = c.req.header('If-None-Match')?.split(',').map(value => value.trim().replace(/^W\//, '')) ?? [];
  if (!isPrivate && (validators.includes('*') || validators.includes(etag))) {
    if (typeof object.body?.cancel === 'function') void object.body.cancel().catch(() => {});
    return new Response(null, { status: 304, headers });
  }
  return new Response(object.body, { headers });
});


images.delete('/api/images/:key', requireRole('owner', 'admin', 'staff'), async (c) => {
  try {
    const key = c.req.param('key');
    if (key.startsWith('hq-templates/')) return c.json({success:false,error:'統括のファイルは統括の削除操作から外してください'},403);
    const object = await ownedImage(c, key);
    if (!object) return fail(c, 404, 'IMAGE_NOT_FOUND');
    /*
     * 上げた画像の住所は、来店スタンプ・自動応答・イベント・シナリオなどの本文に
     * そのまま入る。登録メディアと違い台帳が無いので、使用元を全部見てから消す。
     * 確かめてから消すまでの短い間に保存された使用先は拾えない（残る隙間）。
     */
    const accountId = object.customMetadata?.lineAccountId || null;
    const found = await findMediaReferences(c.env.DB, { tokens: [key], mediaId: null, accountId, includeCovered: true });
    if (found.skippedTables.length > 0 || found.usages.length > 0) {
      const verified = found.skippedTables.length === 0;
      const checkedAt = jstNow();
      const data = {
        usageCount: found.usages.length,
        references: publicReferences(found.usages.map(row => ({ kind: row.refKind, name: row.name, href: row.href, state: row.state, scannedAt: checkedAt })), checkedAt),
        checkedAt,
        verified,
        canDelete: false,
        recommendedAction: 'review_references' as const,
      };
      return c.json(verified
        ? { success: false, code: 'media_delete_blocked', error: `この画像は ${data.usageCount} か所で使われています。先に使用先から外してください。`, data }
        : { success: false, code: 'media_delete_unverified', error: '使用先を確かめられなかったため削除できません。使用先を読み直してから、もう一度お試しください。', data }, 409);
    }
    await c.env.IMAGES.delete(key);
    return c.json({ success: true, data: null });
  } catch (err) {
    throw err;
  }
});

export { images };
