import { recordAuditEvent, type StaffMember } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import type { Env } from '../worker-env.js';
import { sendPlainMail } from './plain-mail.js';
import { permissionChangedMailHtml } from './musubo-notice-mails.js';

/**
 * ユーザー管理のメール通知「ログイン・権限変更」（security）がオンか。
 * 未設定・読めない値はオン（初期値）。オフにした人にだけ送らない。
 */
export function securityEmailEnabled(preferencesJson: string | null | undefined): boolean {
  if (!preferencesJson) return true;
  try {
    const parsed = JSON.parse(preferencesJson) as Record<string, { email?: unknown } | undefined>;
    return parsed?.security?.email !== false;
  } catch {
    return true;
  }
}

/** 役割・見せる範囲・担当の店だけを比べる。名前や通知設定の変更は「権限の変更」に数えない。 */
export function staffAccessSnapshot(staff: {
  role: unknown; roleBundle?: unknown; hqRole?: unknown; permissionScope?: unknown; emailMask?: unknown;
  accountScope?: unknown; scopedLineAccountIds?: unknown; assignedLineAccountId?: unknown; canAccessDescendantAccounts?: unknown;
}): string {
  return JSON.stringify([
    staff.role, staff.roleBundle ?? null, staff.hqRole ?? null, staff.permissionScope ?? null, staff.emailMask ?? null,
    staff.accountScope ?? null, staff.scopedLineAccountIds ?? null, staff.assignedLineAccountId ?? null,
    staff.canAccessDescendantAccounts ?? null,
  ]);
}

/**
 * 役割・見せる範囲が変わった本人へメールで知らせる。
 * 検証・試験の環境では送らず、送ったことを記録だけする（ログインの知らせと同じ）。
 * 通知の失敗で保存自体は止めない。
 */
export async function notifyStaffAccessChanged(
  env: Env['Bindings'],
  staff: Pick<StaffMember, 'id' | 'name' | 'email' | 'tenant_id' | 'notification_preferences' | 'is_active'>,
): Promise<'sent' | 'simulated' | 'skipped'> {
  if (!staff.is_active || !securityEmailEnabled(staff.notification_preferences)) return 'skipped';
  try {
    if (env.DEPLOY_ENV === 'staging' || env.DEPLOY_ENV === 'test') {
      await recordAuditEvent(env.DB, {
        category: 'auth', action: 'auth.permission_notice.simulated', actorPrincipalId: staff.id,
        tenantId: staff.tenant_id ?? null, targetKind: 'staff', targetId: staff.id, result: 'success', retentionClass: 'security',
      });
      return 'simulated';
    }
    if (!staff.email) return 'skipped';
    const at = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
    await sendPlainMail(env, {
      to: staff.email,
      subject: '【musubo】あなたの権限が変わりました',
      body: [
        `${staff.name} 様`,
        '',
        'musubo の管理画面で、あなたの役割または見せる範囲が変わりました。',
        `日時: ${at}`,
        '',
        '心当たりがない場合は、管理者へ連絡してください。',
      ].join('\n'),
      html: permissionChangedMailHtml({ name: staff.name, at }),
    });
    return 'sent';
  } catch (error) {
    logger.error('staff_security_notice.permission_change_failed');
    return 'skipped';
  }
}
