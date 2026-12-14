'use client'

import { useState } from 'react'
import { useAccount } from '@/contexts/account-context'
import { effectiveStaffRole, useStaffIdentity } from '@/lib/staff-role'
import { readStaffIdentity } from '@/lib/staff-identity-state'
import type { LineAccount, StaffMember } from '@line-crm/shared'

function validAccountId(account: Pick<LineAccount, 'id'> | null | undefined): string | null {
  return account && typeof account.id === 'string' && account.id.trim().length > 0 ? account.id : null
}

/** 対象は役割にかかわらず、利用者が明示してから読み取る。 */
export function initialEmergencyTarget(_role: StaffMember['role'] | null, _selectedId: string | null, _accounts: Pick<LineAccount, 'id'>[]): string {
  // 以前の呼び出し元と同じ署名を保ち、現在のアカウントからは初期対象を推定しない。
  void _role; void _selectedId; void _accounts
  return ''
}

export function useEmergencyTarget(accounts: LineAccount[]) {
  const safeAccounts = Array.isArray(accounts) ? accounts : []
  const identity = useStaffIdentity()
  const role = effectiveStaffRole(identity)
  const { selectedAccountId, loading } = useAccount()
  const defaultTargetAccountId = initialEmergencyTarget(role, selectedAccountId, safeAccounts)
  const [requested, setRequested] = useState<string | null>(null)
  const targetAccountId = requested && (requested === 'all' ? role === 'owner' : safeAccounts.some(account => validAccountId(account) === requested)) ? requested : defaultTargetAccountId
  const canReadTarget = identity !== null && !loading && Boolean(targetAccountId)
  const selectTarget = (value: string) => {
    const validValue = typeof value === 'string' && value.trim().length > 0 ? value : ''
    if (!validValue || !readStaffIdentity() || loading || (validValue === 'all' ? effectiveStaffRole(readStaffIdentity()) !== 'owner' : !safeAccounts.some(account => validAccountId(account) === validValue))) return false
    setRequested(validValue)
    return true
  }
  return { defaultTargetAccountId, targetAccountId, canReadTarget, selectTarget, role }
}
