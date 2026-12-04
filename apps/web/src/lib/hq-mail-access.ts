import type { StaffMember } from '@line-crm/shared'

/**
 * 統括の共有メール画面（/hq/mail）を閲覧できるか。
 * 店舗限定でない統括メンバー（オーナー・管理者・統括担当者・統括閲覧者）だけに許可する。
 */
export function canViewHqMail(
  identity: Pick<StaffMember, 'role' | 'accountScope' | 'hqRole' | 'assignedLineAccountId'> | null | undefined,
): boolean {
  if (!identity) return false
  if (identity.accountScope !== 'all') return false
  if (identity.assignedLineAccountId != null) return false
  if (identity.role === 'owner' || identity.role === 'admin') return true
  return identity.role === 'staff' && (identity.hqRole === 'operator' || identity.hqRole === 'viewer')
}

/**
 * 統括の共有メールで返信・対応状況・担当・内部メモを変更できるか。
 * 閲覧のみ（readOnly / view_only / hqRole === 'viewer'）と閲覧代理ログイン中は不可。
 */
export function canOperateHqMail(
  identity: Pick<StaffMember, 'role' | 'accountScope' | 'hqRole' | 'assignedLineAccountId' | 'readOnly' | 'roleBundle'> | null | undefined,
  readingImpersonation = false,
): boolean {
  if (!canViewHqMail(identity)) return false
  if (readingImpersonation) return false
  if (identity?.readOnly || identity?.roleBundle === 'view_only' || identity?.hqRole === 'viewer') return false
  return true
}
