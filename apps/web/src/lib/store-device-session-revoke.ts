'use client'

import { adminSessionHeaders, clearAdminSession } from './admin-session'
import { forgetAuthCheck } from './auth-check-marker'
import { clearCommonCaches } from './common-caches'
import { setStoreDevicePendingLogout } from './store-device-operator-state'

let revokeInFlight: Promise<boolean> | null = null

/**
 * 店舗端末のロック時にサーバー側のセッションを即座に失効させる。
 * 通信断で届かなかった場合は pending_logout の印を保ったまま false を返す。
 */
export async function revokeStoreDeviceServerSession(): Promise<boolean> {
  if (revokeInFlight) return revokeInFlight
  revokeInFlight = (async () => {
    try {
      const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '')
      let csrfToken = ''
      if (typeof window !== 'undefined') {
        try {
          csrfToken = window.localStorage.getItem('lh_csrf') ?? ''
        } catch {
          // ignore
        }
      }
      const response = await fetch(`${apiUrl}/api/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...adminSessionHeaders(),
          ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        },
        body: '{}',
      })
      if (!response.ok && response.status !== 401) {
        setStoreDevicePendingLogout(true)
        return false
      }
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.removeItem('lh_api_key')
          window.localStorage.removeItem('lh_csrf')
        } catch {
          // ignore
        }
      }
      clearAdminSession()
      forgetAuthCheck()
      clearCommonCaches()
      setStoreDevicePendingLogout(false)
      return true
    } catch {
      setStoreDevicePendingLogout(true)
      return false
    } finally {
      revokeInFlight = null
    }
  })()
  return revokeInFlight
}
