import type { StaffMember } from '@line-crm/shared'
import { extractApiErrorMessage } from '@/lib/api/transport/errors'
import { effectiveStaffRole, readStaffIdentity } from '@/lib/staff-identity-state'
import { readPermissionSessionSnapshot } from '@/lib/session-snapshot'
import {
  describeApiFailure,
  isApiErrorInstance,
  isForbidden,
  loadFailureCopy,
  loadFailureNotice,
  permissionDeniedMessage,
  withPermissionFailure,
  type PermissionScope,
} from './api-error-message'
import { PERMISSION_LOCK_REASON } from './permission-lock'

/**
 * 本人がすでにその範囲の権限を持つ役割（全社オーナー・統括管理者など）である場合に、
 * 自分自身への依頼を出さずに範囲や権限の確認を促す 403 文。
 */
export const SELF_SCOPE_FORBIDDEN_MESSAGE = 'この操作の権限がありません。権限や対象範囲を確認してください。'

export type RoleForbiddenIdentity = Pick<
  StaffMember,
  'role' | 'accountScope' | 'hqRole' | 'readOnly' | 'roleBundle'
> | null | undefined

export interface RoleForbiddenOptions {
  /** 統括（全社）の権限を持つか。identity を渡さない場合の補助フラグ。 */
  tenantWide?: boolean
  /** 判定に使う本人情報（hqRole・accountScope・readOnly など）。未指定時は readStaffIdentity() から一致する控えを参照する。 */
  identity?: RoleForbiddenIdentity
  /** 代理ログイン情報。未指定時は readPermissionSessionSnapshot() を参照する。 */
  impersonation?: { mode?: string | null } | null
  /** サーバーから受け取った 403 エラー。汎用 FORBIDDEN 以外の理由 code があれば役割の文より先に使う。 */
  error?: unknown
}

function resolveIdentity(role: string | null | undefined, options?: RoleForbiddenOptions): RoleForbiddenIdentity {
  if (options?.identity !== undefined) return options.identity
  const cached = readStaffIdentity()
  if (!cached) return null
  if (role == null || role === '') return cached
  const effective = effectiveStaffRole(cached)
  return cached.role === role || effective === role ? cached : null
}

function resolveImpersonation(options?: RoleForbiddenOptions): { mode?: string | null } | null {
  if (options?.impersonation !== undefined) return options.impersonation
  return readPermissionSessionSnapshot()?.impersonation ?? null
}

const FORBIDDEN_CODE_MESSAGES: Record<string, string> = {
  TENANT_DATA_PURGED: 'この会社のデータは削除済みです。運営にお問い合わせください。',
  TENANT_SUSPENDED: '契約先の利用が停止されています。運営にお問い合わせください。',
  IMPERSONATION_SEND_BLOCKED: PERMISSION_LOCK_REASON.impersonationSend,
  SELF_APPROVAL: '自分の依頼は自分で承認・差し戻しできません。別の人に頼んでください。',
  approval_required: 'お申し込みを確認中です。承認のご案内をお待ちください。',
}

/**
 * サーバーが汎用 `FORBIDDEN` 以外の操作ごとの理由コード（`code`）を返したときはそれを優先する。
 * 本文の安全検査（`extractApiErrorMessage`）に通る日本語本文があればそれを使い、
 * 403 本文が省略されている場合は既知の `code` の日本語案内を返す。
 */
export function specificForbiddenDetail(err: unknown): string {
  if (!isApiErrorInstance(err) || err.status !== 403) return ''
  if (!err.code || err.code === 'FORBIDDEN') return ''
  const detail = extractApiErrorMessage(JSON.stringify({ error: err.message }), 400)
  if (/[ぁ-んァ-ヶ一-龠]/u.test(detail)) return detail
  if (Object.prototype.hasOwnProperty.call(FORBIDDEN_CODE_MESSAGES, err.code)) {
    return FORBIDDEN_CODE_MESSAGES[err.code]
  }
  return ''
}

/**
 * 画面が把握している本人の権限情報（`role` に加え `hqRole`・`accountScope`・`readOnly`・代理ログイン状態）と、
 * Worker の必要権限（`scope`）から 403 の案内文を選ぶ。
 *
 * - `ops`（運営専用）は店舗・統括の役割に関わらず「運営に頼んでください。」を保つ。
 * - 運営の閲覧代理ログイン（`impersonation.mode === 'read'`）中は代理ログインの案内を返す。
 * - 対象店舗が限られたユーザー（`accountScope === 'accounts'`）は `owner` でも統括権限を持たないため、
 *   `hq` スコープでは「統括の管理者に頼んでください。」を返す。
 * - 統括の操作権限を持つ担当者（`staff` かつ `hqRole === 'operator'`・読み取り専用でない・全社範囲）は、
 *   店舗業務では管理者相当のため「オーナーに頼んでください。」、統括業務では確認案内（ただし管理者専用の
 *   `tenantWide: false` では「統括の管理者に頼んでください。」）を返す。
 * - 通常の `staff`・`hqRole === 'viewer'`・`viewer`・未確認では共通の文（`permissionDeniedMessage(scope)`）をそのまま返す。
 */
export function forbiddenMessageForRole(
  role: string | null | undefined,
  scope: PermissionScope = 'store',
  options?: RoleForbiddenOptions,
): string {
  const specific = specificForbiddenDetail(options?.error)
  if (specific) return specific

  if (scope === 'ops') return permissionDeniedMessage('ops')

  const impersonation = resolveImpersonation(options)
  if (impersonation?.mode === 'read') return PERMISSION_LOCK_REASON.impersonation

  const identity = resolveIdentity(role, options)
  const effectiveRole = identity ? effectiveStaffRole(identity) : (role || null)
  const accountLimited = identity?.accountScope === 'accounts'
  const isHqOperator = effectiveRole === 'staff'
    && identity?.hqRole === 'operator'
    && !identity.readOnly
    && identity.roleBundle !== 'view_only'
    && !accountLimited
  const hasTenantScope = accountLimited
    ? false
    : options?.tenantWide !== undefined
      ? options.tenantWide
      : identity
        ? identity.accountScope !== 'accounts'
        : effectiveRole === 'owner'

  if (effectiveRole === 'owner') {
    if (scope === 'hq') return hasTenantScope ? SELF_SCOPE_FORBIDDEN_MESSAGE : permissionDeniedMessage('hq')
    return SELF_SCOPE_FORBIDDEN_MESSAGE
  }
  if (effectiveRole === 'admin') {
    if (scope === 'hq') return hasTenantScope ? SELF_SCOPE_FORBIDDEN_MESSAGE : permissionDeniedMessage('hq')
    return permissionDeniedMessage('owner')
  }
  if (isHqOperator) {
    if (scope === 'hq') {
      return options?.tenantWide === false ? permissionDeniedMessage('hq') : SELF_SCOPE_FORBIDDEN_MESSAGE
    }
    return permissionDeniedMessage('owner')
  }
  return permissionDeniedMessage(scope)
}

export function describeApiFailureForRole(
  err: unknown,
  action: string,
  role: string | null | undefined,
  scope: PermissionScope = 'store',
  options?: RoleForbiddenOptions,
): string {
  if (isForbidden(err)) {
    return specificForbiddenDetail(err) || forbiddenMessageForRole(role, scope, options)
  }
  return describeApiFailure(err, action, { scope })
}

export function withPermissionFailureForRole(
  err: unknown,
  fallback: string,
  role: string | null | undefined,
  scope: PermissionScope = 'store',
  options?: RoleForbiddenOptions,
): string {
  if (isForbidden(err)) {
    return specificForbiddenDetail(err) || forbiddenMessageForRole(role, scope, options)
  }
  return withPermissionFailure(err, fallback, scope)
}

export function loadFailureCopyForRole(
  err: unknown,
  target: string,
  role: string | null | undefined,
  scope: PermissionScope = 'store',
  options?: RoleForbiddenOptions,
): { title: string; description: string; retryable: boolean } {
  const base = loadFailureCopy(err, target, scope)
  if (!isForbidden(err)) return base
  return { ...base, description: specificForbiddenDetail(err) || forbiddenMessageForRole(role, scope, options) }
}

export function loadFailureNoticeForRole(
  err: unknown,
  target: string,
  role: string | null | undefined,
  scope: PermissionScope = 'store',
  options?: RoleForbiddenOptions,
): string {
  if (!isForbidden(err)) return loadFailureNotice(err, target, scope)
  const view = loadFailureCopyForRole(err, target, role, scope, options)
  return `${view.title}。${view.description}`
}
