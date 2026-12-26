'use client'

import { useSyncExternalStore } from 'react'
import { isStoreDeviceAccess, type StaffMember } from '@line-crm/shared'
import { readStaffIdentity, subscribeStaffIdentity } from './staff-identity-state'

/** 店舗の共用端末アカウント（store.device）かどうかを判定する。 */
export function isStoreDeviceIdentity(
  identity: Pick<StaffMember, 'permissionKeys' | 'permissionViewKeys'> | null | undefined,
): boolean {
  if (!identity) return false
  return isStoreDeviceAccess({
    permissionKeys: identity.permissionKeys,
    viewPermissionKeys: identity.permissionViewKeys,
  })
}

function readStoredStoreDeviceHint(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const parse = (raw: string | null): string[] => {
      if (!raw) return []
      const parsed: unknown = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
    }
    return isStoreDeviceAccess({
      permissionKeys: parse(window.localStorage.getItem('lh_staff_permissions')),
      viewPermissionKeys: parse(window.localStorage.getItem('lh_staff_view_permissions')),
    })
  } catch {
    return false
  }
}

function readStoreDeviceSnapshot(): boolean {
  const identity = readStaffIdentity()
  if (identity) return isStoreDeviceIdentity(identity)
  return readStoredStoreDeviceHint()
}

export function useIsStoreDevice(): boolean {
  return useSyncExternalStore(subscribeStaffIdentity, readStoreDeviceSnapshot, () => false)
}
