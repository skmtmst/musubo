import type { Env } from '../worker-env.js';
import { dbFor } from './db-router.js';
import {
  CLAIM_LEASE_MS,
  IMPORT_SETTING_UNCHANGED_SQL,
  importSettingUnchangedParams,
  isReservationEmailMedia,
  loadStoreMediaEmailImportSnapshot,
  loadStoreMediaEmailImportStates,
  type RestaurantMediaRow,
  type StoreMediaEmailImportState,
} from './restaurant-media-email-import.js';
import { processStoredRestaurantEmail } from './restaurant-reservation-email.js';

export type HeldEmailResumeAction = 'import' | 'archive';

type CandidateHeldRow = {
  inbound_email_id: string;
  sync_event_id: string;
  r2_key: string;
  payload_json: string;
};

export async function drainHeldReservationEmails(
  env: Env['Bindings'],
  storeId: string,
  media: RestaurantMediaRow,
  options: { now?: Date; observedVersion?: number } = {},
): Promise<{ importedCount: number; failedHeldCount: number; skippedCount: number }> {
  const db = dbFor(env, storeId);
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const leaseExpiresIso = new Date(now.getTime() + CLAIM_LEASE_MS).toISOString();
  let observedVersion = options.observedVersion;
  if (observedVersion === undefined) {
    const snapshot = await loadStoreMediaEmailImportSnapshot(db, storeId, media.id);
    if (!snapshot.enabled) {
      return { importedCount: 0, failedHeldCount: 0, skippedCount: 0 };
    }
    observedVersion = snapshot.version;
  }

  const candidates = await db
    .prepare(`SELECT h.inbound_email_id, h.sync_event_id, e.r2_key, ev.payload_json
      FROM rt_held_reservation_emails h
      JOIN rt_inbound_emails e ON e.id = h.inbound_email_id
      JOIN rt_sync_events ev ON ev.id = h.sync_event_id
      WHERE h.store_id = ? AND h.media_id = ?
        AND (h.state = 'held' OR (h.state = 'processing' AND h.claim_expires_at IS NOT NULL AND datetime(h.claim_expires_at) <= datetime(?)))
        AND datetime(h.expires_at) > datetime(?)
        AND e.r2_key <> '' AND e.status <> 'raw_deleted'
      ORDER BY datetime(e.received_at) ASC, h.rowid ASC`)
    .bind(storeId, media.id, nowIso, nowIso)
    .all<CandidateHeldRow>();

  let importedCount = 0;
  let failedHeldCount = 0;
  let skippedCount = 0;

  for (const row of candidates.results) {
    const claimToken = crypto.randomUUID();
    const claimed = await db
      .prepare(`UPDATE rt_held_reservation_emails
        SET state = 'processing', claim_token = ?, claim_expires_at = ?, updated_at = datetime('now')
        WHERE inbound_email_id = ?
          AND store_id = ? AND media_id = ?
          AND (state = 'held' OR (state = 'processing' AND claim_expires_at IS NOT NULL AND datetime(claim_expires_at) <= datetime(?)))
          AND datetime(expires_at) > datetime(?)
          AND EXISTS (
            SELECT 1 FROM rt_inbound_emails e
            WHERE e.id = rt_held_reservation_emails.inbound_email_id AND e.r2_key <> '' AND e.status <> 'raw_deleted'
          )
          AND ${IMPORT_SETTING_UNCHANGED_SQL}`)
      .bind(
        claimToken,
        leaseExpiresIso,
        row.inbound_email_id,
        storeId,
        media.id,
        nowIso,
        nowIso,
        ...importSettingUnchangedParams(storeId, media.id, observedVersion),
      )
      .run();

    if (!claimed.meta.changes) {
      skippedCount += 1;
      continue;
    }

    let fallbackSubject = '';
    let fallbackDate: string | null = null;
    try {
      const payload = JSON.parse(row.payload_json) as { subject?: unknown; dateHeader?: unknown };
      if (typeof payload.subject === 'string') fallbackSubject = payload.subject;
      if (typeof payload.dateHeader === 'string') fallbackDate = payload.dateHeader;
    } catch {
      // payload_json が最小構成でも R2 原文のヘッダから復元する。
    }

    const result = await processStoredRestaurantEmail(
      {
        env,
        storeId,
        inboundEmailId: row.inbound_email_id,
        eventId: row.sync_event_id,
        objectKey: row.r2_key,
        media,
        fallbackSubject,
        fallbackDate,
      },
      { mode: 'resume', observedVersion, claimToken, now: options.now },
    );

    if (result.outcome === 'processed' || result.outcome === 'quarantined') {
      importedCount += result.outcome === 'processed' ? 1 : 0;
    } else if (result.outcome === 'retry_later') {
      failedHeldCount += 1;
    } else {
      skippedCount += 1;
    }
  }

  return { importedCount, failedHeldCount, skippedCount };
}

export async function saveStoreMediaEmailImportSetting(input: {
  env: Env['Bindings'];
  storeId: string;
  mediaCode: string;
  enabled: boolean;
  expectedVersion: number;
  heldAction?: HeldEmailResumeAction;
  actorId: string;
  now?: Date;
}): Promise<
  | { ok: false; status: 400 | 409; code?: string; error: string }
  | {
      ok: true;
      data: StoreMediaEmailImportState & {
        storeId: string;
        code: string;
        importedCount: number;
        archivedCount: number;
        failedHeldCount: number;
      };
    }
> {
  const db = dbFor(input.env, input.storeId);
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const media = await db
    .prepare(`SELECT id, code, name, parser_key, is_active, accepts_reservations FROM rt_media m WHERE code = ? AND (m.tenant_id IS NULL OR m.tenant_id=(SELECT COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001') FROM rt_stores s JOIN rt_organizations o ON o.id=s.organization_id WHERE s.id=?)) ORDER BY m.tenant_id DESC LIMIT 1`)
    .bind(input.mediaCode,input.storeId)
    .first<RestaurantMediaRow & { is_active: number; accepts_reservations: number }>();

  if (!media || !isReservationEmailMedia(media)) {
    return { ok: false, status: 400, error: '予約メールの対象の媒体ではありません' };
  }
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
    return { ok: false, status: 400, error: '読み込んだ版を確認してください' };
  }
  if (input.enabled && input.heldAction !== 'import' && input.heldAction !== 'archive') {
    return { ok: false, status: 400, error: '保留中のメールの扱いを選んでください' };
  }

  const keepCurrentVersionOnRetry = input.enabled && input.heldAction === 'import' ? 1 : 0;
  const statements: D1PreparedStatement[] = [
    db
      .prepare(`INSERT INTO rt_store_media_email_settings (store_id, media_id, enabled, version, updated_by, updated_at)
        SELECT ?, ?, ?, 1, ?, datetime('now')
        WHERE ? = 0 OR EXISTS (SELECT 1 FROM rt_store_media_email_settings WHERE store_id = ? AND media_id = ?)
        ON CONFLICT(store_id, media_id) DO UPDATE SET
          enabled = excluded.enabled,
          version = CASE WHEN rt_store_media_email_settings.enabled = 1 AND excluded.enabled = 1 AND ? = 1
            THEN rt_store_media_email_settings.version ELSE rt_store_media_email_settings.version + 1 END,
          updated_by = excluded.updated_by,
          updated_at = datetime('now')
        WHERE rt_store_media_email_settings.version = ?`)
      .bind(
        input.storeId,
        media.id,
        input.enabled ? 1 : 0,
        input.actorId,
        input.expectedVersion,
        input.storeId,
        media.id,
        keepCurrentVersionOnRetry,
        input.expectedVersion,
      ),
    db.prepare("SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'SETTING_VERSION_CONFLICT' END)"),
  ];

  let archiveStatementIndex: number | null = null;
  if (!input.enabled) {
    statements.push(
      db
        .prepare(`UPDATE rt_held_reservation_emails
          SET state = 'held', claim_token = NULL, claim_expires_at = NULL, updated_at = datetime('now')
          WHERE store_id = ? AND media_id = ? AND state = 'processing'`)
        .bind(input.storeId, media.id),
    );
  } else if (input.heldAction === 'archive') {
    archiveStatementIndex = statements.length;
    statements.push(
      db
        .prepare(`UPDATE rt_held_reservation_emails
          SET state = 'archived', claim_token = NULL, claim_expires_at = NULL, updated_at = datetime('now')
          WHERE store_id = ? AND media_id = ?
            AND state IN ('held', 'processing')
            AND datetime(expires_at) > datetime(?)`)
        .bind(input.storeId, media.id, nowIso),
      db
        .prepare(`UPDATE rt_held_reservation_emails
          SET state = 'held', claim_token = NULL, claim_expires_at = NULL, updated_at = datetime('now')
          WHERE store_id = ? AND media_id = ?
            AND state = 'processing'
            AND datetime(expires_at) <= datetime(?)`)
        .bind(input.storeId, media.id, nowIso),
    );
  } else {
    statements.push(
      db
        .prepare(`UPDATE rt_held_reservation_emails
          SET state = 'held', claim_token = NULL, claim_expires_at = NULL, updated_at = datetime('now')
          WHERE store_id = ? AND media_id = ?
            AND state = 'processing'
            AND EXISTS (
              SELECT 1 FROM rt_store_media_email_settings
              WHERE store_id = ? AND media_id = ? AND version = ?
            )`)
        .bind(input.storeId, media.id, input.storeId, media.id, input.expectedVersion + 1),
    );
  }

  const settingSelectIndex = statements.length;
  statements.push(
    db
      .prepare('SELECT enabled, version FROM rt_store_media_email_settings WHERE store_id = ? AND media_id = ?')
      .bind(input.storeId, media.id),
  );

  let batchResults: D1Result[];
  try {
    batchResults = await db.batch(statements);
  } catch (error) {
    if (String(error).includes('malformed JSON')) {
      return { ok: false, status: 409, code: 'version_conflict', error: '設定が更新されました。読み直してください' };
    }
    const snapshot = await loadStoreMediaEmailImportSnapshot(db, input.storeId, media.id);
    if (snapshot.version !== input.expectedVersion) {
      return { ok: false, status: 409, code: 'version_conflict', error: '設定が更新されました。読み直してください' };
    }
    throw error;
  }

  if (!(batchResults[0]?.meta.changes ?? 0)) {
    return { ok: false, status: 409, code: 'version_conflict', error: '設定が更新されました。読み直してください' };
  }

  const settingRows = (batchResults[settingSelectIndex] as D1Result<{ enabled: number; version: number }>).results ?? [];
  const newVersion = settingRows[0]?.version ?? input.expectedVersion + 1;

  let importedCount = 0;
  let archivedCount = archiveStatementIndex !== null ? (batchResults[archiveStatementIndex]?.meta.changes ?? 0) : 0;
  let failedHeldCount = 0;

  if (input.enabled && input.heldAction === 'import') {
    const drained = await drainHeldReservationEmails(input.env, input.storeId, media, {
      now,
      observedVersion: newVersion,
    });
    importedCount = drained.importedCount;
    failedHeldCount = drained.failedHeldCount;
  }

  const states = await loadStoreMediaEmailImportStates(db, input.storeId, now);
  const currentState = states.get(media.id)!;
  return {
    ok: true,
    data: {
      storeId: input.storeId,
      code: media.code,
      ...currentState,
      importedCount,
      archivedCount,
      failedHeldCount,
    },
  };
}
