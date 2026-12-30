import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import { salonChartAuditStatement } from '@line-crm/db';
import type { Env } from '../../worker-env.js';

export const SALON_CHART_SWEEP_STATE_KEY = 'private/salon-chart-sweep/state.json';
const SALON_CHART_SWEEP_PREFIX = 'private/salon-charts/';
const ONE_DAY_MS = 86_400_000;
const RECENT_SWEEP_DAYS = 8;
const DEFAULT_CLAIM_LIMIT = 50;
const DEFAULT_DELETE_LIMIT = 100;
const DEFAULT_ARCHIVE_FINALIZE_LIMIT = 50;
const DEFAULT_SWEEP_MAX_KEYS = 20_000;
const DEFAULT_SWEEP_PAGE_SIZE = 1_000;
const DEFAULT_SWEEP_DB_BATCH_SIZE = 50;
const SLOW_SWEEP_CYCLE_WARN_DAYS = 30;

export type SalonChartR2SweepMode = 'count_only' | 'delete';

export interface SalonChartR2SweepState {
  lastKey: string | null;
  cycleEndPrefix: string;
  updatedAt: string;
  mode: SalonChartR2SweepMode;
}

export interface SalonChartPhotoCleanupResult {
  claimed: number;
  purged: number;
  finalizedCharts: number;
}

export interface SalonChartR2SweepResult {
  mode: SalonChartR2SweepMode;
  skipped: boolean;
  inspected: number;
  orphansFound: number;
  deleted: number;
  cycleCompleted: boolean;
  cycleDays: number | null;
}

async function deleteKeysFromR2(
  store: Pick<R2Bucket, 'delete'>,
  keys: readonly string[],
): Promise<void> {
  if (keys.length === 0) return;
  if (keys.length === 1) {
    await store.delete(keys[0]!);
    return;
  }
  for (let offset = 0; offset < keys.length; offset += 1000) {
    const chunk = keys.slice(offset, offset + 1000);
    await store.delete(chunk.length === 1 ? chunk[0]! : [...chunk]);
  }
}

/** 外部検査や再検査で隔離された写真を即時に deleting へ遷移させ、R2 実体を消去する。 */
export async function purgeUnsafeSalonChartPhotos(
  db: D1Database,
  store: Pick<R2Bucket, 'delete'>,
  scanId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const nowIso = now.toISOString();
  try {
    await db.prepare(
      `UPDATE salon_visit_chart_photos
          SET purge_status = 'deleting',
              upload_expires_at = NULL,
              delete_claimed_at = COALESCE(delete_claimed_at, ?1),
              deletion_reason = COALESCE(deletion_reason, 'unsafe')
        WHERE scan_id = ?2
          AND (
            purge_status = 'active'
            OR (purge_status = 'uploading' AND julianday(upload_expires_at) <= julianday(?1))
          )`,
    ).bind(nowIso, scanId).run();

    const deleting = await db.prepare(
      `SELECT id, r2_key
         FROM salon_visit_chart_photos
        WHERE scan_id = ?1
          AND purge_status = 'deleting'`,
    ).bind(scanId).all<{ id: string; r2_key: string }>();

    const rows = deleting.results ?? [];
    if (rows.length > 0) {
      await deleteKeysFromR2(store, rows.map((row) => row.r2_key));
      await db.prepare(
        `UPDATE salon_visit_chart_photos
            SET purge_status = 'purged',
                upload_expires_at = NULL,
                deleted_at = COALESCE(deleted_at, ?1)
          WHERE id IN (SELECT value FROM json_each(?2))
            AND purge_status = 'deleting'`,
      ).bind(nowIso, JSON.stringify(rows.map((row) => row.id))).run();
    }

    const remaining = await db.prepare(
      `SELECT 1
         FROM salon_visit_chart_photos
        WHERE scan_id = ?1
          AND purge_status <> 'purged'
        LIMIT 1`,
    ).bind(scanId).first();
    return !remaining;
  } catch {
    logger.error('salon_chart_photo.unsafe_delete_failed');
    return false;
  }
}

interface ArchivingChartRow {
  id: string;
  line_account_id: string;
  friend_id: string;
  booking_id: string | null;
  visibility_scope: string;
  staff_id: string | null;
  archived_by_staff_id: string | null;
  updated_by_staff_id: string | null;
  current_account_id: string | null;
  tenant_id: string | null;
  photo_count: number;
}

/**
 * 写真の R2 実体消去が終わった archiving カルテを一度だけ archived に確定する。
 * 手動 DELETE の直後完了と定期掃除の再開で同じ確定処理と単一監査関数を共用する。
 */
export async function finalizeArchivingSalonChart(
  db: D1Database,
  chartId: string,
  nowIso: string,
  executedBy: 'request' | 'system:cron',
): Promise<boolean> {
  const row = await db.prepare(
    `SELECT
       c.id,
       c.line_account_id,
       c.friend_id,
       c.booking_id,
       c.visibility_scope,
       c.staff_id,
       c.archived_by_staff_id,
       c.updated_by_staff_id,
       f.line_account_id AS current_account_id,
       la.tenant_id AS tenant_id,
       (SELECT COUNT(*) FROM salon_visit_chart_photos p WHERE p.chart_id = c.id) AS photo_count
      FROM salon_visit_charts c
      LEFT JOIN friends f ON f.id = c.friend_id
      LEFT JOIN line_accounts la ON la.id = COALESCE(f.line_account_id, c.line_account_id)
     WHERE c.id = ?1
       AND c.lifecycle_status = 'archiving'`,
  ).bind(chartId).first<ArchivingChartRow>();
  if (!row) return false;

  const actorPrincipalId = row.archived_by_staff_id ?? row.updated_by_staff_id ?? null;
  const auditAccountId = row.current_account_id ?? row.line_account_id;

  try {
    await db.batch([
      db.prepare(
        `UPDATE salon_visit_chart_photos
            SET purge_status = 'purged',
                upload_expires_at = NULL,
                deleted_at = COALESCE(deleted_at, ?1)
          WHERE chart_id = ?2
            AND line_account_id = ?3
            AND friend_id = ?4
            AND purge_status = 'deleting'`,
      ).bind(nowIso, row.id, row.line_account_id, row.friend_id),
      db.prepare(
        `UPDATE salon_visit_charts
            SET lifecycle_status = 'archived',
                archived_at = ?1,
                archived_by_staff_id = COALESCE(archived_by_staff_id, updated_by_staff_id),
                updated_at = ?1
          WHERE id = ?2
            AND line_account_id = ?3
            AND friend_id = ?4
            AND lifecycle_status = 'archiving'
            AND NOT EXISTS (
              SELECT 1 FROM salon_visit_chart_photos p
               WHERE p.chart_id = ?2 AND p.purge_status <> 'purged'
            )
            AND NOT EXISTS (
              SELECT 1 FROM operation_audit oa
               WHERE oa.target_kind = 'customer_deletion'
                 AND oa.action <> 'deleted'
                 AND (oa.id = 'customer-delete:friend_data:' || ?4 OR oa.friend_id = ?4)
            )`,
      ).bind(nowIso, row.id, row.line_account_id, row.friend_id),
      db.prepare("SELECT json(CASE WHEN changes() = 1 THEN '{}' ELSE 'ARCHIVE_ALREADY_FINALIZED' END)"),
      salonChartAuditStatement(db, {
        tenantId: row.tenant_id ?? DEFAULT_TENANT_ID,
        lineAccountId: auditAccountId,
        category: 'business',
        actorPrincipalId,
        actorRole: executedBy === 'system:cron' ? 'system' : null,
        action: 'salon_chart.archive',
        targetKind: 'salon_visit_chart',
        targetId: row.id,
        result: 'success',
        friendId: row.friend_id,
        before: {
          visibilityScope: row.visibility_scope,
          staffId: row.staff_id,
          photoCount: Number(row.photo_count ?? 0),
        },
        after: {
          friendId: row.friend_id,
          chartId: row.id,
          bookingId: row.booking_id,
          lifecycleStatus: 'archived',
          executedBy,
        },
        createdAt: nowIso,
      }),
    ]);
    return true;
  } catch (error) {
    if (/malformed JSON/i.test(String(error))) return false;
    throw error;
  }
}

/** 期限切れ予約・24時間未添付下書き・隔離写真・削除途中写真を回収し、保管中カルテを確定する。 */
export async function purgeSalonChartPhotos(
  db: D1Database,
  store: Pick<R2Bucket, 'delete'>,
  now: Date = new Date(),
  options: { claimLimit?: number; deleteLimit?: number; finalizeLimit?: number } = {},
): Promise<SalonChartPhotoCleanupResult> {
  const nowIso = now.toISOString();
  const abandonedCutoffIso = new Date(now.getTime() - ONE_DAY_MS).toISOString();
  const claimLimit = Math.max(1, Math.min(200, options.claimLimit ?? DEFAULT_CLAIM_LIMIT));
  const deleteLimit = Math.max(1, Math.min(200, options.deleteLimit ?? DEFAULT_DELETE_LIMIT));
  const finalizeLimit = Math.max(1, Math.min(100, options.finalizeLimit ?? DEFAULT_ARCHIVE_FINALIZE_LIMIT));

  // 1. 期限切れ uploading、2. 24時間超の未添付 active、3. 隔離/却下スキャン行を起点にした unsafe（添付済みも含み、有効リース中は除外）を
  // それぞれ専用の部分索引を使う独立した上限つき問い合わせに分け、確定添付済みの現役写真群を読まずに候補数に比例させる。
  const expiredUploadingClaim = await db.prepare(
    `UPDATE salon_visit_chart_photos
        SET purge_status = 'deleting',
            upload_expires_at = NULL,
            delete_claimed_at = ?1,
            deletion_reason = COALESCE(deletion_reason, 'upload_expired')
      WHERE id IN (
        SELECT p.id
          FROM salon_visit_chart_photos p
         WHERE p.purge_status = 'uploading'
           AND julianday(p.upload_expires_at) <= julianday(?1)
         ORDER BY p.upload_expires_at ASC, p.id ASC
         LIMIT ?2
      )`,
  ).bind(nowIso, claimLimit).run();

  const abandonedActiveClaim = await db.prepare(
    `UPDATE salon_visit_chart_photos
        SET purge_status = 'deleting',
            upload_expires_at = NULL,
            delete_claimed_at = ?1,
            deletion_reason = COALESCE(deletion_reason, 'abandoned')
      WHERE id IN (
        SELECT p.id
          FROM salon_visit_chart_photos p
         WHERE p.chart_id IS NULL
           AND p.purge_status = 'active'
           AND julianday(p.created_at) <= julianday(?2)
         ORDER BY p.created_at ASC, p.id ASC
         LIMIT ?3
      )`,
  ).bind(nowIso, abandonedCutoffIso, claimLimit).run();

  const unsafeScanClaim = await db.prepare(
    `UPDATE salon_visit_chart_photos
        SET purge_status = 'deleting',
            upload_expires_at = NULL,
            delete_claimed_at = ?1,
            deletion_reason = COALESCE(deletion_reason, 'unsafe')
      WHERE id IN (
        SELECT p.id
          FROM media_file_scans s
          JOIN salon_visit_chart_photos p ON p.scan_id = s.id
         WHERE s.subject_kind = 'generic_image'
           AND substr(s.subject_id, 1, 21) = 'private/salon-charts/'
           AND (
             s.status = 'quarantined'
             OR (s.status = 'rejected' AND s.reason_code IS NOT 'check_interrupted')
           )
           AND (
             p.purge_status = 'active'
             OR (p.purge_status = 'uploading' AND julianday(p.upload_expires_at) <= julianday(?1))
           )
         ORDER BY s.updated_at DESC, s.id ASC
         LIMIT ?2
      )`,
  ).bind(nowIso, claimLimit).run();

  const claimed = Number(expiredUploadingClaim.meta.changes ?? 0)
    + Number(abandonedActiveClaim.meta.changes ?? 0)
    + Number(unsafeScanClaim.meta.changes ?? 0);

  // 期限切れや放棄で回収対象に入った写真の pending 検査行を閉じ、他機能の検査キューを塞がないようにする。
  const orphanPendingCloseLimit = Math.max(deleteLimit, claimLimit * 2);
  await db.prepare(
    `UPDATE media_file_scans
        SET status = 'rejected',
            confirmation_revision = confirmation_revision + 1,
            reason_code = 'check_interrupted',
            reason_detail = '確認が途中で止まりました',
            scanned_at = ?1,
            next_retry_at = NULL,
            updated_at = ?1
      WHERE id IN (
        SELECT p.scan_id
          FROM salon_visit_chart_photos p
          JOIN media_file_scans s ON s.id = p.scan_id
         WHERE p.purge_status = 'deleting'
           AND p.deletion_reason IN ('upload_expired', 'abandoned')
           AND +s.status = 'pending'
         ORDER BY p.delete_claimed_at ASC, p.id ASC
         LIMIT ?2
      )
        AND +status = 'pending'`,
  ).bind(nowIso, orphanPendingCloseLimit).run();

  const deletingRows = await db.prepare(
    `SELECT id, r2_key
       FROM salon_visit_chart_photos
      WHERE purge_status = 'deleting'
      ORDER BY delete_claimed_at ASC, id ASC
      LIMIT ?1`,
  ).bind(deleteLimit).all<{ id: string; r2_key: string }>();
  const candidates = deletingRows.results ?? [];
  let purged = 0;

  if (candidates.length > 0) {
    try {
      await deleteKeysFromR2(store, candidates.map((row) => row.r2_key));
      const updated = await db.prepare(
        `UPDATE salon_visit_chart_photos
            SET purge_status = 'purged',
                upload_expires_at = NULL,
                deleted_at = COALESCE(deleted_at, ?1)
          WHERE id IN (SELECT value FROM json_each(?2))
            AND purge_status = 'deleting'`,
      ).bind(nowIso, JSON.stringify(candidates.map((row) => row.id))).run();
      purged = Number(updated.meta.changes ?? 0);
    } catch {
      logger.error('salon_chart_photo.cleanup_r2_delete_failed');
    }
  }

  const dueArchiving = await db.prepare(
    `SELECT c.id
       FROM salon_visit_charts c
      WHERE c.lifecycle_status = 'archiving'
        AND NOT EXISTS (
          SELECT 1 FROM salon_visit_chart_photos p
           WHERE p.chart_id = c.id AND p.purge_status <> 'purged'
        )
      ORDER BY c.updated_at ASC, c.id ASC
      LIMIT ?1`,
  ).bind(finalizeLimit).all<{ id: string }>();

  let finalizedCharts = 0;
  for (const row of dueArchiving.results ?? []) {
    if (await finalizeArchivingSalonChart(db, row.id, nowIso, 'system:cron')) {
      finalizedCharts += 1;
    }
  }

  return { claimed, purged, finalizedCharts };
}

/** R2 起点の孤児回収で実体削除が有効化されているかを判定する。既定は数えるだけ。 */
export function salonChartR2PurgeEnabled(
  env: Pick<Env['Bindings'], 'SALON_CHART_R2_PURGE_ENABLED'>,
): boolean {
  return env.SALON_CHART_R2_PURGE_ENABLED === 'true';
}

function formatUtcDate(date: Date): string {
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function parseSweepState(raw: string | null): SalonChartR2SweepState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const mode = parsed.mode;
    if (mode !== 'count_only' && mode !== 'delete') return null;
    const lastKey = parsed.lastKey;
    if (lastKey !== null && (typeof lastKey !== 'string' || !lastKey.startsWith(SALON_CHART_SWEEP_PREFIX))) {
      return null;
    }
    const cycleEndPrefix = parsed.cycleEndPrefix;
    if (
      typeof cycleEndPrefix !== 'string'
      || !/^private\/salon-charts\/\d{4}-\d{2}-\d{2}\/$/.test(cycleEndPrefix)
    ) {
      return null;
    }
    const updatedAt = parsed.updatedAt;
    if (typeof updatedAt !== 'string' || Number.isNaN(Date.parse(updatedAt))) return null;
    return { lastKey, cycleEndPrefix, updatedAt, mode };
  } catch {
    return null;
  }
}

async function readSweepState(store: Pick<R2Bucket, 'get'>): Promise<SalonChartR2SweepState | null> {
  const object = await store.get(SALON_CHART_SWEEP_STATE_KEY);
  if (!object) return null;
  const text = typeof object.text === 'function'
    ? await object.text()
    : new TextDecoder().decode(await object.arrayBuffer());
  return parseSweepState(text);
}

async function writeSweepState(
  store: Pick<R2Bucket, 'put'>,
  state: SalonChartR2SweepState,
): Promise<void> {
  await store.put(SALON_CHART_SWEEP_STATE_KEY, JSON.stringify(state), {
    httpMetadata: { contentType: 'application/json' },
  });
}

async function queryLiveSalonPhotoKeys(
  db: D1Database,
  keys: readonly string[],
  batchSize: number,
): Promise<Set<string>> {
  const live = new Set<string>();
  for (let offset = 0; offset < keys.length; offset += batchSize) {
    const chunk = keys.slice(offset, offset + batchSize);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = await db.prepare(
      `SELECT r2_key
         FROM salon_visit_chart_photos
        WHERE purge_status IN ('uploading', 'active', 'deleting')
          AND r2_key IN (${placeholders})`,
    ).bind(...chunk).all<{ r2_key: string }>();
    for (const row of rows.results ?? []) {
      live.add(row.r2_key);
    }
  }
  return live;
}

/**
 * R2 起点の孤児写真回収。
 * (ア) 接頭辞全体を先頭から終点日付まで順番に歩いて取り残しゼロを保証し、
 * (イ) 直近8日分を毎日走査して遅れて完了した書込みを早期に検出する。
 * ログには件数と周回日数のみを出力し、キー・店舗・友だち識別子は一切出さない。
 */
export async function sweepOrphanSalonChartPhotosFromR2(
  env: Pick<Env['Bindings'], 'DB' | 'IMAGES' | 'SALON_CHART_R2_PURGE_ENABLED'>,
  options: {
    now?: Date;
    dailyGate?: boolean;
    maxKeysPerRun?: number;
    recentMaxKeysPerRun?: number;
    pageSize?: number;
    dbBatchSize?: number;
  } = {},
): Promise<SalonChartR2SweepResult> {
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const todayUtc = formatUtcDate(now);
  const todayEndPrefix = `${SALON_CHART_SWEEP_PREFIX}${todayUtc}/`;
  const mode: SalonChartR2SweepMode = salonChartR2PurgeEnabled(env) ? 'delete' : 'count_only';

  const maxKeysPerRun = Math.max(0, options.maxKeysPerRun ?? DEFAULT_SWEEP_MAX_KEYS);
  const recentMaxKeysPerRun = Math.max(0, options.recentMaxKeysPerRun ?? DEFAULT_SWEEP_MAX_KEYS);
  const pageSize = Math.max(1, Math.min(1000, options.pageSize ?? DEFAULT_SWEEP_PAGE_SIZE));
  const dbBatchSize = Math.max(1, Math.min(50, options.dbBatchSize ?? DEFAULT_SWEEP_DB_BATCH_SIZE));

  let inspected = 0;
  const seenOrphans = new Set<string>();
  const deletedKeys = new Set<string>();
  let cycleCompleted = false;
  let cycleDays: number | null = null;

  const inspectAndSweepObjects = async (objects: readonly R2Object[]): Promise<void> => {
    inspected += objects.length;
    const agedKeys = objects
      .filter((obj) => (
        obj.key.startsWith(SALON_CHART_SWEEP_PREFIX)
        && !deletedKeys.has(obj.key)
        && nowMs - obj.uploaded.getTime() >= ONE_DAY_MS
      ))
      .map((obj) => obj.key);
    if (agedKeys.length === 0) return;

    const liveKeys = await queryLiveSalonPhotoKeys(env.DB, agedKeys, dbBatchSize);
    const orphans = agedKeys.filter((key) => !liveKeys.has(key));
    for (const key of orphans) {
      seenOrphans.add(key);
    }
    if (mode === 'delete' && orphans.length > 0) {
      await deleteKeysFromR2(env.IMAGES, orphans);
      for (const key of orphans) {
        deletedKeys.add(key);
      }
    }
  };

  try {
    const prior = await readSweepState(env.IMAGES);
    if (
      options.dailyGate
      && prior
      && prior.mode === mode
      && formatUtcDate(new Date(Date.parse(prior.updatedAt))) === todayUtc
    ) {
      return {
        mode,
        skipped: true,
        inspected: 0,
        orphansFound: 0,
        deleted: 0,
        cycleCompleted: false,
        cycleDays: null,
      };
    }

    // 状態が無い・壊れている・数えるだけから消す動きへ切り替わった初回は先頭から歩き直す。
    const reusable = prior && prior.mode === mode ? prior : null;
    let startAfter: string | null = reusable ? reusable.lastKey : null;
    let cycleEndPrefix: string = reusable && reusable.lastKey !== null
      ? reusable.cycleEndPrefix
      : todayEndPrefix;
    let startedAtBeginning = startAfter === null;
    let wrappedOnce = false;
    let remainingSequential = maxKeysPerRun;
    let cursor: string | undefined;

    const pageLimit = Math.min(pageSize, Math.max(1, maxKeysPerRun));
    while (remainingSequential > 0) {
      const listed = await env.IMAGES.list(
        cursor !== undefined
          ? { prefix: SALON_CHART_SWEEP_PREFIX, cursor, limit: pageLimit }
          : {
              prefix: SALON_CHART_SWEEP_PREFIX,
              ...(startAfter !== null ? { startAfter } : {}),
              limit: pageLimit,
            },
      );
      const rawObjects = listed.objects.slice(0, remainingSequential);
      const reachedEndPrefix = rawObjects.some((obj) => obj.key >= cycleEndPrefix);
      const withinCycle = rawObjects.filter((obj) => obj.key < cycleEndPrefix);

      if (withinCycle.length > 0) {
        await inspectAndSweepObjects(withinCycle);
        remainingSequential -= withinCycle.length;
      }

      const exhaustedBucket = !listed.truncated || rawObjects.length === 0;
      if (reachedEndPrefix || exhaustedBucket) {
        const cycleStartDate = cycleEndPrefix.slice(SALON_CHART_SWEEP_PREFIX.length, -1);
        const startMs = Date.parse(`${cycleStartDate}T00:00:00.000Z`);
        const todayMs = Date.parse(`${todayUtc}T00:00:00.000Z`);
        const elapsedDays = Number.isFinite(startMs) && Number.isFinite(todayMs)
          ? Math.max(0, Math.round((todayMs - startMs) / ONE_DAY_MS))
          : 0;
        cycleCompleted = true;
        cycleDays = elapsedDays;
        logger.info('salon_chart_photo.r2_sweep_cycle_days', { count: elapsedDays });
        if (elapsedDays > SLOW_SWEEP_CYCLE_WARN_DAYS) {
          logger.warn('salon_chart_photo.r2_sweep_cycle_slow', { count: elapsedDays });
        }

        await writeSweepState(env.IMAGES, {
          lastKey: null,
          cycleEndPrefix: todayEndPrefix,
          updatedAt: nowIso,
          mode,
        });

        if (!startedAtBeginning && !wrappedOnce && remainingSequential > 0) {
          wrappedOnce = true;
          startedAtBeginning = true;
          startAfter = null;
          cursor = undefined;
          cycleEndPrefix = todayEndPrefix;
          continue;
        }
        break;
      }

      const pageLastKey = withinCycle[withinCycle.length - 1]!.key;
      await writeSweepState(env.IMAGES, {
        lastKey: pageLastKey,
        cycleEndPrefix,
        updatedAt: nowIso,
        mode,
      });

      if (remainingSequential <= 0) break;
      if (listed.truncated && listed.cursor && rawObjects.length === listed.objects.length) {
        cursor = listed.cursor;
      } else {
        startAfter = pageLastKey;
        cursor = undefined;
      }
    }

    // (イ) 直近8日分を古い日付から順に走査し、完了後に遅れて現れた孤児を早期に回収する。
    let remainingRecent = recentMaxKeysPerRun;
    const recentPageLimit = Math.min(pageSize, Math.max(1, recentMaxKeysPerRun));
    for (let dayOffset = RECENT_SWEEP_DAYS - 1; dayOffset >= 0 && remainingRecent > 0; dayOffset -= 1) {
      const dateUtc = formatUtcDate(new Date(nowMs - dayOffset * ONE_DAY_MS));
      const dayPrefix = `${SALON_CHART_SWEEP_PREFIX}${dateUtc}/`;
      let dayCursor: string | undefined;
      while (remainingRecent > 0) {
        const listed = await env.IMAGES.list(
          dayCursor !== undefined
            ? { prefix: dayPrefix, cursor: dayCursor, limit: recentPageLimit }
            : { prefix: dayPrefix, limit: recentPageLimit },
        );
        const dayObjects = listed.objects.slice(0, remainingRecent);
        if (dayObjects.length > 0) {
          await inspectAndSweepObjects(dayObjects);
          remainingRecent -= dayObjects.length;
        }
        if (!listed.truncated || !listed.cursor || dayObjects.length === 0 || dayObjects.length < listed.objects.length) {
          break;
        }
        dayCursor = listed.cursor;
      }
    }

    const orphansFound = seenOrphans.size;
    const deleted = deletedKeys.size;
    if (mode === 'delete') {
      logger.info('salon_chart_photo.r2_sweep_deleted', { count: deleted });
    } else {
      logger.info('salon_chart_photo.r2_sweep_count_only', { count: orphansFound });
    }

    return {
      mode,
      skipped: false,
      inspected,
      orphansFound,
      deleted,
      cycleCompleted,
      cycleDays,
    };
  } catch (error) {
    logger.error('salon_chart_photo.r2_sweep_failed');
    throw error;
  }
}
