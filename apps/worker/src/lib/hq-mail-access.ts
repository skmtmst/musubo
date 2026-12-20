import { getStaffById } from '@line-crm/db';
import { DEFAULT_TENANT_ID, hqRoleForStaff } from '@line-crm/shared';
import type { Context, MiddlewareHandler } from 'hono';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { getVisibleLineAccountScope, type VisibleLineAccountScope } from '../services/account-access.js';

export const HQ_MAIL_FORBIDDEN_ERROR = '共有メールは統括の権限があるメンバーだけが利用できます';
export const HQ_MAIL_READ_ONLY_ERROR = '閲覧のみの権限では変更操作を実行できません';

/**
 * 統括の役割を持つスタッフかどうか。
 * 店舗割り当てがある人や、統括ロールを持たない通常スタッフは対象外。
 */
export function hasHqMailRole(staff: AuthenticatedStaff | undefined): boolean {
  if (!staff) return false;
  if (staff.assignedLineAccountId != null) return false;
  if (staff.role === 'owner' || staff.role === 'admin') return true;
  return staff.role === 'staff' && (staff.hqRole === 'operator' || staff.hqRole === 'viewer');
}

/**
 * 共有メール（どの店にもひもづかない問い合わせメール）の閲覧可否。
 * 既定統括に属し、店舗限定でない統括メンバーだけに許可する。
 */
export function canReadHqSharedEmail(
  staff: AuthenticatedStaff | undefined,
  scope: Pick<VisibleLineAccountScope, 'canSeeUnassigned'>,
): boolean {
  return Boolean(scope.canSeeUnassigned && hasHqMailRole(staff));
}

export function canWriteHqSharedEmail(
  staff: AuthenticatedStaff | undefined,
  scope: Pick<VisibleLineAccountScope, 'canSeeUnassigned'>,
): boolean {
  return canReadHqSharedEmail(staff, scope) && !staff?.readOnly && staff?.hqRole !== 'viewer';
}

export type HqMailAccessResult =
  | { ok: true; staff: AuthenticatedStaff; scope: VisibleLineAccountScope; readOnly: boolean }
  | { ok: false; status: 403; error: string };

/**
 * 統括専用の共有メール API のサーバー側認可。
 * 店舗限定・統括外のスタッフ・別統括・無効ユーザー・閲覧のみの更新を 403 で拒否する。
 */
export async function verifyHqMailAccess(
  db: D1Database,
  staff: AuthenticatedStaff | undefined,
  mode: 'read' | 'write',
): Promise<HqMailAccessResult> {
  if (!staff || !hasHqMailRole(staff)) {
    return { ok: false, status: 403, error: HQ_MAIL_FORBIDDEN_ERROR };
  }
  const [scope, member] = await Promise.all([
    getVisibleLineAccountScope(db, staff),
    staff.id && staff.id !== 'env-owner'
      ? getStaffById(db, staff.id)
      : Promise.resolve(null),
  ]);
  if (!scope.canSeeUnassigned) {
    return { ok: false, status: 403, error: HQ_MAIL_FORBIDDEN_ERROR };
  }
  if (staff.id !== 'env-owner' && !member) return {ok:false,status:403,error:HQ_MAIL_FORBIDDEN_ERROR};
  if (member && ((member.tenant_id ?? DEFAULT_TENANT_ID) !== DEFAULT_TENANT_ID || (member.role !== 'owner' && member.role !== 'admin' && !hqRoleForStaff(member)) || !member.is_active || member.account_scope === 'accounts' || member.assigned_line_account_id != null)) {
    return { ok: false, status: 403, error: HQ_MAIL_FORBIDDEN_ERROR };
  }
  const readOnly = Boolean(staff.readOnly || staff.hqRole === 'viewer' || (member && hqRoleForStaff(member) === 'viewer') || member?.access_level === 'read_only');
  if (mode === 'write' && readOnly) {
    return { ok: false, status: 403, error: HQ_MAIL_READ_ONLY_ERROR };
  }
  return { ok: true, staff, scope, readOnly };
}

export function requireHqMailAccess(mode: 'read' | 'write'): MiddlewareHandler<Env> {
  return async (c: Context<Env>, next) => {
    const access = await verifyHqMailAccess(c.env.DB, c.get('staff'), mode);
    if (!access.ok) {
      return c.json({ success: false, error: access.error }, access.status);
    }
    return next();
  };
}
