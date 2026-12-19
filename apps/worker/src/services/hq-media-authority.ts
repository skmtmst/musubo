import type { MiddlewareHandler } from 'hono';
import { hqRoleForStaff } from '@line-crm/shared';
import { getStaffById } from '@line-crm/db';
import type { Env } from '../worker-env.js';

/** 統括権限は認証情報と現在の所属の両方で確認する。店限定管理者は含めない。 */
export const requireHqMediaAuthority: MiddlewareHandler<Env> = async (c, next) => {
  const staff = c.get('staff');
  if (!staff?.tenantId || staff.assignedLineAccountId) return c.json({ success: false, error: '統括の権限が必要です' }, 403);
  const member = await getStaffById(c.env.DB, staff.id);
  const safe = ['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
  if (!member || member.is_active !== 1 || member.tenant_id !== staff.tenantId || member.account_scope === 'accounts' || member.assigned_line_account_id != null || member.role !== staff.role
    || !(['owner', 'admin'].includes(member.role) || member.role === 'staff' && ['operator', 'viewer'].includes(hqRoleForStaff(member) ?? ''))
    || !safe && (staff.readOnly || member.access_level === 'read_only' || hqRoleForStaff(member) === 'viewer' || c.get('impersonation'))) {
    return c.json({ success: false, error: '統括の権限が必要です' }, 403);
  }
  return next();
};
