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

let manualReloginRequired = false
let lastRevokeStatus: number | null = null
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
export async function revokeStoreDeviceServerSession(verifyCompatibility = false): Promise<boolean> {
  cancelPendingStoreDeviceServerTouch()
  if (revokeInFlight) return revokeInFlight
  const targetKey = 'lh_store_device_revoke_target'
  const target = window.localStorage.getItem(targetKey)
  if (!target) { setStoreDevicePendingLogout(true); return false }
  lastRevokeStatus = null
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
      if (verifyCompatibility) {
        const session = await fetch(`${apiUrl}/api/auth/session`, { credentials: 'include', cache: 'no-store', headers: adminSessionHeaders() })
        if (!session.ok && session.status !== 401) { lastRevokeStatus = session.status; setStoreDevicePendingLogout(true); return false }
        const current = session.ok ? (await session.json()).data?.sessionTarget : null
        // 古いWorkerは照合パラメーターを解釈しないため、自動POSTしない。
        if (session.ok && (typeof current !== 'string' || !/^[a-f0-9]{64}$/.test(current))) { setStoreDevicePendingLogout(true); return false }
        if (session.status === 401 || current !== target) {
          if (window.localStorage.getItem(targetKey) === target) { window.localStorage.removeItem(targetKey); setStoreDevicePendingLogout(false) }
          return true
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
      lastRevokeStatus = response.status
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
async function captureSessionTarget(): Promise<'ready' | 'legacy' | 'denied' | 'waiting'> {
  try {
    const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '')
    const response = await fetch(`${apiUrl}/api/auth/session`, { credentials: 'include', cache: 'no-store', headers: adminSessionHeaders() })
    if (response.status === 401) { window.localStorage.setItem('lh_store_device_revoke_target', '0'.repeat(64)); return 'ready' }
    if (!response.ok) return response.status >= 400 && response.status < 500 ? 'denied' : 'waiting'
    const result = await response.json()
    const target = result.data?.sessionTarget
    if (typeof target !== 'string' || !/^[a-f0-9]{64}$/.test(target)) return 'legacy'
    window.localStorage.setItem('lh_store_device_revoke_target', target)
    return 'ready'
  } catch { return 'waiting' }
}

export async function captureStoreDeviceSessionTarget(): Promise<boolean> {
  return await captureSessionTarget() === 'ready'
}

/** 人が選んだログアウトはタブの資格情報とCookieの両方の終了を確認する。 */
export async function finishStoreDeviceServerLogout(userInitiated = false): Promise<boolean> {
  manualReloginRequired = false
  setStoreDevicePendingLogout(true)
  const finishStage = async (): Promise<boolean> => {
    const captured = await captureSessionTarget()
    if (captured === 'waiting') return false
    if (captured === 'ready') {
      if (await revokeStoreDeviceServerSession()) return true
      if (lastRevokeStatus === null || lastRevokeStatus >= 500) return false
    }
    // 自動再送には、照合なしで現在のログインを消す権限を与えない。
    if (!userInitiated) return false
    try {
      const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '')
      const response = await fetch(`${apiUrl}/api/auth/logout`, {
        method: 'POST', credentials: 'include',
        headers: adminSessionHeaders(),
      })
      // 拒否された資格情報からも人はログイン画面へ戻れる。通信断・5xxは待機。
      if (response.status >= 400 && response.status < 500 && response.status !== 401) manualReloginRequired = true
      return response.ok || response.status === 401
    } catch { return false }
  }
  if (window.localStorage.getItem('lh_store_device_revoke_target')) {
    if (!await revokeStoreDeviceServerSession() && (!userInitiated || lastRevokeStatus === null || lastRevokeStatus >= 500)) return false
    setStoreDevicePendingLogout(true)
  }
  if (!await finishStage()) return false
  clearAdminSession()
  setStoreDevicePendingLogout(true)
  if (!await finishStage()) return false
  window.localStorage.removeItem('lh_store_device_revoke_target')
  setStoreDevicePendingLogout(false)
  return true
}

/** 拒否が続いても、人はロックを保持したまま本人確認の入口へ戻れる。 */
export function returnToStoreDeviceLoginIfDenied(): boolean {
  if (!manualReloginRequired) return false
  clearAdminSession()
  forgetAuthCheck()
  clearCommonCaches()
  window.location.href = '/login'
  return true
}

/** 復帰後はCookieを読むだけにし、新しいログインを再送対象へ登録しない。 */
export async function confirmStoreDeviceLogoutAfterReconnect(): Promise<'done' | 'active' | 'waiting'> {
  if (window.localStorage.getItem('lh_store_device_revoke_target') && !await revokeStoreDeviceServerSession(true)) return 'waiting'
  clearAdminSession()
  try {
    const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '')
    const response = await fetch(`${apiUrl}/api/auth/session`, { credentials: 'include', cache: 'no-store' })
    if (response.status === 401) { setStoreDevicePendingLogout(false); return 'done' }
    setStoreDevicePendingLogout(true)
    return response.ok ? 'active' : 'waiting'
  } catch { setStoreDevicePendingLogout(true); return 'waiting' }
}
