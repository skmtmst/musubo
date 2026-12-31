'use client'

import { STORE_DEVICE_IDLE_LOCK_MS } from '@line-crm/shared'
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
let urgentRetryTimerId: ReturnType<typeof setTimeout> | null = null
let deferredConfirmTimerId: ReturnType<typeof setTimeout> | null = null
let pendingHumanTouchAtMs: number | null = null
let unconfirmedHumanTouchAtMs: number | null = null
let lastTouchCompletedWallAtMs: number | null = null
let lastFailedTouchAtMs: number | null = null
let urgentRetryAttempt = 0

const NORMAL_FAILED_TOUCH_BACKOFF_MS = 60_000
const URGENT_FAILED_TOUCH_BACKOFF_MS = 2_000
const URGENT_REMAINING_WINDOW_MS = 10 * 60_000
const URGENT_RETRY_DELAYS_MS = [3_000, 10_000, 25_000] as const

function clearUrgentRetryTimer(): void {
  if (urgentRetryTimerId !== null) {
    clearTimeout(urgentRetryTimerId)
    urgentRetryTimerId = null
  }
}

function clearDeferredConfirmTimer(): void {
  if (deferredConfirmTimerId !== null) {
    clearTimeout(deferredConfirmTimerId)
    deferredConfirmTimerId = null
  }
}

export function cancelPendingStoreDeviceServerTouch(): void {
  if (trailingTouchTimerId !== null) {
    clearTimeout(trailingTouchTimerId)
    trailingTouchTimerId = null
  }
  clearUrgentRetryTimer()
  clearDeferredConfirmTimer()
  pendingHumanTouchAtMs = null
  unconfirmedHumanTouchAtMs = null
  urgentRetryAttempt = 0
}

export function resetStoreDeviceServerTouchStateForTest(): void {
  cancelPendingStoreDeviceServerTouch()
  touchInFlight = false
  lastTouchCompletedWallAtMs = null
  lastFailedTouchAtMs = null
}

function canSendStoreDeviceServerTouch(): boolean {
  if (typeof window === 'undefined') return false
  if (getStoreDeviceLockReason() !== null) return false
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
  return true
}

function urgentTouchThresholdMs(
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  idleLimitMs: number = STORE_DEVICE_IDLE_LOCK_MS,
): number {
  return Math.max(minIntervalMs, idleLimitMs - URGENT_REMAINING_WINDOW_MS)
}

function isServerTouchUrgent(
  nowMs: number,
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  idleLimitMs: number = STORE_DEVICE_IDLE_LOCK_MS,
): boolean {
  const lastConfirmed = getStoreDeviceLastServerTouchAt()
  if (lastConfirmed === null) return true
  return nowMs - lastConfirmed >= urgentTouchThresholdMs(minIntervalMs, idleLimitMs)
}

function scheduleUrgentRetry(
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  idleLimitMs: number = STORE_DEVICE_IDLE_LOCK_MS,
): void {
  if (urgentRetryTimerId !== null || unconfirmedHumanTouchAtMs === null) return
  if (urgentRetryAttempt >= URGENT_RETRY_DELAYS_MS.length) return
  const baseDelay = URGENT_RETRY_DELAYS_MS[urgentRetryAttempt] ?? URGENT_RETRY_DELAYS_MS[URGENT_RETRY_DELAYS_MS.length - 1]
  const now = Date.now()
  const remainingHumanWindow = idleLimitMs - (now - unconfirmedHumanTouchAtMs)
  if (idleLimitMs > 0 && remainingHumanWindow <= 0) {
    cancelPendingStoreDeviceServerTouch()
    return
  }
  const delayMs = idleLimitMs > 0 ? Math.min(baseDelay, Math.max(50, remainingHumanWindow - 50)) : baseDelay
  urgentRetryAttempt += 1
  urgentRetryTimerId = setTimeout(() => {
    urgentRetryTimerId = null
    const humanAt = unconfirmedHumanTouchAtMs
    if (humanAt === null || !canSendStoreDeviceServerTouch()) return
    const fireAt = Date.now()
    if (idleLimitMs > 0 && fireAt - humanAt >= idleLimitMs) {
      cancelPendingStoreDeviceServerTouch()
      return
    }
    void sendStoreDeviceServerTouch(fireAt, humanAt, minIntervalMs, idleLimitMs)
  }, delayMs)
}

function scheduleDeferredConfirm(
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  idleLimitMs: number = STORE_DEVICE_IDLE_LOCK_MS,
): void {
  if (deferredConfirmTimerId !== null || unconfirmedHumanTouchAtMs === null) return
  const lastConfirmed = getStoreDeviceLastServerTouchAt()
  if (lastConfirmed === null) return
  const now = Date.now()
  const dueAt = lastConfirmed + urgentTouchThresholdMs(minIntervalMs, idleLimitMs)
  const humanExpiryAt = unconfirmedHumanTouchAtMs + idleLimitMs
  if (idleLimitMs > 0 && (now >= humanExpiryAt || dueAt >= humanExpiryAt)) return
  const delayMs = Math.max(1, dueAt - now)
  deferredConfirmTimerId = setTimeout(() => {
    deferredConfirmTimerId = null
    const humanAt = unconfirmedHumanTouchAtMs
    if (humanAt === null || !canSendStoreDeviceServerTouch()) return
    const fireAt = Date.now()
    if (idleLimitMs > 0 && fireAt - humanAt >= idleLimitMs) {
      cancelPendingStoreDeviceServerTouch()
      return
    }
    if (!isServerTouchUrgent(fireAt, minIntervalMs, idleLimitMs)) return
    void sendStoreDeviceServerTouch(fireAt, humanAt, minIntervalMs, idleLimitMs)
  }, delayMs)
}

async function sendStoreDeviceServerTouch(
  sentAtMs: number,
  humanAtMs = sentAtMs,
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  idleLimitMs: number = STORE_DEVICE_IDLE_LOCK_MS,
): Promise<void> {
  if (touchInFlight || !canSendStoreDeviceServerTouch()) return
  const requestStartedAt = Date.now()
  const elapsedMs = Math.max(0, requestStartedAt - humanAtMs)
  // 無操作30分を超えた古い操作時刻では絶対にサーバーセッションを延ばさない
  if (idleLimitMs > 0 && elapsedMs >= idleLimitMs) {
    cancelPendingStoreDeviceServerTouch()
    return
  }
  touchInFlight = true
  try {
    const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '')
    const response = await fetch(`${apiUrl}/api/auth/session?touch=1&elapsedMs=${elapsedMs}`, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers: {
        ...adminSessionHeaders(),
      },
    })
    if (response.ok) {
      lastFailedTouchAtMs = null
      urgentRetryAttempt = 0
      clearUrgentRetryTimer()
      lastTouchCompletedWallAtMs = Date.now()
      const prevConfirmed = getStoreDeviceLastServerTouchAt()
      setStoreDeviceLastServerTouchAt(prevConfirmed !== null ? Math.max(prevConfirmed, humanAtMs) : humanAtMs)
      if (unconfirmedHumanTouchAtMs !== null && unconfirmedHumanTouchAtMs <= humanAtMs) {
        unconfirmedHumanTouchAtMs = null
        clearDeferredConfirmTimer()
      }
      try {
        const body = await response.json()
        const target = body?.data?.sessionTarget
        if (
          typeof target === 'string'
          && /^[a-f0-9]{64}$/.test(target)
          && getStoreDeviceLockReason() === null
        ) {
          window.localStorage.setItem('lh_store_device_revoke_target', target)
        }
      } catch {
        // 応答本文が空でも操作時刻の更新自体は成功している
      }
    } else if (response.status === 401) {
      cancelPendingStoreDeviceServerTouch()
    } else {
      const failedAt = Date.now()
      lastFailedTouchAtMs = failedAt
      unconfirmedHumanTouchAtMs =
        unconfirmedHumanTouchAtMs !== null ? Math.max(unconfirmedHumanTouchAtMs, humanAtMs) : humanAtMs
      if (isServerTouchUrgent(failedAt, minIntervalMs, idleLimitMs)) {
        scheduleUrgentRetry(minIntervalMs, idleLimitMs)
      } else {
        scheduleDeferredConfirm(minIntervalMs, idleLimitMs)
      }
    }
  } catch {
    // 通信失敗時は送信済み時刻を進めず、最新の実操作時刻1件だけを保持して30分期限手前の失効を防ぐ
    const failedAt = Date.now()
    lastFailedTouchAtMs = failedAt
    if (trailingTouchTimerId !== null) {
      clearTimeout(trailingTouchTimerId)
      trailingTouchTimerId = null
    }
    pendingHumanTouchAtMs = null
    unconfirmedHumanTouchAtMs =
      unconfirmedHumanTouchAtMs !== null ? Math.max(unconfirmedHumanTouchAtMs, humanAtMs) : humanAtMs
    if (isServerTouchUrgent(failedAt, minIntervalMs, idleLimitMs)) {
      scheduleUrgentRetry(minIntervalMs, idleLimitMs)
    } else {
      scheduleDeferredConfirm(minIntervalMs, idleLimitMs)
    }
  } finally {
    touchInFlight = false
  }
}

/**
 * 通信復旧時、サーバーの30分失効期限が迫っている未達の人間操作が1件ある場合だけ即座に伝える。
 * 通常の短い通信断では送らず、次の人間操作まで待つ。
 */
export function flushUrgentStoreDeviceServerTouchOnOnline(
  nowMs: number = Date.now(),
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  idleLimitMs: number = STORE_DEVICE_IDLE_LOCK_MS,
): void {
  if (!canSendStoreDeviceServerTouch()) return
  const humanAt = unconfirmedHumanTouchAtMs
  if (humanAt === null) return
  if (idleLimitMs > 0 && nowMs - humanAt >= idleLimitMs) {
    cancelPendingStoreDeviceServerTouch()
    return
  }
  if (!isServerTouchUrgent(nowMs, minIntervalMs, idleLimitMs)) return
  clearUrgentRetryTimer()
  lastFailedTouchAtMs = null
  void sendStoreDeviceServerTouch(nowMs, humanAt, minIntervalMs, idleLimitMs)
}

/**
 * 人が画面を触ったときだけ、5分に1回までの間隔でサーバーへ「操作あり」を伝える。
 * 自動の読み直し・ロック中・非表示タブでは送らず、通信断の間は溜めて連打しない。
 */
export function notifyStoreDeviceServerTouchIfDue(
  nowMs: number = Date.now(),
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  idleLimitMs: number = STORE_DEVICE_IDLE_LOCK_MS,
): void {
  if (
    typeof window === 'undefined'
    || getStoreDeviceLockReason() !== null
    || (typeof document !== 'undefined' && document.visibilityState === 'hidden')
  ) {
    cancelPendingStoreDeviceServerTouch()
    return
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (trailingTouchTimerId !== null) {
      clearTimeout(trailingTouchTimerId)
      trailingTouchTimerId = null
    }
    pendingHumanTouchAtMs = null
    unconfirmedHumanTouchAtMs = nowMs
    urgentRetryAttempt = 0
    if (!isServerTouchUrgent(nowMs, minIntervalMs, idleLimitMs)) {
      scheduleDeferredConfirm(minIntervalMs, idleLimitMs)
    }
    return
  }

  const urgent = isServerTouchUrgent(nowMs, minIntervalMs, idleLimitMs)
  const backoffMs = urgent ? URGENT_FAILED_TOUCH_BACKOFF_MS : NORMAL_FAILED_TOUCH_BACKOFF_MS
  if (lastFailedTouchAtMs !== null && nowMs - lastFailedTouchAtMs < backoffMs) {
    unconfirmedHumanTouchAtMs = nowMs
    if (urgent) {
      scheduleUrgentRetry(minIntervalMs, idleLimitMs)
    } else {
      scheduleDeferredConfirm(minIntervalMs, idleLimitMs)
    }
    return
  }

  const lastConfirmed = getStoreDeviceLastServerTouchAt()
  const throttleAnchor =
    lastTouchCompletedWallAtMs !== null && lastConfirmed !== null
      ? Math.max(lastConfirmed, lastTouchCompletedWallAtMs)
      : (lastConfirmed ?? lastTouchCompletedWallAtMs)

  if (throttleAnchor === null || nowMs - throttleAnchor >= minIntervalMs) {
    if (trailingTouchTimerId !== null) {
      clearTimeout(trailingTouchTimerId)
      trailingTouchTimerId = null
    }
    pendingHumanTouchAtMs = null
    urgentRetryAttempt = 0
    void sendStoreDeviceServerTouch(nowMs, nowMs, minIntervalMs, idleLimitMs)
    return
  }

  pendingHumanTouchAtMs = nowMs
  unconfirmedHumanTouchAtMs = nowMs
  if (trailingTouchTimerId !== null) return
  const delayMs = Math.max(1, minIntervalMs - (nowMs - throttleAnchor))
  trailingTouchTimerId = setTimeout(() => {
    trailingTouchTimerId = null
    const pendingAt = pendingHumanTouchAtMs
    pendingHumanTouchAtMs = null
    if (pendingAt === null) return
    if (
      getStoreDeviceLockReason() !== null
      || (typeof document !== 'undefined' && document.visibilityState === 'hidden')
    ) {
      cancelPendingStoreDeviceServerTouch()
      return
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      unconfirmedHumanTouchAtMs = pendingAt
      scheduleDeferredConfirm(minIntervalMs, idleLimitMs)
      return
    }
    const latestConfirmed = getStoreDeviceLastServerTouchAt()
    if (latestConfirmed !== null && pendingAt <= latestConfirmed) return
    const fireAt = Date.now()
    const latestAnchor =
      lastTouchCompletedWallAtMs !== null && latestConfirmed !== null
        ? Math.max(latestConfirmed, lastTouchCompletedWallAtMs)
        : (latestConfirmed ?? lastTouchCompletedWallAtMs)
    if (latestAnchor !== null && fireAt - latestAnchor < minIntervalMs) return
    void sendStoreDeviceServerTouch(fireAt, pendingAt, minIntervalMs, idleLimitMs)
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
