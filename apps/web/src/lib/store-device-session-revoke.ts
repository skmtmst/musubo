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

async function sendStoreDeviceServerTouch(sentAtMs: number, humanAtMs = sentAtMs): Promise<void> {
  if (touchInFlight || !canSendStoreDeviceServerTouch()) return
  touchInFlight = true
  // タブをまたいだ二重送信を避けるため送信開始時点で時刻を記録する
  setStoreDeviceLastServerTouchAt(sentAtMs)
  try {
    const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '')
    const response = await fetch(`${apiUrl}/api/auth/session?touch=1&elapsedMs=${Math.max(0, Date.now() - humanAtMs)}`, {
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
    void sendStoreDeviceServerTouch(fireAt, pendingAt)
  }, delayMs)
}

/**
 * 店舗端末のロック時にサーバー側のセッションを即座に失効させる。
 * 通信断で届かなかった場合は pending_logout の印を保ったまま false を返す。
 */
export async function revokeStoreDeviceServerSession(): Promise<boolean> {
  cancelPendingStoreDeviceServerTouch()
  if (revokeInFlight) return revokeInFlight
  const targetKey = 'lh_store_device_revoke_target'
  const target = window.localStorage.getItem(targetKey)
  if (!target) { setStoreDevicePendingLogout(true); return false }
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
      const response = await fetch(`${apiUrl}/api/auth/logout?sessionTarget=${encodeURIComponent(target)}`, {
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
      if (window.localStorage.getItem(targetKey) !== target) return true
      window.localStorage.removeItem(targetKey)
      // 再送は別タブで始まった新しいログインの資格情報を消さない。
      // 手元の認証情報の掃除は、人が再ログインを選んだ時に行う。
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

/** ロック前に現在のログインを照合する。秘密値は保存しない。 */
export async function captureStoreDeviceSessionTarget(): Promise<boolean> {
  try {
    const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '')
    const response = await fetch(`${apiUrl}/api/auth/session`, { credentials: 'include', cache: 'no-store', headers: adminSessionHeaders() })
    if (response.status === 401) { window.localStorage.setItem('lh_store_device_revoke_target', '0'.repeat(64)); return true }
    if (!response.ok) return false
    const result = await response.json()
    const target = result.data?.sessionTarget
    if (typeof target !== 'string' || !/^[a-f0-9]{64}$/.test(target)) return false
    window.localStorage.setItem('lh_store_device_revoke_target', target)
    return true
  } catch { return false }
}

/** 人が選んだログアウトはタブの資格情報とCookieの両方の終了を確認する。 */
export async function finishStoreDeviceServerLogout(): Promise<boolean> {
  setStoreDevicePendingLogout(true)
  if (!window.localStorage.getItem('lh_store_device_revoke_target') && !await captureStoreDeviceSessionTarget()) return false
  if (!await revokeStoreDeviceServerSession()) return false
  setStoreDevicePendingLogout(true)
  if (!await captureStoreDeviceSessionTarget() || !await revokeStoreDeviceServerSession()) return false
  clearAdminSession()
  setStoreDevicePendingLogout(true)
  if (!await captureStoreDeviceSessionTarget() || !await revokeStoreDeviceServerSession()) return false
  return true
}
