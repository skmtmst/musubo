'use client'

import { adminSessionHeaders, clearAdminSession } from './admin-session'
import { forgetAuthCheck } from './auth-check-marker'
import { clearCommonCaches } from './common-caches'
import {
  STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  getStoreDeviceLastServerTouchAt,
  getStoreDeviceLockReason,
  setStoreDeviceLastServerTouchAt,
  setStoreDevicePendingLogout,
} from './store-device-operator-state'

let revokeInFlight: Promise<boolean> | null = null
let touchInFlight = false
let trailingTouchTimerId: ReturnType<typeof setTimeout> | null = null
let pendingHumanTouchAtMs: number | null = null
let lastFailedTouchAtMs: number | null = null
const FAILED_TOUCH_BACKOFF_MS = 60_000

export function cancelPendingStoreDeviceServerTouch(): void {
  if (trailingTouchTimerId !== null) {
    clearTimeout(trailingTouchTimerId)
    trailingTouchTimerId = null
  }
  pendingHumanTouchAtMs = null
}

export function resetStoreDeviceServerTouchStateForTest(): void {
  cancelPendingStoreDeviceServerTouch()
  touchInFlight = false
  lastFailedTouchAtMs = null
}

function canSendStoreDeviceServerTouch(): boolean {
  if (typeof window === 'undefined') return false
  if (getStoreDeviceLockReason() !== null) return false
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
  return true
}

async function sendStoreDeviceServerTouch(sentAtMs: number): Promise<void> {
  if (touchInFlight || !canSendStoreDeviceServerTouch()) return
  touchInFlight = true
  // タブをまたいだ二重送信を避けるため送信開始時点で時刻を記録する
  setStoreDeviceLastServerTouchAt(sentAtMs)
  try {
    const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '')
    const response = await fetch(`${apiUrl}/api/auth/session?touch=1`, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers: {
        ...adminSessionHeaders(),
      },
    })
    if (response.ok) {
      lastFailedTouchAtMs = null
    } else {
      lastFailedTouchAtMs = Date.now()
    }
  } catch {
    // 通信断のときは溜めず、次の実際の人間操作まで何もしない
    lastFailedTouchAtMs = Date.now()
    cancelPendingStoreDeviceServerTouch()
  } finally {
    touchInFlight = false
  }
}

/**
 * 人が画面を触ったときだけ、5分に1回までの間隔でサーバーへ「操作あり」を伝える。
 * 自動の読み直し・ロック中・非表示タブでは送らず、通信断の間は溜めて連打しない。
 */
export function notifyStoreDeviceServerTouchIfDue(
  nowMs: number = Date.now(),
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
): void {
  if (!canSendStoreDeviceServerTouch()) {
    cancelPendingStoreDeviceServerTouch()
    return
  }
  if (lastFailedTouchAtMs !== null && nowMs - lastFailedTouchAtMs < FAILED_TOUCH_BACKOFF_MS) {
    return
  }
  const lastTouch = getStoreDeviceLastServerTouchAt()
  if (lastTouch === null || nowMs - lastTouch >= minIntervalMs) {
    cancelPendingStoreDeviceServerTouch()
    void sendStoreDeviceServerTouch(nowMs)
    return
  }

  pendingHumanTouchAtMs = nowMs
  if (trailingTouchTimerId !== null) return
  const delayMs = Math.max(1, minIntervalMs - (nowMs - lastTouch))
  trailingTouchTimerId = setTimeout(() => {
    trailingTouchTimerId = null
    const pendingAt = pendingHumanTouchAtMs
    pendingHumanTouchAtMs = null
    if (pendingAt === null || !canSendStoreDeviceServerTouch()) return
    const latestTouch = getStoreDeviceLastServerTouchAt()
    if (latestTouch !== null && pendingAt <= latestTouch) return
    const fireAt = Date.now()
    if (latestTouch !== null && fireAt - latestTouch < minIntervalMs) return
    void sendStoreDeviceServerTouch(fireAt)
  }, delayMs)
}

/**
 * 店舗端末のロック時にサーバー側のセッションを即座に失効させる。
 * 通信断で届かなかった場合は pending_logout の印を保ったまま false を返す。
 */
export async function revokeStoreDeviceServerSession(): Promise<boolean> {
  cancelPendingStoreDeviceServerTouch()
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
