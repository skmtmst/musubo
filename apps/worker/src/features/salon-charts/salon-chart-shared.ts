import { DEFAULT_TENANT_ID, jstCalendar, type ApiFieldErrors } from '@line-crm/shared';
import type { Context } from 'hono';
import { inputError, validatedInputBody } from '../../lib/input-errors.js';
import type { AuthenticatedStaff } from '../../middleware/auth/principal/auth.js';
import { canAccessAllLineAccounts } from '../../services/account-access.js';
import type { Env } from '../../worker-env.js';
import { canEditSalonCharts } from './salon-chart-photo-access.js';
import type {
  NormalizedSalonChartPhotoInput,
  SalonChartAttachedPhotoItem,
  SalonChartBookingSummary,
  SalonChartDetailItem,
  SalonChartPhotoScanStatus,
  SalonChartVisibilityScope,
  ValidatedSalonChartWriteInput,
} from './salon-chart-types.js';

export const SALON_CHART_MAX_PHOTOS = 6;
export const SALON_CHART_DEFAULT_LIMIT = 20;
export const SALON_CHART_MAX_LIMIT = 50;

/** 誤記カルテを論理保管できる管理権限（オーナー・管理者・統括運用担当）を判定する。 */
export function canArchiveSalonCharts(staff: AuthenticatedStaff | undefined): boolean {
  if (!staff || staff.readOnly) return false;
  if (staff.hqRole === 'viewer') return false;
  return staff.role === 'owner' || staff.role === 'admin' || staff.hqRole === 'operator';
}

/** SQLite の length() と同じコードポイント単位で文字数を数える。 */
export function codePointLength(value: string): number {
  let count = 0;
  for (const _ch of value) count += 1;
  return count;
}

/** 実在する暦日（YYYY-MM-DD）であることを検証する。 */
export function isValidCalendarDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [yStr, mStr, dStr] = raw.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year
    && dt.getUTCMonth() === month - 1
    && dt.getUTCDate() === day
  );
}

/** 前の店舗を示す表示ラベルを組み立てる。 */
export function formatPreviousStoreLabel(storeName: string | null | undefined): {
  name: string;
  label: string;
} {
  const name = storeName?.trim() || '前の店舗';
  return { name, label: `前の店：${name}` };
}

/** 予約日時から日本時間の来店日と時間帯ラベルを組み立てる。 */
export function formatBookingJstVisitDefaults(
  startsAt: string,
  endsAt: string | null,
): { visitDate: string; visitTimeLabel: string } {
  const startMs = Date.parse(startsAt);
  if (Number.isNaN(startMs)) {
    const nowJst = jstCalendar(new Date());
    const fallbackDate = `${String(nowJst.getUTCFullYear()).padStart(4, '0')}-${String(nowJst.getUTCMonth() + 1).padStart(2, '0')}-${String(nowJst.getUTCDate()).padStart(2, '0')}`;
    return { visitDate: fallbackDate, visitTimeLabel: '' };
  }
  const startJst = jstCalendar(new Date(startMs));
  const visitDate = `${String(startJst.getUTCFullYear()).padStart(4, '0')}-${String(startJst.getUTCMonth() + 1).padStart(2, '0')}-${String(startJst.getUTCDate()).padStart(2, '0')}`;
  const startClock = `${String(startJst.getUTCHours()).padStart(2, '0')}:${String(startJst.getUTCMinutes()).padStart(2, '0')}`;
  if (!endsAt) return { visitDate, visitTimeLabel: startClock };
  const endMs = Date.parse(endsAt);
  if (Number.isNaN(endMs)) return { visitDate, visitTimeLabel: startClock };
  const endJst = jstCalendar(new Date(endMs));
  const endClock = `${String(endJst.getUTCHours()).padStart(2, '0')}:${String(endJst.getUTCMinutes()).padStart(2, '0')}`;
  return { visitDate, visitTimeLabel: `${startClock}〜${endClock}` };
}

export function readSalonJsonBody(c: Context<Env>): Record<string, unknown> {
  return validatedInputBody(c) ?? {};
}

export function requestedAccountFromContext(
  c: Context<Env>,
  body?: Record<string, unknown> | null,
): string | null {
  for (const key of ['accountId', 'lineAccountId', 'account_id', 'line_account_id', 'account'] as const) {
    const val = c.req.query(key)?.trim();
    if (val) return val;
  }
  const headerVal = c.req.header('X-Line-Account-Id')?.trim();
  if (headerVal) return headerVal;
  if (body) {
    for (const key of ['lineAccountId', 'accountId', 'line_account_id', 'account_id'] as const) {
      const raw = body[key];
      if (typeof raw === 'string' && raw.trim()) return raw.trim();
    }
  }
  return null;
}

export async function isPreviousHandoverStore(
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

export interface ResolvedSalonFriendScope {
  friendId: string;
  currentAccountId: string;
  currentAccountName: string;
  tenantId: string;
}

/**
 * 友だちの現在の所属店舗を解決し、店舗スコープを最優先で検証する。
 * 範囲外の店舗からは常に404を返し、書込で引き継ぎ前の店舗が指定された場合は409を返す。
 */
export async function resolveSalonFriendScope(
  c: Context<Env>,
  options: {
    mode: 'read' | 'write' | 'archive';
    body?: Record<string, unknown> | null;
    previousStoreError?: string;
  },
): Promise<{ ok: true; scope: ResolvedSalonFriendScope } | { ok: false; response: Response }> {
  const db = c.env.DB;
  const staff = c.get('staff');
  const friendId = (c.req.param('friendId') ?? '').trim();
  if (!friendId) {
    return { ok: false, response: c.json({ success: false, error: '友だちが見つかりません' }, 404) };
  }

  const friend = await db.prepare(
    `SELECT f.id,
            f.line_account_id,
            la.name AS account_name,
            la.tenant_id
       FROM friends f
       JOIN line_accounts la ON la.id = f.line_account_id
      WHERE f.id = ?1`,
  ).bind(friendId).first<{
    id: string;
    line_account_id: string | null;
    account_name: string | null;
    tenant_id: string | null;
  }>();

  if (!friend?.line_account_id) {
    return { ok: false, response: c.json({ success: false, error: '友だちが見つかりません' }, 404) };
  }

  const currentAccountId = friend.line_account_id;
  if (!await canAccessAllLineAccounts(db, staff, [currentAccountId])) {
    return { ok: false, response: c.json({ success: false, error: '友だちが見つかりません' }, 404) };
  }

  const requestedAccountId = requestedAccountFromContext(c, options.body);
  if (requestedAccountId && requestedAccountId !== currentAccountId) {
    if (options.mode === 'write') {
      if (await isPreviousHandoverStore(db, friendId, requestedAccountId)) {
        return {
          ok: false,
          response: c.json({
            success: false,
            code: 'chart_from_previous_store',
            error: options.previousStoreError ?? '引き継ぎ前の店舗の記録は変更できません',
          }, 409),
        };
      }
      return { ok: false, response: c.json({ success: false, error: '友だちが見つかりません' }, 404) };
    }
    if (options.mode === 'read') {
      return { ok: false, response: c.json({ success: false, error: '友だちが見つかりません' }, 404) };
    }
    if (!await isPreviousHandoverStore(db, friendId, requestedAccountId)) {
      return { ok: false, response: c.json({ success: false, error: '友だちが見つかりません' }, 404) };
    }
  }

  const tenantId = c.get('impersonation')?.tenantId ?? friend.tenant_id ?? staff?.tenantId ?? DEFAULT_TENANT_ID;
  return {
    ok: true,
    scope: {
      friendId,
      currentAccountId,
      currentAccountName: friend.account_name ?? '',
      tenantId,
    },
  };
}

/** 退会・個人列消去対象に入っていない現役店舗・現役友だちであることを単一 SQL 内で確認する条件句。 */
export function liveFriendAndTenantWhereSql(
  friendParam: string,
  accountParam: string,
  purgeNowParam: string,
  purgeCutoffParam: string,
  retentionCutoffParam: string,
): string {
  return `EXISTS (
    SELECT 1 FROM friends f
      JOIN line_accounts la ON la.id = f.line_account_id
     WHERE f.id = ${friendParam}
       AND f.line_account_id = ${accountParam}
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
                    OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(${purgeNowParam}))
                  ) AND (
                    julianday(t.purge_requested_at) <= julianday(${purgeCutoffParam})
                    OR julianday(t.retention_anchor_at) < julianday(${retentionCutoffParam})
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
         AND (oa.id = 'customer-delete:friend_data:' || ${friendParam} OR oa.friend_id = ${friendParam})
    )`;
}

export interface SalonChartCursorPayload {
  v: string;
  c: string;
  a: string;
  r: number;
}

export function encodeSalonChartCursor(payload: SalonChartCursorPayload): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function decodeSalonChartCursor(raw: string): SalonChartCursorPayload | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || !/^[A-Za-z0-9_-]+$/.test(trimmed)) return null;
  try {
    const padded = trimmed.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((trimmed.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (typeof parsed.v !== 'string' || !isValidCalendarDate(parsed.v)) return null;
    if (typeof parsed.c !== 'string' || !parsed.c || parsed.c.length > 64) return null;
    if (typeof parsed.a !== 'string' || !parsed.a || parsed.a.length > 160) return null;
    if (typeof parsed.r !== 'number' || !Number.isSafeInteger(parsed.r) || parsed.r < 1) return null;
    return { v: parsed.v, c: parsed.c, a: parsed.a, r: parsed.r };
  } catch {
    return null;
  }
}

/** カルテ作成・更新の入力本文を検証し、不備があれば欄ごとの理由つきで422を返す。 */
export function validateSalonChartWriteInput(
  c: Context<Env>,
  body: Record<string, unknown>,
  options: { requireExpectedVersion: boolean },
): { ok: true; value: ValidatedSalonChartWriteInput } | { ok: false; response: Response } {
  const fields: ApiFieldErrors = {};
  let errorCode = 'validation_error';

  let expectedVersion: number | null = null;
  if (options.requireExpectedVersion) {
    if (typeof body.expectedVersion !== 'number' || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1) {
      fields.expectedVersion = '読み込んだ版の番号を指定してください';
      errorCode = 'missing_lock_version';
    } else {
      expectedVersion = body.expectedVersion;
    }
  }

  let visitDate = '';
  if (typeof body.visitDate !== 'string' || !body.visitDate.trim()) {
    fields.visitDate = '来店日を入力してください';
  } else if (!isValidCalendarDate(body.visitDate.trim())) {
    fields.visitDate = '来店日は実在する日付（YYYY-MM-DD）で指定してください';
  } else {
    visitDate = body.visitDate.trim();
  }

  let visitTimeLabel: string | null = null;
  if (body.visitTimeLabel !== undefined && body.visitTimeLabel !== null) {
    if (typeof body.visitTimeLabel !== 'string') {
      fields.visitTimeLabel = '来店時刻の形式を確認してください';
    } else {
      const trimmed = body.visitTimeLabel.trim();
      if (codePointLength(trimmed) > 40) {
        fields.visitTimeLabel = '来店時刻は40文字以内で入力してください';
      } else {
        visitTimeLabel = trimmed || null;
      }
    }
  }

  let bookingId: string | null = null;
  if (body.bookingId !== undefined && body.bookingId !== null) {
    if (typeof body.bookingId !== 'string') {
      fields.bookingId = '予約の指定を確認してください';
    } else {
      const trimmed = body.bookingId.trim();
      bookingId = trimmed || null;
    }
  }

  let staffId: string | null = null;
  if (body.staffId !== undefined && body.staffId !== null) {
    if (typeof body.staffId !== 'string') {
      fields.staffId = '担当スタッフの指定を確認してください';
    } else {
      const trimmed = body.staffId.trim();
      staffId = trimmed || null;
    }
  }

  let menuSummary = '';
  if (body.menuSummary !== undefined && body.menuSummary !== null) {
    if (typeof body.menuSummary !== 'string') {
      fields.menuSummary = 'メニューの形式を確認してください';
    } else if (codePointLength(body.menuSummary) > 200) {
      fields.menuSummary = 'メニューは200文字以内で入力してください';
    } else {
      menuSummary = body.menuSummary;
    }
  }

  let visibilityScope: SalonChartVisibilityScope = 'all_staff';
  if (body.visibilityScope !== undefined && body.visibilityScope !== null) {
    if (body.visibilityScope !== 'all_staff' && body.visibilityScope !== 'assigned_and_managers') {
      fields.visibilityScope = '公開範囲の指定を確認してください';
    } else {
      visibilityScope = body.visibilityScope;
    }
  }

  let treatmentSummary = '';
  if (typeof body.treatmentSummary !== 'string' || body.treatmentSummary.trim().length === 0) {
    fields.treatmentSummary = '施術内容を入力してください';
  } else if (codePointLength(body.treatmentSummary) > 4000) {
    fields.treatmentSummary = '施術内容は4,000文字以内で入力してください';
  } else {
    treatmentSummary = body.treatmentSummary;
  }

  let formulaNote = '';
  if (body.formulaNote !== undefined && body.formulaNote !== null) {
    if (typeof body.formulaNote !== 'string') {
      fields.formulaNote = '薬剤・配合の形式を確認してください';
    } else if (codePointLength(body.formulaNote) > 4000) {
      fields.formulaNote = '薬剤・配合は4,000文字以内で入力してください';
    } else {
      formulaNote = body.formulaNote;
    }
  }

  let nextProposal = '';
  if (body.nextProposal !== undefined && body.nextProposal !== null) {
    if (typeof body.nextProposal !== 'string') {
      fields.nextProposal = '次回の提案の形式を確認してください';
    } else if (codePointLength(body.nextProposal) > 2000) {
      fields.nextProposal = '次回の提案は2,000文字以内で入力してください';
    } else {
      nextProposal = body.nextProposal;
    }
  }

  let cautionNote = '';
  if (body.cautionNote !== undefined && body.cautionNote !== null) {
    if (typeof body.cautionNote !== 'string') {
      fields.cautionNote = 'この日の注意・引き継ぎの形式を確認してください';
    } else if (codePointLength(body.cautionNote) > 2000) {
      fields.cautionNote = 'この日の注意・引き継ぎは2,000文字以内で入力してください';
    } else {
      cautionNote = body.cautionNote;
    }
  }

  const photos: NormalizedSalonChartPhotoInput[] = [];
  const hasPhotos = body.photos !== undefined && body.photos !== null;
  const hasPhotoIds = body.photoIds !== undefined && body.photoIds !== null;
  if (hasPhotos && !Array.isArray(body.photos)) {
    fields.photos = '写真の指定を確認してください';
  } else if (!hasPhotos && hasPhotoIds && !Array.isArray(body.photoIds)) {
    fields.photos = '写真の指定を確認してください';
  } else {
    const rawList = hasPhotos
      ? (body.photos as unknown[])
      : hasPhotoIds
        ? (body.photoIds as unknown[])
        : [];
    if (rawList.length > SALON_CHART_MAX_PHOTOS) {
      fields.photos = `写真は最大${SALON_CHART_MAX_PHOTOS}枚まで添付できます`;
      errorCode = 'too_many_photos';
    } else {
      const seenIds = new Set<string>();
      for (const item of rawList) {
        if (typeof item === 'string') {
          const id = item.trim();
          if (!id) {
            fields.photos = '写真の指定を確認してください';
            break;
          }
          if (seenIds.has(id)) {
            fields.photos = '同じ写真を重複して指定することはできません';
            errorCode = 'duplicate_photo_id';
            break;
          }
          seenIds.add(id);
          photos.push({ id, caption: '' });
        } else if (item && typeof item === 'object' && !Array.isArray(item)) {
          const rec = item as Record<string, unknown>;
          const id = typeof rec.id === 'string' ? rec.id.trim() : '';
          if (!id) {
            fields.photos = '写真の指定を確認してください';
            break;
          }
          if (seenIds.has(id)) {
            fields.photos = '同じ写真を重複して指定することはできません';
            errorCode = 'duplicate_photo_id';
            break;
          }
          let caption = '';
          if (rec.caption !== undefined && rec.caption !== null) {
            if (typeof rec.caption !== 'string') {
              fields.photos = '写真の説明の形式を確認してください';
              break;
            }
            if (codePointLength(rec.caption) > 100) {
              fields.photos = '写真の説明は100文字以内で入力してください';
              errorCode = 'caption_too_long';
              break;
            }
            caption = rec.caption;
          }
          seenIds.add(id);
          photos.push({ id, caption });
        } else {
          fields.photos = '写真の指定を確認してください';
          break;
        }
      }
    }
  }

  const firstError = Object.values(fields)[0];
  if (firstError) {
    return {
      ok: false,
      response: inputError(
        c,
        { success: false, code: errorCode, error: firstError, fields },
        422,
      ),
    };
  }

  return {
    ok: true,
    value: {
      bookingId,
      staffId,
      visitDate,
      visitTimeLabel,
      menuSummary,
      visibilityScope,
      treatmentSummary,
      formulaNote,
      nextProposal,
      cautionNote,
      photos,
      expectedVersion,
    },
  };
}

export interface DbSalonChartRow {
  id: string;
  line_account_id: string;
  friend_id: string;
  booking_id: string | null;
  staff_id: string | null;
  visit_date: string;
  visit_time_label: string | null;
  menu_summary: string;
  visibility_scope: SalonChartVisibilityScope;
  treatment_summary: string;
  formula_note: string;
  next_proposal: string;
  caution_note: string;
  lifecycle_status: 'active' | 'archiving' | 'archived';
  lock_version: number;
  created_by_staff_id: string | null;
  updated_by_staff_id: string | null;
  created_at: string;
  updated_at: string;
  account_name: string | null;
  staff_name: string | null;
  staff_deleted_at: string | null;
  staff_is_active: number | null;
}

export async function loadSalonChartRowById(
  db: D1Database,
  friendId: string,
  chartId: string,
): Promise<DbSalonChartRow | null> {
  return db.prepare(
    `SELECT c.id,
            c.line_account_id,
            c.friend_id,
            c.booking_id,
            c.staff_id,
            c.visit_date,
            c.visit_time_label,
            c.menu_summary,
            c.visibility_scope,
            c.treatment_summary,
            c.formula_note,
            c.next_proposal,
            c.caution_note,
            c.lifecycle_status,
            c.lock_version,
            c.created_by_staff_id,
            c.updated_by_staff_id,
            c.created_at,
            c.updated_at,
            la.name AS account_name,
            COALESCE(NULLIF(trim(s.display_name), ''), s.name) AS staff_name,
            s.deleted_at AS staff_deleted_at,
            s.is_active AS staff_is_active
       FROM salon_visit_charts c
       LEFT JOIN line_accounts la ON la.id = c.line_account_id
       LEFT JOIN staff s ON s.id = c.staff_id
      WHERE c.id = ?1
        AND c.friend_id = ?2`,
  ).bind(chartId, friendId).first<DbSalonChartRow>();
}

export async function loadBookingSummaryForFriend(
  db: D1Database,
  friendId: string,
  bookingId: string,
  currentAccountId: string,
  staff: AuthenticatedStaff | undefined,
): Promise<SalonChartBookingSummary | null> {
  const row = await db.prepare(
    `SELECT b.id,
            b.line_account_id,
            b.starts_at,
            b.ends_at,
            b.status,
            b.staff_id,
            b.menu_snapshot_json,
            m.name AS menu_name,
            COALESCE(NULLIF(trim(s.display_name), ''), s.name) AS staff_name,
            s.deleted_at AS staff_deleted_at,
            s.is_active AS staff_is_active,
            EXISTS (
              SELECT 1 FROM salon_visit_charts c
               WHERE c.line_account_id = b.line_account_id
                 AND c.booking_id = b.id
                 AND c.lifecycle_status <> 'archived'
            ) AS has_chart
       FROM bookings b
       LEFT JOIN menus m ON m.id = b.menu_id
       LEFT JOIN staff s ON s.id = b.staff_id
      WHERE b.id = ?1
        AND b.friend_id = ?2`,
  ).bind(bookingId, friendId).first<{
    id: string;
    line_account_id: string;
    starts_at: string;
    ends_at: string;
    status: string;
    staff_id: string | null;
    menu_snapshot_json: string | null;
    menu_name: string | null;
    staff_name: string | null;
    staff_deleted_at: string | null;
    staff_is_active: number | null;
    has_chart: number;
  }>();
  if (!row) return null;

  let snapshotMenuName: string | null = null;
  if (row.menu_snapshot_json) {
    try {
      const parsed = JSON.parse(row.menu_snapshot_json) as Record<string, unknown>;
      if (typeof parsed.name === 'string' && parsed.name.trim()) {
        snapshotMenuName = parsed.name.trim();
      }
    } catch {
      snapshotMenuName = null;
    }
  }
  const { visitDate, visitTimeLabel } = formatBookingJstVisitDefaults(row.starts_at, row.ends_at);
  const isFromPreviousStore = row.line_account_id !== currentAccountId;
  const activeSelectableStaffId = !isFromPreviousStore
    && row.staff_id
    && row.staff_deleted_at === null
    && row.staff_is_active === 1
    ? row.staff_id
    : null;

  return {
    id: row.id,
    lineAccountId: row.line_account_id,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    visitDate,
    visitTimeLabel,
    staffId: activeSelectableStaffId,
    staffName: row.staff_name ?? null,
    menuName: snapshotMenuName ?? row.menu_name ?? null,
    status: row.status,
    isFromPreviousStore,
    canCreateChart: !isFromPreviousStore && canEditSalonCharts(staff) && Number(row.has_chart ?? 0) === 0,
  };
}

/** 確定添付済みの現役写真だけを読み込み、詳細応答の形に整える。未添付や予約中の写真は一切混ぜない。 */
export async function hydrateSalonChartDetail(
  db: D1Database,
  row: DbSalonChartRow,
  currentAccountId: string,
  staff: AuthenticatedStaff | undefined,
  options: { canEditChart: boolean },
): Promise<SalonChartDetailItem> {
  const [photosResult, bookingSummary] = await Promise.all([
    db.prepare(
      `SELECT p.id,
              p.filename,
              p.caption,
              p.mime_type,
              p.size_bytes,
              p.sort_order,
              p.created_at,
              s.status AS scan_status
         FROM salon_visit_chart_photos p
         LEFT JOIN media_file_scans s ON s.id = p.scan_id
        WHERE p.chart_id = ?1
          AND p.line_account_id = ?2
          AND p.friend_id = ?3
          AND p.purge_status = 'active'
          AND p.deleted_at IS NULL
        ORDER BY p.sort_order ASC, p.id ASC`,
    ).bind(row.id, row.line_account_id, row.friend_id).all<{
      id: string;
      filename: string;
      caption: string;
      mime_type: 'image/jpeg' | 'image/png' | 'image/webp';
      size_bytes: number;
      sort_order: number;
      created_at: string;
      scan_status: string | null;
    }>(),
    row.booking_id
      ? loadBookingSummaryForFriend(db, row.friend_id, row.booking_id, currentAccountId, staff)
      : Promise.resolve(null),
  ]);

  const isFromPreviousStore = row.line_account_id !== currentAccountId;
  const previousStore = isFromPreviousStore ? formatPreviousStoreLabel(row.account_name) : null;
  const staffIsRetired = row.staff_id !== null && (row.staff_deleted_at !== null || row.staff_is_active !== 1);

  const photos: SalonChartAttachedPhotoItem[] = (photosResult.results ?? []).map((p) => {
    const scanStatus: SalonChartPhotoScanStatus =
      p.scan_status === 'clean'
      || p.scan_status === 'pending'
      || p.scan_status === 'quarantined'
      || p.scan_status === 'rejected'
        ? p.scan_status
        : 'pending';
    return {
      id: p.id,
      filename: p.filename,
      caption: p.caption,
      mimeType: p.mime_type,
      sizeBytes: Number(p.size_bytes),
      sortOrder: Number(p.sort_order),
      scanStatus,
      contentPath: `/api/salon-chart-photos/${p.id}/content`,
      createdAt: p.created_at,
    };
  });

  return {
    id: row.id,
    friendId: row.friend_id,
    lineAccountId: row.line_account_id,
    accountName: row.account_name ?? '',
    isFromPreviousStore,
    previousStoreName: previousStore?.name ?? null,
    previousStoreLabel: previousStore?.label ?? null,
    bookingId: row.booking_id,
    bookingSummary,
    staffId: row.staff_id,
    staffName: row.staff_name,
    staffIsRetired,
    visitDate: row.visit_date,
    visitTimeLabel: row.visit_time_label,
    menuSummary: row.menu_summary,
    visibilityScope: row.visibility_scope,
    treatmentSummary: row.treatment_summary,
    formulaNote: row.formula_note,
    nextProposal: row.next_proposal,
    cautionNote: row.caution_note,
    photos,
    lockVersion: Number(row.lock_version),
    canEdit: !isFromPreviousStore && options.canEditChart && canEditSalonCharts(staff),
    canArchive: canArchiveSalonCharts(staff),
    createdByStaffId: row.created_by_staff_id,
    updatedByStaffId: row.updated_by_staff_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
