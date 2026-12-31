import { logger } from '@line-crm/shared/server';
import {
  SALON_VISIT_CHART_CREATE_ACTION,
  tenantDueForPurgeParams,
  toJstString,
} from '@line-crm/db';
import type { Context } from 'hono';
import { inputError } from '../../lib/input-errors.js';
import { customerDeletionPending } from '../../services/customer-data-deletion.js';
import type { Env } from '../../worker-env.js';
import { writeSalonChartRequestAudit } from './salon-chart-photo-access.js';
import { finalizeArchivingSalonChart } from './salon-chart-photo-cleanup.js';
import {
  canArchiveSalonCharts,
  guardAuthorizedStoreBeforeRespond,
  hydrateSalonChartDetail,
  liveFriendAndTenantWhereSql,
  loadSalonChartRowById,
  readSalonScopeJsonPayload,
  resolveSalonFriendScope,
  verifyFriendInAuthorizedStore,
} from './salon-chart-shared.js';

const ONE_DAY_MS = 86_400_000;
const DEFAULT_RECEIPT_PURGE_LIMIT = 200;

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

function parseDeleteExpectedVersion(
  c: Context<Env>,
  body: Record<string, unknown>,
): { ok: true; value: number } | { ok: false; response: Response } {
  const fromBody = body.expectedVersion;
  const rawQuery = c.req.query('expectedVersion')?.trim();
  let parsedQuery: number | undefined;
  if (rawQuery !== undefined && rawQuery !== '') {
    if (!/^\d+$/.test(rawQuery)) {
      return {
        ok: false,
        response: inputError(
          c,
          {
            success: false,
            code: 'missing_lock_version',
            error: '読み込んだ版の番号を指定してください',
            fields: { expectedVersion: '読み込んだ版の番号を指定してください' },
          },
          422,
        ),
      };
    }
    parsedQuery = Number(rawQuery);
  }

  if (fromBody !== undefined && parsedQuery !== undefined && fromBody !== parsedQuery) {
    return {
      ok: false,
      response: inputError(
        c,
        {
          success: false,
          code: 'missing_lock_version',
          error: '版の番号の指定が一致していません',
          fields: { expectedVersion: '版の番号の指定が一致していません' },
        },
        422,
      ),
    };
  }

  const candidate = fromBody !== undefined ? fromBody : parsedQuery;
  if (typeof candidate !== 'number' || !Number.isSafeInteger(candidate) || candidate < 1) {
    return {
      ok: false,
      response: inputError(
        c,
        {
          success: false,
          code: 'missing_lock_version',
          error: '読み込んだ版の番号を指定してください',
          fields: { expectedVersion: '読み込んだ版の番号を指定してください' },
        },
        422,
      ),
    };
  }
  return { ok: true, value: candidate };
}

/**
 * 誤記カルテを論理保管する。
 * R2 写真削除の前に版付きで archiving と操作主体を確定し、R2 消去後に一度だけ archived へ確定させる。
 */
export async function archiveFriendSalonChart(c: Context<Env>): Promise<Response> {
  c.set('auditRecorded', true);
  const db = c.env.DB;
  const staff = c.get('staff');
  const chartId = (c.req.param('chartId') ?? '').trim();

  const payloadResult = await readSalonScopeJsonPayload(c);
  if (!payloadResult.ok) return payloadResult.response;
  const { body, rawJsonText } = payloadResult.value;

  const scopeResult = await resolveSalonFriendScope(c, {
    body,
    rawJsonText,
    previousStoreError: '引き継ぎ前の店舗の指定ではカルテを保管できません',
  });
  if (!scopeResult.ok) return scopeResult.response;
  const { friendId, currentAccountId } = scopeResult.scope;

  if (!chartId) {
    return c.json({ success: false, error: 'カルテが見つかりません' }, 404);
  }

  if (!staff || !canArchiveSalonCharts(staff)) {
    const preDenyGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (preDenyGuard) return preDenyGuard;
    await writeSalonChartRequestAudit(c, {
      lineAccountId: currentAccountId,
      action: 'salon_chart.archive',
      targetKind: 'salon_visit_chart',
      targetId: chartId,
      result: 'denied',
      friendId,
      after: { friendId, chartId },
    });
    if (await verifyFriendInAuthorizedStore(db, friendId, currentAccountId) === 'moved') {
      return c.json({ success: false, error: '友だちが見つかりません' }, 404);
    }
    const message = staff?.readOnly || staff?.hqRole === 'viewer'
      ? '閲覧のみの権限では変更操作を実行できません'
      : 'カルテの保管にはオーナーまたは管理者の権限が必要です';
    return c.json({ success: false, error: message }, 403);
  }

  if (await customerDeletionPending(db, friendId)) {
    return c.json({
      success: false,
      code: 'friend_deleting',
      error: 'この友だちのデータは削除中です',
    }, 409);
  }

  const parsedVersion = parseDeleteExpectedVersion(c, body);
  if (!parsedVersion.ok) return parsedVersion.response;
  const expectedVersion = parsedVersion.value;

  const existing = await loadSalonChartRowById(db, friendId, chartId, currentAccountId);
  if (!existing) {
    const missingGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (missingGuard) return missingGuard;
    return c.json({ success: false, error: 'カルテが見つかりません' }, 404);
  }

  if (existing.lifecycle_status === 'archived') {
    const replayGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (replayGuard) return replayGuard;
    return c.json({
      success: true,
      data: {
        chartId: existing.id,
        lifecycleStatus: 'archived',
        replayed: true,
      },
    });
  }

  const now = new Date();
  const nowJst = toJstString(now);
  const nowUtcIso = now.toISOString();
  const [purgeNow, purgeCutoff, retentionCutoff] = tenantDueForPurgeParams(nowUtcIso);
  const actorStaffMemberId = staff.id === 'env-owner' ? null : staff.id;

  const respondArchiveConflict = async (): Promise<Response | null> => {
    const preConflictGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (preConflictGuard) return preConflictGuard;

    const latestChart = await loadSalonChartRowById(db, friendId, chartId, currentAccountId);
    if (!latestChart) {
      const missingGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
      if (missingGuard) return missingGuard;
      return c.json({ success: false, error: 'カルテが見つかりません' }, 404);
    }
    if (latestChart.lifecycle_status === 'archived') {
      const replayGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
      if (replayGuard) return replayGuard;
      return c.json({
        success: true,
        data: {
          chartId: latestChart.id,
          lifecycleStatus: 'archived',
          replayed: true,
        },
      });
    }
    if (latestChart.lifecycle_status === 'archiving') {
      return null;
    }
    const currentChart = await hydrateSalonChartDetail(
      db,
      latestChart,
      currentAccountId,
      staff,
      { canEditChart: latestChart.line_account_id === currentAccountId },
    );
    const afterReadGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (afterReadGuard) return afterReadGuard;

    return c.json({
      success: false,
      code: 'version_conflict',
      error: 'ほかの担当者が先にこのカルテを保存しました。最新の内容を確認してください',
      currentChart,
      data: {
        currentChart,
        updatedAt: currentChart.updatedAt,
      },
    }, 409);
  };

  if (existing.lifecycle_status === 'active') {
    if (Number(existing.lock_version) !== expectedVersion) {
      const conflictRes = await respondArchiveConflict();
      if (conflictRes) return conflictRes;
    } else {
      try {
        await db.batch([
          db.prepare(
            `UPDATE salon_visit_charts
                SET lifecycle_status = 'archiving',
                    lock_version = lock_version + 1,
                    archived_by_staff_id = ?1,
                    updated_by_staff_id = ?1,
                    updated_at = ?2
              WHERE id = ?3
                AND line_account_id = ?4
                AND friend_id = ?5
                AND lifecycle_status = 'active'
                AND lock_version = ?6
                AND ${liveFriendAndTenantWhereSql('?5', '?7', '?8', '?9', '?10')}`,
          ).bind(
            actorStaffMemberId,
            nowJst,
            existing.id,
            existing.line_account_id,
            friendId,
            expectedVersion,
            currentAccountId,
            purgeNow,
            purgeCutoff,
            retentionCutoff,
          ),
          db.prepare("SELECT json(CASE WHEN changes() = 1 THEN '{}' ELSE 'ARCHIVE_CONFLICT' END)"),
          db.prepare(
            `UPDATE salon_visit_chart_photos
                SET purge_status = 'deleting',
                    upload_expires_at = NULL,
                    delete_claimed_at = COALESCE(delete_claimed_at, ?1),
                    deletion_reason = COALESCE(deletion_reason, 'chart_archived')
              WHERE chart_id = ?2
                AND line_account_id = ?3
                AND friend_id = ?4
                AND purge_status = 'active'`,
          ).bind(nowUtcIso, existing.id, existing.line_account_id, friendId),
        ]);
      } catch (error) {
        if (/malformed JSON/i.test(String(error))) {
          const conflictRes = await respondArchiveConflict();
          if (conflictRes) return conflictRes;
        } else {
          throw error;
        }
      }
    }
  }

  // 第2段階: 対象カルテの deleting 写真を冪等に R2 から削除する。
  const deletingPhotos = await db.prepare(
    `SELECT id, r2_key
       FROM salon_visit_chart_photos
      WHERE chart_id = ?1
        AND purge_status = 'deleting'`,
  ).bind(existing.id).all<{ id: string; r2_key: string }>();

  const photoRows = deletingPhotos.results ?? [];
  if (photoRows.length > 0) {
    try {
      await deleteKeysFromR2(c.env.IMAGES, photoRows.map((p) => p.r2_key));
    } catch {
      logger.error('salon_chart.archive_r2_delete_failed');
      return c.json({
        success: false,
        code: 'photo_storage_unavailable',
        error: '写真の削除を完了できませんでした。時間をおいてもう一度お試しください',
      }, 503);
    }
  }

  // 第3段階: 定期掃除と共通の確定処理で一度だけ archived へ移し、第1段階で保存した操作主体で監査を記録する。
  const finalizeJst = toJstString(new Date());
  const finalized = await finalizeArchivingSalonChart(db, existing.id, finalizeJst, 'request');
  if (finalized) {
    const afterFinalizeGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (afterFinalizeGuard) return afterFinalizeGuard;
    return c.json({
      success: true,
      data: {
        chartId: existing.id,
        lifecycleStatus: 'archived',
        replayed: false,
      },
    });
  }

  const afterFinalize = await loadSalonChartRowById(db, friendId, existing.id, currentAccountId);
  if (afterFinalize?.lifecycle_status === 'archived') {
    const replayGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (replayGuard) return replayGuard;
    return c.json({
      success: true,
      data: {
        chartId: existing.id,
        lifecycleStatus: 'archived',
        replayed: true,
      },
    });
  }
  const failGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
  if (failGuard) return failGuard;

  return c.json({
    success: false,
    code: 'photo_storage_unavailable',
    error: 'カルテの保管確定を完了できませんでした。時間をおいてもう一度お試しください',
  }, 503);
}

/** 24時間を過ぎたカルテ作成の冪等受領記録を副問い合わせの上限つきで掃除する。 */
export async function purgeExpiredSalonChartReceipts(
  db: D1Database,
  now: Date = new Date(),
  limit: number = DEFAULT_RECEIPT_PURGE_LIMIT,
): Promise<number> {
  const safeLimit = Math.max(1, Math.min(500, Math.trunc(limit)));
  const cutoffIso = new Date(now.getTime() - ONE_DAY_MS).toISOString();
  const res = await db.prepare(
    `DELETE FROM operation_request_receipts
      WHERE rowid IN (
        SELECT rowid
          FROM operation_request_receipts
         WHERE action = ?1
           AND julianday(created_at) <= julianday(?2)
         ORDER BY created_at ASC, rowid ASC
         LIMIT ?3
      )`,
  ).bind(SALON_VISIT_CHART_CREATE_ACTION, cutoffIso, safeLimit).run();
  return Number(res.meta.changes ?? 0);
}
