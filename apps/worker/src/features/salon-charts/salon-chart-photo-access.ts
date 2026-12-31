import { DEFAULT_TENANT_ID, jstCalendar } from '@line-crm/shared';
import {
  auditDeviceFamily,
  maskAuditIp,
  recordSalonChartAudit,
  type SalonChartAuditInput,
} from '@line-crm/db';
import type { Context } from 'hono';
import type { AuthenticatedStaff } from '../../middleware/auth/principal/auth.js';
import { sha256Hex } from '../../middleware/auth/credentials/auth.js';
import type { Env } from '../../worker-env.js';

export const SALON_CHART_VIEW_SOURCE_KIND = 'salon_chart_view';

/** 友だち機能の閲覧権限（閲覧のみ・統括閲覧を含む）を判定する。 */
export function canViewSalonCharts(staff: AuthenticatedStaff | undefined): boolean {
  if (!staff) return false;
  if (staff.role === 'owner' || staff.role === 'admin') return true;
  if (staff.hqRole === 'operator' || staff.hqRole === 'viewer') return true;
  return (
    staff.permissionKeys?.includes('/friends') === true
    || staff.viewPermissionKeys?.includes('/friends') === true
  );
}

/** 友だち機能の編集権限（閲覧のみ・統括閲覧を除外）を判定する。 */
export function canEditSalonCharts(staff: AuthenticatedStaff | undefined): boolean {
  if (!staff || staff.readOnly) return false;
  if (staff.hqRole === 'viewer') return false;
  if (staff.role === 'owner' || staff.role === 'admin') return true;
  if (staff.hqRole === 'operator') return true;
  return staff.permissionKeys?.includes('/friends') === true;
}

/** 記録単位の限定範囲を管理権限・統括権限で閲覧できるかを判定する。 */
export function canBypassAssignedChartRestriction(staff: AuthenticatedStaff): boolean {
  return (
    staff.role === 'owner'
    || staff.role === 'admin'
    || staff.hqRole === 'operator'
    || staff.hqRole === 'viewer'
  );
}

/** ログイン担当者が現在の店舗で対象カルテの担当スタッフ本人に紐づくかを照合する。 */
export async function isAssignedSalonChartStaffSelf(
  db: D1Database,
  chartStaffId: string | null,
  currentAccountId: string,
  staffMemberId: string,
  friendId?: string,
): Promise<boolean> {
  if (!chartStaffId || !staffMemberId) return false;
  if (friendId) {
    const matched = await db.prepare(
      `SELECT 1
         FROM staff s
        WHERE s.id = ?1
          AND s.line_account_id = ?2
          AND s.deleted_at IS NULL
          AND s.is_active = 1
          AND s.staff_member_id = ?3
          AND EXISTS (
            SELECT 1 FROM friends f_guard
             WHERE f_guard.id = ?4
               AND f_guard.line_account_id = ?2
          )
        LIMIT 1`,
    ).bind(chartStaffId, currentAccountId, staffMemberId, friendId).first();
    return Boolean(matched);
  }
  const matched = await db.prepare(
    `SELECT 1
       FROM staff s
      WHERE s.id = ?1
        AND s.line_account_id = ?2
        AND s.deleted_at IS NULL
        AND s.is_active = 1
        AND s.staff_member_id = ?3
      LIMIT 1`,
  ).bind(chartStaffId, currentAccountId, staffMemberId).first();
  return Boolean(matched);
}

/** 日本時間の1時間枠で閲覧監査を1行へ集約するための安定キーを組み立てる。 */
export async function buildSalonChartViewSourceId(
  lineAccountId: string,
  actorId: string,
  targetKind: 'note' | 'chart' | 'photo',
  targetId: string,
  at: Date = new Date(),
): Promise<string> {
  const jst = jstCalendar(at);
  const hourBucket = `${String(jst.getUTCFullYear()).padStart(4, '0')}${String(jst.getUTCMonth() + 1).padStart(2, '0')}${String(jst.getUTCDate()).padStart(2, '0')}${String(jst.getUTCHours()).padStart(2, '0')}`;
  const raw = `${lineAccountId}:${actorId}:${targetKind}:${targetId}:${hourBucket}`;
  if (raw.length <= 160) return raw;
  return `v1:${await sha256Hex(raw)}`;
}

/** リクエスト文脈から単一監査関数へ渡す共通メタデータを添えて記録する。 */
export async function writeSalonChartRequestAudit(
  c: Context<Env>,
  input: Omit<
    SalonChartAuditInput,
    'tenantId' | 'category' | 'actorPrincipalId' | 'actorRole' | 'requestTraceId' | 'ipPrefix' | 'deviceFamily'
  >,
): Promise<void> {
  const staff = c.get('staff');
  const tenantId = c.get('impersonation')?.tenantId ?? staff?.tenantId ?? DEFAULT_TENANT_ID;
  await recordSalonChartAudit(c.env.DB, {
    ...input,
    tenantId,
    category: 'business',
    actorPrincipalId: staff?.id ?? null,
    actorRole: staff?.role ?? null,
    requestTraceId: c.req.header('cf-ray') ?? c.req.header('x-request-id') ?? null,
    ipPrefix: maskAuditIp(c.req.header('cf-connecting-ip')),
    deviceFamily: auditDeviceFamily(c.req.header('user-agent')),
  });
}
