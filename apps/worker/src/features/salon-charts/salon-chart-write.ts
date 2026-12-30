import { logger } from '@line-crm/shared/server';
import {
  SALON_VISIT_CHART_CREATE_ACTION,
  auditDeviceFamily,
  maskAuditIp,
  salonChartAuditStatement,
  tenantDueForPurgeParams,
  toJstString,
} from '@line-crm/db';
import type { Context } from 'hono';
import { inputError } from '../../lib/input-errors.js';
import { sha256Hex } from '../../middleware/auth/credentials/auth.js';
import type { AuthenticatedStaff } from '../../middleware/auth/principal/auth.js';
import { canAccessAllLineAccounts } from '../../services/account-access.js';
import { customerDeletionPending } from '../../services/customer-data-deletion.js';
import { isValidIdempotencyKey } from '../../services/outbound-idempotency.js';
import type { Env } from '../../worker-env.js';
import {
  canBypassAssignedChartRestriction,
  canEditSalonCharts,
  isAssignedSalonChartStaffSelf,
  writeSalonChartRequestAudit,
} from './salon-chart-photo-access.js';
import {
  SALON_CHART_MAX_PHOTOS,
  friendInAuthorizedStoreWhereSql,
  guardAuthorizedStoreBeforeRespond,
  hydrateSalonChartDetail,
  isPreviousHandoverStore,
  liveFriendAndTenantWhereSql,
  loadSalonChartRowById,
  readSalonScopeJsonPayload,
  resolveSalonFriendScope,
  validateSalonChartWriteInput,
  verifyFriendInAuthorizedStore,
  type DbSalonChartRow,
} from './salon-chart-shared.js';
import type {
  NormalizedSalonChartPhotoInput,
  ValidatedSalonChartWriteInput,
} from './salon-chart-types.js';

const ONE_DAY_MS = 86_400_000;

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

async function canStaffReadOrEditChart(
  db: D1Database,
  staff: AuthenticatedStaff,
  chart: DbSalonChartRow,
  currentAccountId: string,
): Promise<boolean> {
  if (chart.visibility_scope === 'all_staff') return true;
  if (canBypassAssignedChartRestriction(staff)) return true;
  return (
    chart.line_account_id === currentAccountId
    && await isAssignedSalonChartStaffSelf(db, chart.staff_id, currentAccountId, staff.id, chart.friend_id)
  );
}

async function verifyWriteReferences(
  c: Context<Env>,
  db: D1Database,
  staff: AuthenticatedStaff,
  friendId: string,
  currentAccountId: string,
  tenantId: string,
  input: ValidatedSalonChartWriteInput,
  existingStaffId: string | null,
  existingBookingId: string | null,
): Promise<Response | null> {
  if (
    input.visibilityScope === 'assigned_and_managers'
    && !canBypassAssignedChartRestriction(staff)
  ) {
    const isSelf = input.staffId !== null
      && await isAssignedSalonChartStaffSelf(db, input.staffId, currentAccountId, staff.id, friendId);
    if (!isSelf) {
      const storeGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
      if (storeGuard) return storeGuard;
      const reason = '「担当スタッフとオーナー・管理者のみ」にする場合は、担当スタッフにご自身を選んでください';
      return inputError(
        c,
        {
          success: false,
          code: 'self_lockout_forbidden',
          error: reason,
          fields: { staffId: reason },
        },
        422,
      );
    }
  }

  if (input.staffId !== null && input.staffId !== existingStaffId) {
    const staffRow = await db.prepare(
      `SELECT id
         FROM staff
        WHERE id = ?1
          AND line_account_id = ?2
          AND deleted_at IS NULL
          AND is_active = 1
          AND ${friendInAuthorizedStoreWhereSql('?3', '?2')}`,
    ).bind(input.staffId, currentAccountId, friendId).first();
    if (!staffRow) {
      const storeGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
      if (storeGuard) return storeGuard;
      const reason = 'この店舗の有効な担当スタッフを選んでください';
      return inputError(
        c,
        {
          success: false,
          code: 'invalid_staff',
          error: reason,
          fields: { staffId: reason },
        },
        422,
      );
    }
  }

  if (input.bookingId !== null && input.bookingId !== existingBookingId) {
    const bookingRow = await db.prepare(
      `SELECT id, line_account_id, friend_id
         FROM bookings
        WHERE id = ?1
          AND ${friendInAuthorizedStoreWhereSql('?2', '?3')}`,
    ).bind(input.bookingId, friendId, currentAccountId).first<{
      id: string;
      line_account_id: string;
      friend_id: string | null;
    }>();
    if (!bookingRow) {
      const storeGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
      if (storeGuard) return storeGuard;
      const reason = 'この友だちの予約を選んでください';
      return inputError(
        c,
        {
          success: false,
          code: 'invalid_booking',
          error: reason,
          fields: { bookingId: reason },
        },
        422,
      );
    }
    if (bookingRow.friend_id !== friendId) {
      const reason = 'この友だちの予約を選んでください';
      return inputError(
        c,
        {
          success: false,
          code: 'invalid_booking',
          error: reason,
          fields: { bookingId: reason },
        },
        422,
      );
    }
    if (bookingRow.line_account_id !== currentAccountId) {
      if (await isPreviousHandoverStore(db, friendId, bookingRow.line_account_id, tenantId)) {
        return c.json({
          success: false,
          code: 'chart_from_previous_store',
          error: '引き継ぎ前の店舗の予約にはカルテを紐づけできません',
        }, 409);
      }
      const reason = 'この店舗の予約を選んでください';
      return inputError(
        c,
        {
          success: false,
          code: 'invalid_booking',
          error: reason,
          fields: { bookingId: reason },
        },
        422,
      );
    }
  }

  return null;
}

function buildPhotoAttachStatements(
  db: D1Database,
  chartId: string,
  currentAccountId: string,
  friendId: string,
  actorStaffId: string,
  photos: readonly NormalizedSalonChartPhotoInput[],
  mode: 'create' | 'update',
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (let idx = 0; idx < photos.length; idx += 1) {
    const photo = photos[idx]!;
    statements.push(
      db.prepare(
        `UPDATE salon_visit_chart_photos
            SET chart_id = ?1,
                sort_order = ?2,
                caption = ?3
          WHERE id = ?4
            AND line_account_id = ?5
            AND friend_id = ?7
            AND purge_status = 'active'
            AND deleted_at IS NULL
            AND (
              (?8 = 'update' AND chart_id = ?1)
              OR (chart_id IS NULL AND uploaded_by_staff_id = ?6)
            )
            AND EXISTS (
              SELECT 1 FROM media_file_scans s
               WHERE s.id = salon_visit_chart_photos.scan_id
                 AND s.line_account_id = salon_visit_chart_photos.line_account_id
                 AND s.subject_kind = 'generic_image'
                 AND s.subject_id = salon_visit_chart_photos.r2_key
                 AND s.status = 'clean'
            )
            AND NOT EXISTS (
              SELECT 1 FROM operation_audit oa
               WHERE oa.target_kind = 'customer_deletion'
                 AND oa.action <> 'deleted'
                 AND (oa.id = 'customer-delete:friend_data:' || ?7 OR oa.friend_id = ?7)
            )`,
      ).bind(
        chartId,
        idx,
        photo.caption,
        photo.id,
        currentAccountId,
        actorStaffId,
        friendId,
        mode,
      ),
      db.prepare("SELECT json(CASE WHEN changes() = 1 THEN '{}' ELSE 'PHOTO_ATTACH_CONFLICT' END)"),
    );
  }
  statements.push(
    db.prepare(
      `SELECT json(CASE
         WHEN (SELECT COUNT(*) FROM salon_visit_chart_photos WHERE chart_id = ?1 AND purge_status = 'active') <= ${SALON_CHART_MAX_PHOTOS}
         THEN '{}' ELSE 'TOO_MANY_PHOTOS'
       END)`,
    ).bind(chartId),
  );
  return statements;
}

/** 添付条件の不一致時に他人の写真や別カルテの存在を漏らさず失敗応答へ分類する。 */
async function classifyPhotoAttachmentFailure(
  c: Context<Env>,
  db: D1Database,
  friendId: string,
  currentAccountId: string,
  actorStaffId: string,
  photos: readonly NormalizedSalonChartPhotoInput[],
  targetChartId: string | null,
): Promise<Response | null> {
  if (photos.length === 0) return null;
  const ids = photos.map((p) => p.id);
  const placeholders = ids.map((_, idx) => `?${idx + 3}`).join(', ');
  const rows = await db.prepare(
    `SELECT p.id,
            p.line_account_id,
            p.friend_id,
            p.chart_id,
            p.uploaded_by_staff_id,
            p.purge_status,
            p.deleted_at,
            s.status AS scan_status
       FROM salon_visit_chart_photos p
       LEFT JOIN media_file_scans s ON s.id = p.scan_id
      WHERE p.id IN (${placeholders})
        AND ${friendInAuthorizedStoreWhereSql('?1', '?2')}`,
  ).bind(friendId, currentAccountId, ...ids).all<{
    id: string;
    line_account_id: string;
    friend_id: string;
    chart_id: string | null;
    uploaded_by_staff_id: string | null;
    purge_status: string;
    deleted_at: string | null;
    scan_status: string | null;
  }>();

  const storeGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
  if (storeGuard) return storeGuard;

  const byId = new Map((rows.results ?? []).map((r) => [r.id, r]));
  for (const photo of photos) {
    const row = byId.get(photo.id);
    if (!row || row.friend_id !== friendId || row.line_account_id !== currentAccountId) {
      return c.json({
        success: false,
        code: 'photo_attach_conflict',
        error: '指定された写真を添付できません。写真を選び直してください',
      }, 409);
    }
    const isOwnDraft = row.chart_id === null && row.uploaded_by_staff_id === actorStaffId;
    const isSameChartAttached = targetChartId !== null && row.chart_id === targetChartId;
    if (!isOwnDraft && !isSameChartAttached) {
      return c.json({
        success: false,
        code: 'photo_attach_conflict',
        error: '指定された写真を添付できません。写真を選び直してください',
      }, 409);
    }
    if (row.purge_status === 'uploading') {
      return c.json({
        success: false,
        code: 'photo_uploading',
        error: 'アップロード中の写真が含まれています。完了してから保存してください',
      }, 409);
    }
    if (row.purge_status !== 'active' || row.deleted_at !== null) {
      return c.json({
        success: false,
        code: 'photo_attach_conflict',
        error: '削除された写真が含まれています。写真を選び直してください',
      }, 409);
    }
    if (row.scan_status === 'quarantined' || row.scan_status === 'rejected') {
      return inputError(
        c,
        {
          success: false,
          code: 'file_scan_blocked',
          error: '安全を確認できなかった写真が含まれています。取り除いてから保存してください',
          fields: { photos: '安全を確認できなかった写真を取り除いてください' },
        },
        422,
      );
    }
    if (row.scan_status !== 'clean') {
      return c.json({
        success: false,
        code: 'file_scan_pending',
        error: '安全検査中の写真が含まれています。完了してから保存してください',
      }, 409);
    }
  }
  return null;
}

/**
 * 新規カルテを冪等受領台帳・写真添付・単一監査と同じ D1.batch で原子的に作成する。
 */
export async function createFriendSalonChart(c: Context<Env>): Promise<Response> {
  c.set('auditRecorded', true);
  const db = c.env.DB;
  const staff = c.get('staff');

  const payloadResult = await readSalonScopeJsonPayload(c);
  if (!payloadResult.ok) return payloadResult.response;
  const { body, rawJsonText } = payloadResult.value;

  const scopeResult = await resolveSalonFriendScope(c, {
    body,
    rawJsonText,
    previousStoreError: '引き継ぎ前の店舗にはカルテを追加できません',
  });
  if (!scopeResult.ok) return scopeResult.response;
  const { friendId, currentAccountId, tenantId } = scopeResult.scope;

  if (!staff || !canEditSalonCharts(staff)) {
    const preDenyGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (preDenyGuard) return preDenyGuard;
    await writeSalonChartRequestAudit(c, {
      lineAccountId: currentAccountId,
      action: 'salon_chart.create',
      targetKind: 'salon_visit_chart',
      targetId: null,
      result: 'denied',
      friendId,
      after: { friendId },
    });
    if (await verifyFriendInAuthorizedStore(db, friendId, currentAccountId) === 'moved') {
      return c.json({ success: false, error: '友だちが見つかりません' }, 404);
    }
    const message = staff?.readOnly || staff?.hqRole === 'viewer'
      ? '閲覧のみの権限では変更操作を実行できません'
      : 'この操作を実行する権限がありません';
    return c.json({ success: false, error: message }, 403);
  }

  const idempotencyKey = c.req.header('Idempotency-Key')?.trim() ?? '';
  if (!isValidIdempotencyKey(idempotencyKey)) {
    return c.json({
      success: false,
      code: 'missing_idempotency_key',
      error: '有効なIdempotency-Keyが必要です',
    }, 400);
  }

  if (await customerDeletionPending(db, friendId)) {
    return c.json({
      success: false,
      code: 'friend_deleting',
      error: 'この友だちのデータは削除中です',
    }, 409);
  }

  const validated = validateSalonChartWriteInput(c, body, { requireExpectedVersion: false });
  if (!validated.ok) return validated.response;
  const input = validated.value;

  const requestHash = await sha256Hex(JSON.stringify({
    lineAccountId: currentAccountId,
    friendId,
    bookingId: input.bookingId,
    visitDate: input.visitDate,
    visitTimeLabel: input.visitTimeLabel,
    staffId: input.staffId,
    menuSummary: input.menuSummary,
    visibilityScope: input.visibilityScope,
    treatmentSummary: input.treatmentSummary,
    formulaNote: input.formulaNote,
    nextProposal: input.nextProposal,
    cautionNote: input.cautionNote,
    photos: input.photos.map((p) => ({ id: p.id, caption: p.caption })),
  }));

  const now = new Date();
  const nowJst = toJstString(now);
  const nowUtcIso = now.toISOString();
  const cutoff24hUtcIso = new Date(now.getTime() - ONE_DAY_MS).toISOString();

  const lookupActiveReceipt = async (): Promise<Response | null> => {
    const receipt = await db.prepare(
      `SELECT request_hash, resource_id
         FROM operation_request_receipts
        WHERE action = ?1
          AND actor_id = ?2
          AND idempotency_key = ?3
          AND julianday(created_at) > julianday(?4)`,
    ).bind(
      SALON_VISIT_CHART_CREATE_ACTION,
      staff.id,
      idempotencyKey,
      cutoff24hUtcIso,
    ).first<{ request_hash: string; resource_id: string }>();

    if (!receipt) return null;

    const preReplayGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (preReplayGuard) return preReplayGuard;

    if (receipt.request_hash !== requestHash) {
      return c.json({
        success: false,
        code: 'idempotency_conflict',
        error: '同じ操作キーで異なる内容が送信されました',
      }, 409);
    }

    const row = await loadSalonChartRowById(db, friendId, receipt.resource_id, currentAccountId);
    if (!row) {
      const missingGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
      if (missingGuard) return missingGuard;
      return c.json({
        success: false,
        code: 'idempotency_target_unavailable',
        error: '作成済みのカルテは変更または保管されたため再取得できません',
      }, 409);
    }
    if (
      row.line_account_id !== currentAccountId
      || row.lifecycle_status !== 'active'
      || !await canStaffReadOrEditChart(db, staff, row, currentAccountId)
    ) {
      const movedGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
      if (movedGuard) return movedGuard;
      return c.json({
        success: false,
        code: 'idempotency_target_unavailable',
        error: '作成済みのカルテは変更または保管されたため再取得できません',
      }, 409);
    }

    const chart = await hydrateSalonChartDetail(db, row, currentAccountId, staff, {
      canEditChart: true,
    });
    const postReplayGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (postReplayGuard) return postReplayGuard;

    return c.json({
      success: true,
      data: {
        chart,
        replayed: true,
      },
    }, 200);
  };

  const replayedBeforeBatch = await lookupActiveReceipt();
  if (replayedBeforeBatch) return replayedBeforeBatch;

  const refError = await verifyWriteReferences(
    c,
    db,
    staff,
    friendId,
    currentAccountId,
    tenantId,
    input,
    null,
    null,
  );
  if (refError) return refError;

  const chartId = crypto.randomUUID();
  const actorStaffMemberId = staff.id === 'env-owner' ? null : staff.id;
  const [purgeNow, purgeCutoff, retentionCutoff] = tenantDueForPurgeParams(nowUtcIso);

  try {
    await db.batch([
      db.prepare(
        `DELETE FROM operation_request_receipts
          WHERE action = ?1
            AND actor_id = ?2
            AND idempotency_key = ?3
            AND julianday(created_at) <= julianday(?4)`,
      ).bind(SALON_VISIT_CHART_CREATE_ACTION, staff.id, idempotencyKey, cutoff24hUtcIso),
      db.prepare(
        `INSERT INTO operation_request_receipts (
           action, actor_id, idempotency_key, request_hash, resource_id, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      ).bind(
        SALON_VISIT_CHART_CREATE_ACTION,
        staff.id,
        idempotencyKey,
        requestHash,
        chartId,
        nowJst,
      ),
      db.prepare(
        `INSERT INTO salon_visit_charts (
           id, line_account_id, friend_id, booking_id, staff_id,
           visit_date, visit_time_label, menu_summary, visibility_scope,
           treatment_summary, formula_note, next_proposal, caution_note,
           lifecycle_status, lock_version, created_by_staff_id, updated_by_staff_id,
           created_at, updated_at
         )
         SELECT
           ?1, ?2, ?3, ?4, ?5,
           ?6, ?7, ?8, ?9,
           ?10, ?11, ?12, ?13,
           'active', 1, ?14, ?14,
           ?15, ?15
          WHERE ${liveFriendAndTenantWhereSql('?3', '?2', '?16', '?17', '?18')}`,
      ).bind(
        chartId,
        currentAccountId,
        friendId,
        input.bookingId,
        input.staffId,
        input.visitDate,
        input.visitTimeLabel,
        input.menuSummary,
        input.visibilityScope,
        input.treatmentSummary,
        input.formulaNote,
        input.nextProposal,
        input.cautionNote,
        actorStaffMemberId,
        nowJst,
        purgeNow,
        purgeCutoff,
        retentionCutoff,
      ),
      db.prepare("SELECT json(CASE WHEN changes() = 1 THEN '{}' ELSE 'CHART_CREATE_BLOCKED' END)"),
      ...buildPhotoAttachStatements(
        db,
        chartId,
        currentAccountId,
        friendId,
        staff.id,
        input.photos,
        'create',
      ),
      salonChartAuditStatement(db, {
        tenantId,
        lineAccountId: currentAccountId,
        category: 'business',
        actorPrincipalId: staff.id,
        actorRole: staff.role,
        action: 'salon_chart.create',
        targetKind: 'salon_visit_chart',
        targetId: chartId,
        result: 'success',
        friendId,
        after: {
          friendId,
          chartId,
          bookingId: input.bookingId,
          visibilityScope: input.visibilityScope,
          staffId: input.staffId,
          photoCount: input.photos.length,
        },
        requestTraceId: c.req.header('cf-ray') ?? c.req.header('x-request-id') ?? null,
        ipPrefix: maskAuditIp(c.req.header('cf-connecting-ip')),
        deviceFamily: auditDeviceFamily(c.req.header('user-agent')),
        createdAt: nowJst,
      }),
    ]);
  } catch (error) {
    const racedReceipt = await lookupActiveReceipt();
    if (racedReceipt) return racedReceipt;

    const message = String(error);
    if (
      /UNIQUE constraint failed:\s*salon_visit_charts\.line_account_id,\s*salon_visit_charts\.booking_id|idx_salon_visit_charts_active_booking/i.test(message)
    ) {
      return c.json({
        success: false,
        code: 'booking_chart_already_exists',
        error: 'この予約のカルテはすでに作成されています',
      }, 409);
    }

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
        error: '引き継ぎ前の店舗にはカルテを追加できません',
      }, 409);
    }
    if (await customerDeletionPending(db, friendId)) {
      return c.json({
        success: false,
        code: 'friend_deleting',
        error: 'この友だちのデータは削除中です',
      }, 409);
    }

    if (/malformed JSON|salon_chart_photo_/i.test(message)) {
      const photoFailure = await classifyPhotoAttachmentFailure(
        c,
        db,
        friendId,
        currentAccountId,
        staff.id,
        input.photos,
        null,
      );
      if (photoFailure) return photoFailure;
      return c.json({
        success: false,
        code: 'tenant_purging',
        error: 'この会社のデータは削除処理中のため保存できません',
      }, 409);
    }

    if (/salon_visit_chart_scope_invalid/i.test(message)) {
      return inputError(
        c,
        {
          success: false,
          code: 'invalid_scope',
          error: '予約または担当スタッフの所属を確認してください',
        },
        422,
      );
    }
    throw error;
  }

  const createdRow = await loadSalonChartRowById(db, friendId, chartId, currentAccountId);
  if (!createdRow) {
    const afterCreateGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (afterCreateGuard) return afterCreateGuard;
    return c.json({ success: false, error: '友だちが見つかりません' }, 404);
  }
  if (createdRow.lifecycle_status !== 'active') {
    return c.json({
      success: false,
      code: 'chart_archived',
      error: 'このカルテは保管されました',
    }, 410);
  }

  const chart = await hydrateSalonChartDetail(db, createdRow, currentAccountId, staff, { canEditChart: true });
  const finalRespondGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
  if (finalRespondGuard) return finalRespondGuard;

  return c.json({
    success: true,
    data: {
      chart,
      replayed: false,
    },
  }, 201);
}

/**
 * 既存の現役カルテを版付きで更新する。
 * 版競合後の再読込で公開範囲が限定化されていた場合は currentChart を載せず 403 と拒否監査を返す。
 */
export async function updateFriendSalonChart(c: Context<Env>): Promise<Response> {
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
    previousStoreError: '引き継ぎ前の店舗のカルテは編集できません',
  });
  if (!scopeResult.ok) return scopeResult.response;
  const { friendId, currentAccountId, tenantId } = scopeResult.scope;

  if (!chartId) {
    return c.json({ success: false, error: 'カルテが見つかりません' }, 404);
  }

  if (!staff || !canEditSalonCharts(staff)) {
    const preDenyGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (preDenyGuard) return preDenyGuard;
    await writeSalonChartRequestAudit(c, {
      lineAccountId: currentAccountId,
      action: 'salon_chart.update',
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
      : 'この操作を実行する権限がありません';
    return c.json({ success: false, error: message }, 403);
  }

  const existing = await loadSalonChartRowById(db, friendId, chartId, currentAccountId);
  if (!existing) {
    const missingGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (missingGuard) return missingGuard;
    return c.json({ success: false, error: 'カルテが見つかりません' }, 404);
  }

  if (!await canStaffReadOrEditChart(db, staff, existing, currentAccountId)) {
    const preDenyGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (preDenyGuard) return preDenyGuard;
    await writeSalonChartRequestAudit(c, {
      lineAccountId: currentAccountId,
      action: 'salon_chart.update',
      targetKind: 'salon_visit_chart',
      targetId: existing.id,
      result: 'denied',
      friendId,
      after: { friendId, chartId: existing.id },
    });
    if (await verifyFriendInAuthorizedStore(db, friendId, currentAccountId) === 'moved') {
      return c.json({ success: false, error: '友だちが見つかりません' }, 404);
    }
    return c.json({
      success: false,
      code: 'chart_restricted',
      error: 'この日のカルテは担当スタッフとオーナー・管理者のみ編集できます',
    }, 403);
  }

  if (existing.line_account_id !== currentAccountId) {
    return c.json({
      success: false,
      code: 'chart_from_previous_store',
      error: '引き継ぎ前の店舗のカルテは編集できません',
    }, 409);
  }

  if (await customerDeletionPending(db, friendId)) {
    return c.json({
      success: false,
      code: 'friend_deleting',
      error: 'この友だちのデータは削除中です',
    }, 409);
  }

  if (existing.lifecycle_status !== 'active') {
    return c.json({
      success: false,
      code: 'chart_archived',
      error: 'このカルテは保管されました',
    }, 410);
  }

  const validated = validateSalonChartWriteInput(c, body, { requireExpectedVersion: true });
  if (!validated.ok) return validated.response;
  const input = validated.value;
  const expectedVersion = input.expectedVersion!;

  const refError = await verifyWriteReferences(
    c,
    db,
    staff,
    friendId,
    currentAccountId,
    tenantId,
    input,
    existing.staff_id,
    existing.booking_id,
  );
  if (refError) return refError;

  const respondUpdateConflict = async (fromBatchFailure: boolean): Promise<Response> => {
    const latestFriend = await db.prepare(
      'SELECT id, line_account_id FROM friends WHERE id = ?1',
    ).bind(friendId).first<{ id: string; line_account_id: string | null }>();
    if (!latestFriend?.line_account_id || !await canAccessAllLineAccounts(db, staff, [latestFriend.line_account_id])) {
      return c.json({ success: false, error: '友だちが見つかりません' }, 404);
    }
    if (latestFriend.line_account_id !== currentAccountId) {
      if (fromBatchFailure) {
        return c.json({
          success: false,
          code: 'chart_from_previous_store',
          error: '引き継ぎ前の店舗のカルテは編集できません',
        }, 409);
      }
      return c.json({ success: false, error: '友だちが見つかりません' }, 404);
    }

    const latestChart = await loadSalonChartRowById(db, friendId, chartId, currentAccountId);
    if (!latestChart) {
      const missingGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
      if (missingGuard) return missingGuard;
      return c.json({ success: false, error: 'カルテが見つかりません' }, 404);
    }

    // 競合中に他者が限定カルテへ切り替えていた場合、最新本文や写真を一切返さず 403 と拒否監査を返す。
    if (!await canStaffReadOrEditChart(db, staff, latestChart, currentAccountId)) {
      const preDenyGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
      if (preDenyGuard) return preDenyGuard;
      await writeSalonChartRequestAudit(c, {
        lineAccountId: currentAccountId,
        action: 'salon_chart.update',
        targetKind: 'salon_visit_chart',
        targetId: latestChart.id,
        result: 'denied',
        friendId,
        after: { friendId, chartId: latestChart.id },
      });
      if (await verifyFriendInAuthorizedStore(db, friendId, currentAccountId) === 'moved') {
        return c.json({ success: false, error: '友だちが見つかりません' }, 404);
      }
      return c.json({
        success: false,
        code: 'chart_restricted',
        error: 'このカルテは担当スタッフとオーナー・管理者のみに変更されました',
      }, 403);
    }

    if (await customerDeletionPending(db, friendId)) {
      return c.json({
        success: false,
        code: 'friend_deleting',
        error: 'この友だちのデータは削除中です',
      }, 409);
    }

    if (latestChart.lifecycle_status !== 'active') {
      return c.json({
        success: false,
        code: 'chart_archived',
        error: 'このカルテは保管されました',
      }, 410);
    }

    if (latestChart.line_account_id !== currentAccountId) {
      return c.json({
        success: false,
        code: 'chart_from_previous_store',
        error: '引き継ぎ前の店舗のカルテは編集できません',
      }, 409);
    }

    const currentChart = await hydrateSalonChartDetail(db, latestChart, currentAccountId, staff, {
      canEditChart: true,
    });
    const beforeConflictRespondGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (beforeConflictRespondGuard) return beforeConflictRespondGuard;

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

  if (Number(existing.lock_version) !== expectedVersion) {
    return respondUpdateConflict(false);
  }

  const prevPhotosResult = await db.prepare(
    `SELECT id, r2_key
       FROM salon_visit_chart_photos
      WHERE chart_id = ?1
        AND line_account_id = ?2
        AND friend_id = ?3
        AND purge_status = 'active'
        AND deleted_at IS NULL
        AND ${friendInAuthorizedStoreWhereSql('?3', '?2')}`,
  ).bind(chartId, currentAccountId, friendId).all<{ id: string; r2_key: string }>();
  const prevPhotos = prevPhotosResult.results ?? [];
  const keptPhotoIds = new Set(input.photos.map((p) => p.id));
  const removedPhotos = prevPhotos.filter((p) => !keptPhotoIds.has(p.id));

  const now = new Date();
  const nowJst = toJstString(now);
  const nowUtcIso = now.toISOString();
  const [purgeNow, purgeCutoff, retentionCutoff] = tenantDueForPurgeParams(nowUtcIso);
  const actorStaffMemberId = staff.id === 'env-owner' ? null : staff.id;

  const detachStmt = input.photos.length === 0
    ? db.prepare(
        `UPDATE salon_visit_chart_photos
            SET purge_status = 'deleting',
                upload_expires_at = NULL,
                delete_claimed_at = ?1,
                deletion_reason = 'removed'
          WHERE chart_id = ?2
            AND line_account_id = ?3
            AND friend_id = ?4
            AND purge_status = 'active'`,
      ).bind(nowUtcIso, chartId, currentAccountId, friendId)
    : db.prepare(
        `UPDATE salon_visit_chart_photos
            SET purge_status = 'deleting',
                upload_expires_at = NULL,
                delete_claimed_at = ?1,
                deletion_reason = 'removed'
          WHERE chart_id = ?2
            AND line_account_id = ?3
            AND friend_id = ?4
            AND purge_status = 'active'
            AND id NOT IN (${input.photos.map((_, i) => `?${i + 5}`).join(', ')})`,
      ).bind(nowUtcIso, chartId, currentAccountId, friendId, ...input.photos.map((p) => p.id));

  try {
    await db.batch([
      db.prepare(
        `UPDATE salon_visit_charts
            SET booking_id = ?4,
                staff_id = ?5,
                visit_date = ?6,
                visit_time_label = ?7,
                menu_summary = ?8,
                visibility_scope = ?9,
                treatment_summary = ?10,
                formula_note = ?11,
                next_proposal = ?12,
                caution_note = ?13,
                lock_version = lock_version + 1,
                updated_by_staff_id = ?14,
                updated_at = ?15
          WHERE id = ?1
            AND line_account_id = ?2
            AND friend_id = ?3
            AND lifecycle_status = 'active'
            AND lock_version = ?16
            AND ${liveFriendAndTenantWhereSql('?3', '?2', '?17', '?18', '?19')}`,
      ).bind(
        chartId,
        currentAccountId,
        friendId,
        input.bookingId,
        input.staffId,
        input.visitDate,
        input.visitTimeLabel,
        input.menuSummary,
        input.visibilityScope,
        input.treatmentSummary,
        input.formulaNote,
        input.nextProposal,
        input.cautionNote,
        actorStaffMemberId,
        nowJst,
        expectedVersion,
        purgeNow,
        purgeCutoff,
        retentionCutoff,
      ),
      db.prepare("SELECT json(CASE WHEN changes() = 1 THEN '{}' ELSE 'CHART_UPDATE_CONFLICT' END)"),
      detachStmt,
      ...buildPhotoAttachStatements(
        db,
        chartId,
        currentAccountId,
        friendId,
        staff.id,
        input.photos,
        'update',
      ),
      salonChartAuditStatement(db, {
        tenantId,
        lineAccountId: currentAccountId,
        category: 'business',
        actorPrincipalId: staff.id,
        actorRole: staff.role,
        action: 'salon_chart.update',
        targetKind: 'salon_visit_chart',
        targetId: chartId,
        result: 'success',
        friendId,
        before: {
          visibilityScope: existing.visibility_scope,
          staffId: existing.staff_id,
          photoCount: prevPhotos.length,
        },
        after: {
          friendId,
          chartId,
          bookingId: input.bookingId,
          visibilityScope: input.visibilityScope,
          staffId: input.staffId,
          photoCount: input.photos.length,
          visibilityChanged: existing.visibility_scope !== input.visibilityScope,
          staffChanged: (existing.staff_id ?? null) !== (input.staffId ?? null),
        },
        requestTraceId: c.req.header('cf-ray') ?? c.req.header('x-request-id') ?? null,
        ipPrefix: maskAuditIp(c.req.header('cf-connecting-ip')),
        deviceFamily: auditDeviceFamily(c.req.header('user-agent')),
        createdAt: nowJst,
      }),
    ]);
  } catch (error) {
    const message = String(error);
    if (
      /UNIQUE constraint failed:\s*salon_visit_charts\.line_account_id,\s*salon_visit_charts\.booking_id|idx_salon_visit_charts_active_booking/i.test(message)
    ) {
      return c.json({
        success: false,
        code: 'booking_chart_already_exists',
        error: 'この予約のカルテはすでに作成されています',
      }, 409);
    }

    if (/malformed JSON|salon_chart_photo_/i.test(message)) {
      const latestCheck = await loadSalonChartRowById(db, friendId, chartId, currentAccountId);
      if (
        !latestCheck
        || latestCheck.lifecycle_status !== 'active'
        || Number(latestCheck.lock_version) !== expectedVersion
        || await customerDeletionPending(db, friendId)
      ) {
        return respondUpdateConflict(true);
      }
      const photoFailure = await classifyPhotoAttachmentFailure(
        c,
        db,
        friendId,
        currentAccountId,
        staff.id,
        input.photos,
        chartId,
      );
      if (photoFailure) return photoFailure;
      return respondUpdateConflict(true);
    }

    if (/salon_visit_chart_scope_invalid/i.test(message)) {
      return inputError(
        c,
        {
          success: false,
          code: 'invalid_scope',
          error: '予約または担当スタッフの所属を確認してください',
        },
        422,
      );
    }
    throw error;
  }

  // DB 取引が確定した後にだけ切り離し済み写真の実体削除を試みる。一時失敗時も deleting 行が定期掃除に引き継がれる。
  if (removedPhotos.length > 0) {
    try {
      await deleteKeysFromR2(c.env.IMAGES, removedPhotos.map((p) => p.r2_key));
      await db.prepare(
        `UPDATE salon_visit_chart_photos
            SET purge_status = 'purged',
                upload_expires_at = NULL,
                deleted_at = COALESCE(deleted_at, ?1)
          WHERE id IN (SELECT value FROM json_each(?2))
            AND purge_status = 'deleting'`,
      ).bind(nowUtcIso, JSON.stringify(removedPhotos.map((p) => p.id))).run();
    } catch {
      logger.error('salon_chart.removed_photo_r2_delete_failed');
    }
  }

  const updatedRow = await loadSalonChartRowById(db, friendId, chartId, currentAccountId);
  if (!updatedRow) {
    const afterUpdateGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (afterUpdateGuard) return afterUpdateGuard;
    return c.json({ success: false, error: '友だちが見つかりません' }, 404);
  }
  if (!await canStaffReadOrEditChart(db, staff, updatedRow, currentAccountId)) {
    const preDenyGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (preDenyGuard) return preDenyGuard;
    await writeSalonChartRequestAudit(c, {
      lineAccountId: currentAccountId,
      action: 'salon_chart.update',
      targetKind: 'salon_visit_chart',
      targetId: updatedRow.id,
      result: 'denied',
      friendId,
      after: { friendId, chartId: updatedRow.id },
    });
    if (await verifyFriendInAuthorizedStore(db, friendId, currentAccountId) === 'moved') {
      return c.json({ success: false, error: '友だちが見つかりません' }, 404);
    }
    return c.json({
      success: false,
      code: 'chart_restricted',
      error: 'このカルテは担当スタッフとオーナー・管理者のみに変更されました',
    }, 403);
  }
  if (updatedRow.lifecycle_status !== 'active') {
    return c.json({
      success: false,
      code: 'chart_archived',
      error: 'このカルテは保管されました',
    }, 410);
  }

  const chart = await hydrateSalonChartDetail(db, updatedRow, currentAccountId, staff, { canEditChart: true });
  const finalRespondGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
  if (finalRespondGuard) return finalRespondGuard;

  return c.json({
    success: true,
    data: { chart },
  });
}
