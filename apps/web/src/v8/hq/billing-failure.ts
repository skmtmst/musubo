import { ApiError } from '@/lib/api'
import { effectiveStaffRole, readStaffIdentity } from '@/lib/staff-identity-state'
import { readPermissionSessionSnapshot } from '@/lib/session-snapshot'
import {
  isForbidden,
  japaneseDetailOf,
  permissionDeniedMessage,
  type PermissionScope,
} from '@/components/shared/api-error-message'
import {
  SELF_SCOPE_FORBIDDEN_MESSAGE,
  describeApiFailureForRole,
  forbiddenMessageForRole,
  specificForbiddenDetail,
  type RoleForbiddenIdentity,
  type RoleForbiddenOptions,
} from '@/components/shared/role-forbidden-message'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'

/**
 * M023/M024：課金の操作失敗の言い換え。
 *
 * Stripe への輸送失敗はサーバが 502 にして返す。画面では内部文
 * （`API error: 502`）を出さず、決済サービスの案内にする。
 * 管理画面（app/hq/billing/failure-message.ts）の写し（src/v8 から @/app は読めない）。
 */
export const BILLING_UNREACHABLE = '決済サービスにつながりませんでした。少し待って、もう一度お試しください。'
export const BILLING_CHECKOUT_FORBIDDEN = 'プランの申込はオーナーか管理者だけができます。オーナーか管理者の方に操作してもらってください。'
export const BILLING_PORTAL_FORBIDDEN = '支払い方法の管理はオーナーか管理者だけができます。オーナーか管理者の方に操作してもらってください。'

export interface BillingFailureOptions extends RoleForbiddenOptions {
  role?: string | null
  scope?: PermissionScope
}

function resolveBillingIdentity(role: string | null | undefined, options?: BillingFailureOptions): RoleForbiddenIdentity {
  if (options?.identity !== undefined) return options.identity
  const cached = readStaffIdentity()
  if (!cached) return null
  if (role == null || role === '') return cached
  const effective = effectiveStaffRole(cached)
  return cached.role === role || effective === role ? cached : null
}

export function billingFailureMessage(
  caught: unknown,
  action: string,
  forbidden: string,
  options?: BillingFailureOptions,
): string {
  if (caught instanceof ApiError && caught.status === 502) return BILLING_UNREACHABLE
  if (isForbidden(caught)) {
    const specific = specificForbiddenDetail(caught)
    if (specific) return specific

    const impersonation = options?.impersonation !== undefined
      ? options.impersonation
      : readPermissionSessionSnapshot()?.impersonation ?? null
    if (impersonation?.mode === 'read') return PERMISSION_LOCK_REASON.impersonation

    const scope: PermissionScope = options?.scope ?? 'hq'
    const identity = resolveBillingIdentity(options?.role, options)
    const effectiveRole = identity ? effectiveStaffRole(identity) : (options?.role || null)
    const accountLimited = identity?.accountScope === 'accounts'
    const hasTenantScope = accountLimited
      ? false
      : options?.tenantWide !== undefined
        ? options.tenantWide
        : identity
          ? identity.accountScope !== 'accounts'
          : effectiveRole === 'owner'

    if (scope === 'owner') {
      if (effectiveRole === 'owner') {
        return hasTenantScope ? SELF_SCOPE_FORBIDDEN_MESSAGE : permissionDeniedMessage('hq')
      }
      return forbidden || forbiddenMessageForRole(options?.role, 'owner', options)
    }

    if (effectiveRole === 'owner' || effectiveRole === 'admin') {
      return hasTenantScope ? SELF_SCOPE_FORBIDDEN_MESSAGE : permissionDeniedMessage('hq')
    }

    return forbidden || forbiddenMessageForRole(options?.role, scope, options)
  }
  return japaneseDetailOf(caught) || describeApiFailureForRole(caught, action, options?.role, options?.scope ?? 'hq', options)
}
