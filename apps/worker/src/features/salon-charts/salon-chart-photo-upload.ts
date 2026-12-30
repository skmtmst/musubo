import { logger } from '@line-crm/shared/server';
import { tenantDueForPurgeParams } from '@line-crm/db';
import type { Context } from 'hono';
import { imageDimensions } from '../media/media-metadata/index.js';
import { readBoundedBytes } from '../../lib/input-errors.js';
import { canAccessAllLineAccounts } from '../../services/account-access.js';
import { customerDeletionPending } from '../../services/customer-data-deletion.js';
import {
  FILE_SCAN_TAIL_BYTES,
  FORM_FILE_SCAN_MAX_ATTEMPTS,
  SALON_CHART_PHOTO_KEY_PREFIX,
  builtinFileScan,
  getFileScanConfig,
  markFileScanClean,
  markFileScanPendingRetry,
  markFileScanQuarantined,
  markFileScanRejected,
  resolveExternalScanner,
  type FileScanStatus,
} from '../../services/file-scan.js';
import type { Env } from '../../worker-env.js';
import {
  canEditSalonCharts,
  writeSalonChartRequestAudit,
} from './salon-chart-photo-access.js';
import { purgeUnsafeSalonChartPhotos } from './salon-chart-photo-cleanup.js';

export const SALON_CHART_PHOTO_MAX_BYTES = 10_485_760;
export const SALON_CHART_PHOTO_LEASE_MS = 120_000;
export const SALON_CHART_PHOTO_MIN_REMAINING_LEASE_MS = 75_000;
export const SALON_CHART_PHOTO_PUT_TIMEOUT_MS = 60_000;

const SALON_CHART_PHOTO_TYPES: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export interface UploadSalonChartPhotoOptions {
  now?: () => number;
  putTimeoutMs?: number;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) << 24)
    | ((bytes[offset + 1] ?? 0) << 16)
    | ((bytes[offset + 2] ?? 0) << 8)
    | (bytes[offset + 3] ?? 0)
  ) >>> 0;
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0)
    | ((bytes[offset + 1] ?? 0) << 8)
    | ((bytes[offset + 2] ?? 0) << 16)
    | ((bytes[offset + 3] ?? 0) << 24)
  ) >>> 0;
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[offset + i] ?? 0);
  }
  return out;
}

/** PNG の全チャンク境界および WebP の RIFF コンテナ長を超えた末尾データを検出する。 */
function hasInvalidImageContainerTrailingBytes(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'image/png') {
    if (bytes.byteLength < 33) return true;
    let offset = 8;
    while (offset + 12 <= bytes.byteLength) {
      const length = readUint32BE(bytes, offset);
      const chunkType = asciiAt(bytes, offset + 4, 4);
      const next = offset + 12 + length;
      if (next > bytes.byteLength) return true;
      if (chunkType === 'IEND') {
        return next !== bytes.byteLength;
      }
      offset = next;
    }
    return true;
  }
  if (mimeType === 'image/webp') {
    if (bytes.byteLength < 20 || asciiAt(bytes, 0, 4) !== 'RIFF' || asciiAt(bytes, 8, 4) !== 'WEBP') {
      return true;
    }
    const riffSize = readUint32LE(bytes, 4);
    const exactEnd = 8 + riffSize;
    const paddedEnd = exactEnd + (riffSize % 2);
    return bytes.byteLength !== exactEnd && bytes.byteLength !== paddedEnd;
  }
  return false;
}

function formatUtcDate(atMs: number): string {
  const d = new Date(atMs);
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function sanitizeUploadFilename(raw: string | null | undefined, extension: string): string {
  const fallback = `写真.${extension}`;
  if (!raw) return fallback;
  const cleaned = raw.replace(/[\r\n\x00-\x1f/\\]/g, '_').trim();
  if (!cleaned) return fallback;
  if (cleaned.length <= 200) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  if (dot > 0 && cleaned.length - dot <= 16) {
    const extPart = cleaned.slice(dot);
    return `${cleaned.slice(0, Math.max(1, 200 - extPart.length))}${extPart}`;
  }
  return cleaned.slice(0, 200);
}

function requestedAccountFromContext(c: Context<Env>): string | null {
  for (const key of ['accountId', 'lineAccountId', 'account_id', 'line_account_id', 'account'] as const) {
    const val = c.req.query(key)?.trim();
    if (val) return val;
  }
  const headerVal = c.req.header('X-Line-Account-Id')?.trim();
  return headerVal || null;
}

async function isPreviousHandoverStore(
  db: D1Database,
  friendId: string,
  accountId: string,
): Promise<boolean> {
  const row = await db.prepare(
    `SELECT 1 AS matched
       FROM account_handover_moves
      WHERE friend_id = ?1 AND (from_account_id = ?2 OR to_account_id = ?2)
     UNION ALL
     SELECT 1 AS matched
       FROM salon_visit_charts
      WHERE friend_id = ?1 AND line_account_id = ?2
     UNION ALL
     SELECT 1 AS matched
       FROM salon_friend_chart_notes
      WHERE friend_id = ?1 AND line_account_id = ?2
     UNION ALL
     SELECT 1 AS matched
       FROM salon_visit_chart_photos
      WHERE friend_id = ?1 AND line_account_id = ?2
      LIMIT 1`,
  ).bind(friendId, accountId).first();
  return Boolean(row);
}

async function putObjectWithTimeout(
  store: Pick<R2Bucket, 'put'>,
  key: string,
  bytes: Uint8Array,
  mimeType: string,
  timeoutMs: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const putPromise = store.put(key, bytes, { httpMetadata: { contentType: mimeType } });
  // タイムアウト後に遅れて失敗しても未処理の Promise 拒否にしない。
  void Promise.resolve(putPromise).catch(() => {});
  try {
    await Promise.race([
      putPromise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const timeoutError = new Error('r2_put_timeout');
          timeoutError.name = 'AbortError';
          reject(timeoutError);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 非公開カルテ写真を1枚アップロードする。
 * R2 へ実体を書く前にスキャン行と120秒リースの uploading 行を同一 D1.batch で予約し、
 * 残リース75秒以上と削除フェンスを再確認してから IMAGES.put と active 昇格を行う。
 */
export async function uploadSalonChartPhoto(
  c: Context<Env>,
  options: UploadSalonChartPhotoOptions = {},
): Promise<Response> {
  const db = c.env.DB;
  const staff = c.get('staff');
  const friendId = (c.req.param('friendId') ?? '').trim();
  if (!friendId) {
    return c.json({ success: false, error: '友だちが見つかりません' }, 404);
  }

  const friend = await db.prepare(
    'SELECT id, line_account_id FROM friends WHERE id = ?1',
  ).bind(friendId).first<{ id: string; line_account_id: string | null }>();
  if (!friend?.line_account_id) {
    return c.json({ success: false, error: '友だちが見つかりません' }, 404);
  }

  const currentAccountId = friend.line_account_id;
  const requestedAccountId = requestedAccountFromContext(c);
  if (requestedAccountId && requestedAccountId !== currentAccountId) {
    if (!await canAccessAllLineAccounts(db, staff, [requestedAccountId])) {
      return c.json({ success: false, error: '友だちが見つかりません' }, 404);
    }
    if (await isPreviousHandoverStore(db, friendId, requestedAccountId)) {
      return c.json({
        success: false,
        code: 'chart_from_previous_store',
        error: '引き継ぎ前の店舗のカルテには写真を追加できません',
      }, 409);
    }
    return c.json({ success: false, error: '友だちが見つかりません' }, 404);
  }

  if (!await canAccessAllLineAccounts(db, staff, [currentAccountId])) {
    return c.json({ success: false, error: '友だちが見つかりません' }, 404);
  }

  if (!canEditSalonCharts(staff)) {
    await writeSalonChartRequestAudit(c, {
      lineAccountId: currentAccountId,
      action: 'salon_chart_photo.upload',
      targetKind: 'salon_chart_photo',
      targetId: null,
      result: 'denied',
      friendId,
      after: { friendId },
    });
    const message = staff?.readOnly || staff?.hqRole === 'viewer'
      ? '閲覧のみの権限では変更操作を実行できません'
      : 'この操作を実行する権限がありません';
    return c.json({ success: false, error: message }, 403);
  }

  if (await customerDeletionPending(db, friendId)) {
    return c.json({
      success: false,
      code: 'friend_deleting',
      error: 'この友だちのデータは削除中です',
    }, 409);
  }

  const mime = (c.req.header('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase();
  const extension = SALON_CHART_PHOTO_TYPES[mime];
  if (!extension) {
    return c.json({
      success: false,
      code: 'unsupported_media_type',
      error: 'JPEG・PNG・WebPの画像を選んでください',
    }, 400);
  }

  const declaredLength = c.req.header('Content-Length');
  if (declaredLength !== undefined && declaredLength.trim() !== '') {
    const parsedLength = Number(declaredLength);
    if (!Number.isFinite(parsedLength) || parsedLength < 0) {
      return c.json({
        success: false,
        code: 'invalid_content_length',
        error: 'ファイルサイズを確認できませんでした',
      }, 400);
    }
    if (parsedLength > SALON_CHART_PHOTO_MAX_BYTES) {
      return c.json({
        success: false,
        code: 'file_too_large',
        error: '1ファイル10MBまでです',
      }, 413);
    }
  }

  const bytes = await readBoundedBytes(c.req.raw, SALON_CHART_PHOTO_MAX_BYTES);
  if (bytes === null) {
    return c.json({
      success: false,
      code: 'file_too_large',
      error: '1ファイル10MBまでです',
    }, 413);
  }
  if (bytes.byteLength === 0) {
    return c.json({
      success: false,
      code: 'empty_file',
      error: 'ファイルが空です',
    }, 400);
  }

  let rawHeaderFilename: string | undefined;
  const headerFilename = c.req.header('X-Filename');
  if (headerFilename) {
    try {
      rawHeaderFilename = decodeURIComponent(headerFilename);
    } catch {
      rawHeaderFilename = headerFilename;
    }
  }
  const filename = sanitizeUploadFilename(c.req.query('filename') ?? rawHeaderFilename, extension);

  // 手順1: メモリ上で寸法・署名・末尾データを先に検査し、不合格時は DB にも R2 にも一切書かない。
  const dims = imageDimensions(bytes, mime);
  const scanVerdict = builtinFileScan(bytes, {
    filename,
    mimeType: mime,
    sizeBytes: bytes.byteLength,
    width: dims?.width ?? null,
    height: dims?.height ?? null,
    tail: bytes.subarray(Math.max(0, bytes.byteLength - FILE_SCAN_TAIL_BYTES)),
  });
  if (scanVerdict.verdict !== 'clean' || hasInvalidImageContainerTrailingBytes(bytes, mime)) {
    return c.json({
      success: false,
      code: 'file_scan_blocked',
      error: '安全を確認できませんでした。別のファイルを選んでください',
    }, 422);
  }

  const nowFn = options.now ?? Date.now;
  const putTimeoutMs = options.putTimeoutMs ?? SALON_CHART_PHOTO_PUT_TIMEOUT_MS;
  const reserveMs = nowFn();
  const nowIso = new Date(reserveMs).toISOString();
  const dateUtc = formatUtcDate(reserveMs);
  const leaseExpiresAtMs = reserveMs + SALON_CHART_PHOTO_LEASE_MS;
  const uploadExpiresAt = new Date(leaseExpiresAtMs).toISOString();
  const photoId = crypto.randomUUID();
  const scanId = crypto.randomUUID();
  const r2Key = `${SALON_CHART_PHOTO_KEY_PREFIX}${dateUtc}/${currentAccountId}/${photoId}.${extension}`;
  const uploadedByStaffId = staff.id === 'env-owner' ? null : staff.id;
  const [reservePurgeNow, reservePurgeCutoff, reserveRetentionCutoff] = tenantDueForPurgeParams(nowIso);

  // 手順2: IMAGES.put より前にスキャン行と 120 秒期限つき uploading 写真行を同一 D1.batch で予約する。
  try {
    await db.batch([
      db.prepare(
        `INSERT INTO media_file_scans (
           id, line_account_id, subject_kind, subject_id, media_id,
           filename, mime_type, size_bytes, status, attempts, next_retry_at, created_at, updated_at
         )
         SELECT ?1, ?2, 'generic_image', ?4, NULL, ?5, ?6, ?7, 'pending', 0, ?9, ?8, ?8
          WHERE EXISTS (
            SELECT 1 FROM friends f
              JOIN line_accounts la ON la.id = f.line_account_id
             WHERE f.id = ?3
               AND f.line_account_id = ?2
               AND (
                 la.tenant_id IS NULL
                 OR EXISTS (
                   SELECT 1 FROM tenants t
                    WHERE t.id = la.tenant_id
                      AND t.status <> 'archived'
                      AND NOT EXISTS (SELECT 1 FROM tenant_purge_guard g WHERE g.tenant_id = t.id)
                      AND NOT (
                        (
                          (t.data_purged_at IS NOT NULL AND (
                            t.plan_status = 'canceled'
                            OR (t.plan_status = 'exempt' AND EXISTS (
                              SELECT 1 FROM musubo_tenant_billing t_ended
                               WHERE t_ended.tenant_id = t.id AND t_ended.status = 'ended'
                            ))
                            OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) <= julianday(t.data_purged_at))
                          ))
                          OR (t.data_purged_at IS NULL AND (
                            t.plan_status = 'canceled'
                            OR (t.plan_status = 'exempt' AND EXISTS (
                              SELECT 1 FROM musubo_tenant_billing t_ended
                               WHERE t_ended.tenant_id = t.id AND t_ended.status = 'ended'
                            ))
                            OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(?10))
                          ) AND (
                            julianday(t.purge_requested_at) <= julianday(?11)
                            OR julianday(t.retention_anchor_at) < julianday(?12)
                          ))
                        )
                        AND NOT EXISTS (
                          SELECT 1 FROM musubo_tenant_billing t_live
                           WHERE t_live.tenant_id = t.id
                             AND (t_live.status IS NOT 'ended' OR t_live.resumption_requested_at IS NOT NULL)
                        )
                      )
                 )
               )
          )
            AND NOT EXISTS (
              SELECT 1 FROM operation_audit oa
               WHERE oa.target_kind = 'customer_deletion'
                 AND oa.action <> 'deleted'
                 AND (oa.id = 'customer-delete:friend_data:' || ?3 OR oa.friend_id = ?3)
            )`,
      ).bind(
        scanId,
        currentAccountId,
        friendId,
        r2Key,
        filename,
        mime,
        bytes.byteLength,
        nowIso,
        uploadExpiresAt,
        reservePurgeNow,
        reservePurgeCutoff,
        reserveRetentionCutoff,
      ),
      db.prepare("SELECT json(CASE WHEN changes() = 1 THEN '{}' ELSE 'PHOTO_RESERVE_BLOCKED' END)"),
      db.prepare(
        `INSERT INTO salon_visit_chart_photos (
           id, line_account_id, friend_id, chart_id, r2_key, filename, caption,
           mime_type, size_bytes, sort_order, scan_id, uploaded_by_staff_id,
           created_at, purge_status, upload_expires_at
         )
         SELECT ?1, ?2, ?3, NULL, ?4, ?5, '', ?6, ?7, 0, ?8, ?9, ?10, 'uploading', ?11
          WHERE EXISTS (SELECT 1 FROM media_file_scans s WHERE s.id = ?8)`,
      ).bind(
        photoId,
        currentAccountId,
        friendId,
        r2Key,
        filename,
        mime,
        bytes.byteLength,
        scanId,
        uploadedByStaffId,
        nowIso,
        uploadExpiresAt,
      ),
      db.prepare("SELECT json(CASE WHEN changes() = 1 THEN '{}' ELSE 'PHOTO_RESERVE_BLOCKED' END)"),
    ]);
  } catch (error) {
    if (/malformed JSON/i.test(String(error))) {
      const latestFriend = await db.prepare(
        'SELECT id, line_account_id FROM friends WHERE id = ?1',
      ).bind(friendId).first<{ id: string; line_account_id: string | null }>();
      if (!latestFriend?.line_account_id || !await canAccessAllLineAccounts(db, staff, [latestFriend.line_account_id])) {
        return c.json({ success: false, error: '友だちが見つかりません' }, 404);
      }
      if (latestFriend.line_account_id !== currentAccountId) {
        return c.json({
          success: false,
          code: 'chart_from_previous_store',
          error: '引き継ぎ前の店舗のカルテには写真を追加できません',
        }, 409);
      }
      if (await customerDeletionPending(db, friendId)) {
        return c.json({
          success: false,
          code: 'friend_deleting',
          error: 'この友だちのデータは削除中です',
        }, 409);
      }
      return c.json({
        success: false,
        code: 'tenant_purging',
        error: 'この会社のデータは削除処理中のため保存できません',
      }, 409);
    }
    throw error;
  }

  // 手順3: IMAGES.put 直前に残リース75秒以上と予約行の有効性・削除フェンスを再確認する。
  const prePutMs = nowFn();
  const prePutIso = new Date(prePutMs).toISOString();
  const hasRemainingLease = prePutMs < leaseExpiresAtMs - SALON_CHART_PHOTO_MIN_REMAINING_LEASE_MS;
  const reservationAlive = hasRemainingLease
    ? await db.prepare(
        `SELECT 1
           FROM salon_visit_chart_photos
          WHERE id = ?1
            AND purge_status = 'uploading'
            AND julianday(upload_expires_at) > julianday(?2)
            AND NOT EXISTS (
              SELECT 1 FROM operation_audit oa
               WHERE oa.target_kind = 'customer_deletion'
                 AND oa.action <> 'deleted'
                 AND (oa.id = 'customer-delete:friend_data:' || ?3 OR oa.friend_id = ?3)
            )
          LIMIT 1`,
      ).bind(photoId, prePutIso, friendId).first()
    : null;

  if (!hasRemainingLease || !reservationAlive) {
    await db.prepare(
      `UPDATE salon_visit_chart_photos
          SET purge_status = 'purged',
              upload_expires_at = NULL,
              deleted_at = COALESCE(deleted_at, ?1),
              deletion_reason = COALESCE(deletion_reason, 'upload_expired')
        WHERE id = ?2
          AND purge_status = 'uploading'`,
    ).bind(prePutIso, photoId).run();
    await markFileScanRejected(db, scanId, 'check_interrupted', '確認が途中で止まりました').catch(() => false);
    const deletingNow = await customerDeletionPending(db, friendId);
    return c.json({
      success: false,
      code: deletingNow ? 'friend_deleting' : 'upload_lease_expired',
      error: deletingNow
        ? 'この友だちのデータは削除中です'
        : '写真のアップロード期限が切れました。もう一度お試しください',
    }, 409);
  }

  const compensateFailedOrDefeatedUpload = async (atIso: string): Promise<void> => {
    // DB 行を先に DELETE せず、deleting へ遷移させてから R2 の補償削除を試みる。
    await db.prepare(
      `UPDATE salon_visit_chart_photos
          SET purge_status = 'deleting',
              upload_expires_at = NULL,
              delete_claimed_at = COALESCE(delete_claimed_at, ?1),
              deletion_reason = COALESCE(deletion_reason, 'abandoned')
        WHERE id = ?2
          AND purge_status = 'uploading'`,
    ).bind(atIso, photoId).run();
    await markFileScanRejected(db, scanId, 'check_interrupted', '確認が途中で止まりました').catch(() => false);
    try {
      await c.env.IMAGES.delete(r2Key);
      await db.prepare(
        `UPDATE salon_visit_chart_photos
            SET purge_status = 'purged',
                upload_expires_at = NULL,
                deleted_at = COALESCE(deleted_at, ?1)
          WHERE id = ?2
            AND purge_status = 'deleting'`,
      ).bind(atIso, photoId).run();
    } catch {
      logger.error('salon_chart_photo.compensating_delete_failed');
    }
  };

  try {
    await putObjectWithTimeout(c.env.IMAGES, r2Key, bytes, mime, putTimeoutMs);
  } catch {
    logger.error('salon_chart_photo.r2_put_failed');
    await compensateFailedOrDefeatedUpload(new Date(nowFn()).toISOString());
    return c.json({
      success: false,
      code: 'photo_storage_unavailable',
      error: '写真を保存できませんでした。時間をおいてもう一度お試しください',
    }, 503);
  }

  // 手順4: IMAGES.put 成功後に削除フェンスと残リースを満たす行だけを active へ昇格させる。
  const postPutIso = new Date(nowFn()).toISOString();
  const [postPurgeNow, postPurgeCutoff, postRetentionCutoff] = tenantDueForPurgeParams(postPutIso);
  const promoted = await db.prepare(
    `UPDATE salon_visit_chart_photos
        SET purge_status = 'active',
            upload_expires_at = NULL
      WHERE id = ?1
        AND line_account_id = ?2
        AND friend_id = ?3
        AND purge_status = 'uploading'
        AND julianday(upload_expires_at) > julianday(?4)
        AND EXISTS (
          SELECT 1 FROM friends f
            JOIN line_accounts la ON la.id = f.line_account_id
           WHERE f.id = ?3
             AND f.line_account_id = ?2
             AND (
               la.tenant_id IS NULL
               OR EXISTS (
                 SELECT 1 FROM tenants t
                  WHERE t.id = la.tenant_id
                    AND t.status <> 'archived'
                    AND NOT EXISTS (SELECT 1 FROM tenant_purge_guard g WHERE g.tenant_id = t.id)
                    AND NOT (
                      (
                        (t.data_purged_at IS NOT NULL AND (
                          t.plan_status = 'canceled'
                          OR (t.plan_status = 'exempt' AND EXISTS (
                            SELECT 1 FROM musubo_tenant_billing t_ended
                             WHERE t_ended.tenant_id = t.id AND t_ended.status = 'ended'
                          ))
                          OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) <= julianday(t.data_purged_at))
                        ))
                        OR (t.data_purged_at IS NULL AND (
                          t.plan_status = 'canceled'
                          OR (t.plan_status = 'exempt' AND EXISTS (
                            SELECT 1 FROM musubo_tenant_billing t_ended
                             WHERE t_ended.tenant_id = t.id AND t_ended.status = 'ended'
                          ))
                          OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(?5))
                        ) AND (
                          julianday(t.purge_requested_at) <= julianday(?6)
                          OR julianday(t.retention_anchor_at) < julianday(?7)
                        ))
                      )
                      AND NOT EXISTS (
                        SELECT 1 FROM musubo_tenant_billing t_live
                         WHERE t_live.tenant_id = t.id
                           AND (t_live.status IS NOT 'ended' OR t_live.resumption_requested_at IS NOT NULL)
                      )
                    )
               )
             )
        )
        AND NOT EXISTS (
          SELECT 1 FROM operation_audit oa
           WHERE oa.target_kind = 'customer_deletion'
             AND oa.action <> 'deleted'
             AND (oa.id = 'customer-delete:friend_data:' || ?3 OR oa.friend_id = ?3)
        )`,
  ).bind(
    photoId,
    currentAccountId,
    friendId,
    postPutIso,
    postPurgeNow,
    postPurgeCutoff,
    postRetentionCutoff,
  ).run();

  if (Number(promoted.meta.changes ?? 0) !== 1) {
    await compensateFailedOrDefeatedUpload(postPutIso);
    const deletingNow = await customerDeletionPending(db, friendId);
    return c.json({
      success: false,
      code: deletingNow ? 'friend_deleting' : 'photo_upload_conflict',
      error: deletingNow
        ? 'この友だちのデータは削除中です'
        : '対象の状態が変わったため写真を保存できませんでした',
    }, 409);
  }

  let scanStatus: FileScanStatus = 'clean';
  const scanConfig = await getFileScanConfig(db, currentAccountId);
  const externalScanner = resolveExternalScanner(
    c.env as unknown as Record<string, string | undefined>,
    scanConfig,
  );
  if (externalScanner) {
    try {
      const verdict = await externalScanner.scan(bytes, {
        filename,
        mimeType: mime,
        sizeBytes: bytes.byteLength,
      });
      if (verdict !== 'clean') {
        await markFileScanQuarantined(db, scanId, 'external_flagged', '外部の検査で問題が見つかりました');
        scanStatus = 'quarantined';
      }
    } catch {
      scanStatus = await markFileScanPendingRetry(db, scanId, 0, FORM_FILE_SCAN_MAX_ATTEMPTS);
    }
  }

  if (scanStatus === 'clean' && !await markFileScanClean(db, scanId)) {
    scanStatus = 'pending';
  }
  if (scanStatus === 'quarantined') {
    await purgeUnsafeSalonChartPhotos(db, c.env.IMAGES, scanId, new Date(nowFn()));
    return c.json({
      success: false,
      code: 'file_scan_blocked',
      error: '安全を確認できませんでした。別のファイルを選んでください',
    }, 422);
  }

  c.set('auditRecorded', true);
  return c.json({
    success: true,
    data: {
      photo: {
        id: photoId,
        friendId,
        lineAccountId: currentAccountId,
        filename,
        mimeType: mime,
        sizeBytes: bytes.byteLength,
        width: dims?.width ?? null,
        height: dims?.height ?? null,
        scanStatus,
        contentPath: `/api/salon-chart-photos/${photoId}/content`,
        createdAt: nowIso,
      },
      scanStatus,
    },
  }, 201);
}
