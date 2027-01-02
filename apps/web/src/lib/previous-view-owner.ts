import { useSyncExternalStore } from 'react'
import type { StaffMember } from '@line-crm/shared'
import { authFingerprintTag } from './auth-check-marker'
import { readStaffIdentity, subscribeStaffIdentity } from './staff-identity-state'

/*
 * 端末に残した前回の表示が「今の本人の、今の権限の物」かを比べる印。
 * 本人の口（GET /api/staff/me）で確かめた人と権限だけから作り、端末に保存された名前や役割は使わない。
 * 人・会社・役割・任された機能・見られる店のどれかが変われば別の印になり、前の控えは読めない。
 * 控えの鍵に使うので、ID や権限の中身は置かず一方向の要約だけにする。
 */
export function previousViewOwnerTag(staff: StaffMember | null): string | null {
  if (!staff?.id) return null
  const sorted = (values: readonly string[] | undefined) => [...(values ?? [])].sort()
  const scope = Object.entries(staff.permissionScope ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))
  return authFingerprintTag(JSON.stringify([
    staff.id, staff.tenantId ?? null, staff.role, staff.readOnly === true, staff.roleBundle ?? null, staff.hqRole ?? null,
    sorted(staff.permissionKeys), sorted(staff.permissionViewKeys), scope, staff.emailMask ?? null,
    staff.accountScope ?? null, sorted(staff.scopedLineAccountIds), staff.assignedLineAccountId ?? null, staff.canAccessDescendantAccounts === true,
  ]))
}

export const readPreviousViewOwner = (): string | null => previousViewOwnerTag(readStaffIdentity())

/** 本人を確かめ終わるまで・読めなかった時は null（前回の表示を出さない）。 */
export function usePreviousViewOwner(): string | null {
  return useSyncExternalStore(subscribeStaffIdentity, readPreviousViewOwner, () => null)
}
