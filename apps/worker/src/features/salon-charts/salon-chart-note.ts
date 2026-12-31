import type { ApiFieldErrors } from '@line-crm/shared';
import {
  auditDeviceFamily,
  maskAuditIp,
  salonChartAuditStatement,
  tenantDueForPurgeParams,
  toJstString,
} from '@line-crm/db';
import type { Context } from 'hono';
import { inputError } from '../../lib/input-errors.js';
import { canAccessAllLineAccounts } from '../../services/account-access.js';
import { customerDeletionPending } from '../../services/customer-data-deletion.js';
import type { Env } from '../../worker-env.js';
import {
  canEditSalonCharts,
  writeSalonChartRequestAudit,
} from './salon-chart-photo-access.js';
import {
  codePointLength,
  formatPreviousStoreLabel,
  friendInAuthorizedStoreWhereSql,
  guardAuthorizedStoreBeforeRespond,
  liveFriendAndTenantWhereSql,
  readSalonScopeJsonPayload,
  resolveSalonFriendScope,
  verifyFriendInAuthorizedStore,
} from './salon-chart-shared.js';
import type { SalonChartNoteItem } from './salon-chart-types.js';

export interface DbSalonChartNoteRow {
  friend_id: string;
  line_account_id: string;
  caution_note: string;
  is_attention: number;
  lock_version: number;
  updated_by_staff_id: string | null;
  created_at: string;
  updated_at: string;
  account_name: string | null;
  updated_by_staff_name: string | null;
}

export function serializeSalonChartNoteRow(
  row: DbSalonChartNoteRow,
  currentAccountId: string,
  canEditCurrentStore: boolean,
): SalonChartNoteItem {
  const isFromPreviousStore = row.line_account_id !== currentAccountId;
  const previousStore = isFromPreviousStore ? formatPreviousStoreLabel(row.account_name) : null;
  return {
    friendId: row.friend_id,
    lineAccountId: row.line_account_id,
    accountName: row.account_name ?? '',
    cautionNote: row.caution_note,
    isAttention: Boolean(row.is_attention),
    lockVersion: Number(row.lock_version),
    isFromPreviousStore,
    previousStoreName: previousStore?.name ?? null,
    previousStoreLabel: previousStore?.label ?? null,
    canEdit: !isFromPreviousStore && canEditCurrentStore,
    updatedByStaffId: row.updated_by_staff_id,
    updatedByStaffName: row.updated_by_staff_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function loadSalonChartNotesForFriend(
  db: D1Database,
  friendId: string,
  currentAccountId: string,
  canEditCurrentStore: boolean,
): Promise<{ note: SalonChartNoteItem | null; previousNotes: SalonChartNoteItem[] }> {
  const rows = await db.prepare(
    `SELECT n.friend_id,
            n.line_account_id,
            n.caution_note,
            n.is_attention,
            n.lock_version,
            n.updated_by_staff_id,
            n.created_at,
            n.updated_at,
            la.name AS account_name,
            sm.name AS updated_by_staff_name
       FROM salon_friend_chart_notes n
       LEFT JOIN line_accounts la ON la.id = n.line_account_id
       LEFT JOIN staff_members sm ON sm.id = n.updated_by_staff_id
      WHERE n.friend_id = ?1
        AND ${friendInAuthorizedStoreWhereSql('?1', '?2')}
      ORDER BY CASE WHEN n.line_account_id = ?2 THEN 0 ELSE 1 END ASC,
               n.updated_at DESC,
               n.line_account_id ASC`,
  ).bind(friendId, currentAccountId).all<DbSalonChartNoteRow>();

  let note: SalonChartNoteItem | null = null;
  const previousNotes: SalonChartNoteItem[] = [];
  for (const row of rows.results ?? []) {
    const serialized = serializeSalonChartNoteRow(row, currentAccountId, canEditCurrentStore);
    if (row.line_account_id === currentAccountId) {
      note = serialized;
    } else {
      previousNotes.push(serialized);
    }
  }
  return { note, previousNotes };
}

async function loadSingleStoreNote(
  db: D1Database,
  friendId: string,
  currentAccountId: string,
  canEditCurrentStore: boolean,
): Promise<SalonChartNoteItem | null> {
  const row = await db.prepare(
    `SELECT n.friend_id,
            n.line_account_id,
            n.caution_note,
            n.is_attention,
            n.lock_version,
            n.updated_by_staff_id,
            n.created_at,
            n.updated_at,
            la.name AS account_name,
            sm.name AS updated_by_staff_name
       FROM salon_friend_chart_notes n
       LEFT JOIN line_accounts la ON la.id = n.line_account_id
       LEFT JOIN staff_members sm ON sm.id = n.updated_by_staff_id
      WHERE n.friend_id = ?1
        AND n.line_account_id = ?2
        AND ${friendInAuthorizedStoreWhereSql('?1', '?2')}`,
  ).bind(friendId, currentAccountId).first<DbSalonChartNoteRow>();
  return row ? serializeSalonChartNoteRow(row, currentAccountId, canEditCurrentStore) : null;
}

/**
 * 友だちの現在の店舗に対する「毎回の注意（固定）」を作成または版付きで更新する。
 * 引き継ぎ前の店舗の注意は読み取り専用とし、店舗指定の食い違い・重複も保存前に拒否する。
 */
export async function putFriendSalonChartNote(c: Context<Env>): Promise<Response> {
  c.set('auditRecorded', true);
  const db = c.env.DB;
  const staff = c.get('staff');

  const payloadResult = await readSalonScopeJsonPayload(c);
  if (!payloadResult.ok) return payloadResult.response;
  const { body, rawJsonText } = payloadResult.value;

  const scopeResult = await resolveSalonFriendScope(c, {
    body,
    rawJsonText,
    previousStoreError: '引き継ぎ前の店舗の毎回の注意は編集できません',
  });
  if (!scopeResult.ok) return scopeResult.response;
  const { friendId, currentAccountId, tenantId } = scopeResult.scope;

  if (!staff || !canEditSalonCharts(staff)) {
    const preDenyGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (preDenyGuard) return preDenyGuard;
    await writeSalonChartRequestAudit(c, {
      lineAccountId: currentAccountId,
      action: 'salon_chart_note.update',
      targetKind: 'salon_chart_note',
      targetId: friendId,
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

  if (await customerDeletionPending(db, friendId)) {
    return c.json({
      success: false,
      code: 'friend_deleting',
      error: 'この友だちのデータは削除中です',
    }, 409);
  }

  const fields: ApiFieldErrors = {};
  let cautionNote = '';
  if (typeof body.cautionNote !== 'string') {
    fields.cautionNote = '毎回の注意の形式を確認してください';
  } else if (codePointLength(body.cautionNote) > 2000) {
    fields.cautionNote = '毎回の注意は2,000文字以内で入力してください';
  } else {
    cautionNote = body.cautionNote;
  }

  let isAttention = false;
  if (typeof body.isAttention !== 'boolean') {
    fields.isAttention = '要注意の指定を確認してください';
  } else {
    isAttention = body.isAttention;
  }

  let expectedVersion = -1;
  if (
    typeof body.expectedVersion !== 'number'
    || !Number.isSafeInteger(body.expectedVersion)
    || body.expectedVersion < 0
  ) {
    fields.expectedVersion = '読み込んだ版の番号を指定してください';
  } else {
    expectedVersion = body.expectedVersion;
  }

  const firstError = Object.values(fields)[0];
  if (firstError) {
    return inputError(
      c,
      { success: false, code: 'validation_error', error: firstError, fields },
      422,
    );
  }

  const existing = await loadSingleStoreNote(db, friendId, currentAccountId, true);
  const respondNoteConflict = async (fromBatchFailure: boolean): Promise<Response> => {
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
          error: '引き継ぎ前の店舗の毎回の注意は編集できません',
        }, 409);
      }
      return c.json({ success: false, error: '友だちが見つかりません' }, 404);
    }
    if (await customerDeletionPending(db, friendId)) {
      return c.json({
        success: false,
        code: 'friend_deleting',
        error: 'この友だちのデータは削除中です',
      }, 409);
    }
    const currentNote = await loadSingleStoreNote(db, friendId, currentAccountId, true);
    const afterReadGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (afterReadGuard) return afterReadGuard;
    if (!currentNote) {
      if (expectedVersion === 0 && fromBatchFailure) {
        return c.json({
          success: false,
          code: 'tenant_purging',
          error: 'この会社のデータは削除処理中のため保存できません',
        }, 409);
      }
      return c.json({ success: false, error: '友だちが見つかりません' }, 404);
    }
    return c.json({
      success: false,
      code: 'version_conflict',
      error: 'ほかの担当者が先に毎回の注意を保存しました。最新の内容を確認してください',
      currentNote,
      data: {
        currentNote,
        updatedAt: currentNote.updatedAt,
      },
    }, 409);
  };

  if (existing === null && expectedVersion > 0) {
    const preGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (preGuard) return preGuard;
  }

  if (
    (expectedVersion === 0 && existing !== null)
    || (expectedVersion > 0 && (!existing || existing.lockVersion !== expectedVersion))
  ) {
    return respondNoteConflict(false);
  }

  const now = new Date();
  const nowJst = toJstString(now);
  const nowUtcIso = now.toISOString();
  const [purgeNow, purgeCutoff, retentionCutoff] = tenantDueForPurgeParams(nowUtcIso);
  const actorStaffMemberId = staff.id === 'env-owner' ? null : staff.id;
  const prevIsAttention = existing ? existing.isAttention : false;

  const writeStmt = expectedVersion === 0
    ? db.prepare(
        `INSERT INTO salon_friend_chart_notes (
           friend_id, line_account_id, caution_note, is_attention,
           lock_version, updated_by_staff_id, created_at, updated_at
         )
         SELECT ?1, ?2, ?3, ?4, 1, ?5, ?6, ?6
          WHERE NOT EXISTS (
            SELECT 1 FROM salon_friend_chart_notes n
             WHERE n.friend_id = ?1 AND n.line_account_id = ?2
          )
            AND ${liveFriendAndTenantWhereSql('?1', '?2', '?7', '?8', '?9')}`,
      ).bind(
        friendId,
        currentAccountId,
        cautionNote,
        isAttention ? 1 : 0,
        actorStaffMemberId,
        nowJst,
        purgeNow,
        purgeCutoff,
        retentionCutoff,
      )
    : db.prepare(
        `UPDATE salon_friend_chart_notes
            SET caution_note = ?3,
                is_attention = ?4,
                lock_version = lock_version + 1,
                updated_by_staff_id = ?5,
                updated_at = ?6
          WHERE friend_id = ?1
            AND line_account_id = ?2
            AND lock_version = ?7
            AND ${liveFriendAndTenantWhereSql('?1', '?2', '?8', '?9', '?10')}`,
      ).bind(
        friendId,
        currentAccountId,
        cautionNote,
        isAttention ? 1 : 0,
        actorStaffMemberId,
        nowJst,
        expectedVersion,
        purgeNow,
        purgeCutoff,
        retentionCutoff,
      );

  try {
    await db.batch([
      writeStmt,
      db.prepare("SELECT json(CASE WHEN changes() = 1 THEN '{}' ELSE 'NOTE_SAVE_CONFLICT' END)"),
      salonChartAuditStatement(db, {
        tenantId,
        lineAccountId: currentAccountId,
        category: 'business',
        actorPrincipalId: staff.id,
        actorRole: staff.role,
        action: 'salon_chart_note.update',
        targetKind: 'salon_chart_note',
        targetId: friendId,
        result: 'success',
        friendId,
        before: { isAttention: prevIsAttention },
        after: { friendId, isAttention },
        requestTraceId: c.req.header('cf-ray') ?? c.req.header('x-request-id') ?? null,
        ipPrefix: maskAuditIp(c.req.header('cf-connecting-ip')),
        deviceFamily: auditDeviceFamily(c.req.header('user-agent')),
        createdAt: nowJst,
      }),
    ]);
  } catch (error) {
    if (/malformed JSON|UNIQUE constraint failed|salon_chart_note_scope_invalid/i.test(String(error))) {
      return respondNoteConflict(true);
    }
    throw error;
  }

  const saved = await loadSingleStoreNote(db, friendId, currentAccountId, true);
  const afterSaveGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
  if (afterSaveGuard) return afterSaveGuard;
  if (!saved) {
    return c.json({ success: false, error: '友だちが見つかりません' }, 404);
  }

  return c.json({
    success: true,
    data: {
      note: saved,
    },
  });
}
