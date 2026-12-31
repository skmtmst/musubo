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

type MonotonicTouchPoint = {
  wallMs: number
  monoMs: number
  deferredUntilUrgent?: boolean
}

let manualReloginRequired = false
let lastRevokeStatus: number | null = null
let revokeInFlight: Promise<boolean> | null = null

// 操作時刻のサーバー通知は「未確認の最後の人間操作1件（pendingTouch）」と「タイマー1本（touchTimerId）」だけで管理する
let touchInFlight = false
let pendingTouch: MonotonicTouchPoint | null = null
let touchTimerId: ReturnType<typeof setTimeout> | null = null
let lastTouchCompleted: MonotonicTouchPoint | null = null
let failedTouchState: { at: MonotonicTouchPoint; attempts: number } | null = null

const NORMAL_FAILED_TOUCH_BACKOFF_MS = 60_000
const URGENT_FAILED_TOUCH_BACKOFF_MS = 2_000
const URGENT_REMAINING_WINDOW_MS = 10 * 60_000
const URGENT_RETRY_DELAYS_MS = [3_000, 10_000, 25_000] as const

function readMonoMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : 0
}

function captureTouchPoint(
  wallMs: number = Date.now(),
  deferredUntilUrgent = false,
): MonotonicTouchPoint {
  return { wallMs, monoMs: readMonoMs(), deferredUntilUrgent }
}

/**
 * 壁時計の差と単調増加時計（performance.now）の差の大きい方で経過時間を測る。
 * 端末の時計が戻されても30分を超えた古い操作は送らず、スリープ復帰で壁時計が進んだ場合も正しく失効扱いにする。
 */
function monotonicElapsedMs(
  from: MonotonicTouchPoint,
  nowWallMs: number = Date.now(),
  nowMonoMs: number = readMonoMs(),
): number {
  return Math.max(0, nowWallMs - from.wallMs, nowMonoMs - from.monoMs)
}

function clearTouchTimer(): void {
  if (touchTimerId !== null) {
    clearTimeout(touchTimerId)
    touchTimerId = null
  }
}

export function cancelPendingStoreDeviceServerTouch(): void {
  clearTouchTimer()
  pendingTouch = null
  failedTouchState = null
}

export function resetStoreDeviceServerTouchStateForTest(): void {
  cancelPendingStoreDeviceServerTouch()
  touchInFlight = false
  lastTouchCompleted = null
}

function isUnlockedAndVisible(): boolean {
  if (typeof window === 'undefined') return false
  if (getStoreDeviceLockReason() !== null) return false
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false
  return true
}

function isNavigatorOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

function urgentTouchThresholdMs(
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  idleLimitMs: number = STORE_DEVICE_IDLE_LOCK_MS,
): number {
  return Math.max(minIntervalMs, idleLimitMs - URGENT_REMAINING_WINDOW_MS)
}

function isServerTouchUrgent(
  nowWallMs: number,
  nowMonoMs: number = readMonoMs(),
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  idleLimitMs: number = STORE_DEVICE_IDLE_LOCK_MS,
): boolean {
  const threshold = urgentTouchThresholdMs(minIntervalMs, idleLimitMs)
  if (lastTouchCompleted !== null && monotonicElapsedMs(lastTouchCompleted, nowWallMs, nowMonoMs) >= threshold) {
    return true
  }
  const lastConfirmed = getStoreDeviceLastServerTouchAt()
  if (lastConfirmed === null) return true
  return nowWallMs - lastConfirmed >= threshold
}

function remainingThrottleMs(
  nowWallMs: number,
  nowMonoMs: number,
  minIntervalMs: number,
): number {
  let remaining = 0
  if (lastTouchCompleted !== null) {
    const elapsed = monotonicElapsedMs(lastTouchCompleted, nowWallMs, nowMonoMs)
    if (elapsed < minIntervalMs) {
      remaining = Math.max(remaining, minIntervalMs - elapsed)
    }
  }
  const lastConfirmed = getStoreDeviceLastServerTouchAt()
  if (lastConfirmed !== null && nowWallMs >= lastConfirmed) {
    const wallElapsed = nowWallMs - lastConfirmed
    if (wallElapsed < minIntervalMs) {
      remaining = Math.max(remaining, minIntervalMs - wallElapsed)
    }
  }
  return remaining
}

function scheduleSingleTouchTimer(
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  idleLimitMs: number = STORE_DEVICE_IDLE_LOCK_MS,
): void {
  clearTouchTimer()
  if (touchInFlight || pendingTouch === null) return
  if (!isUnlockedAndVisible()) {
    cancelPendingStoreDeviceServerTouch()
    return
  }

  const nowWall = Date.now()
  const nowMono = readMonoMs()
  const humanElapsed = monotonicElapsedMs(pendingTouch, nowWall, nowMono)
  if (idleLimitMs > 0 && humanElapsed >= idleLimitMs) {
    cancelPendingStoreDeviceServerTouch()
    return
  }

  const remainingWindow = idleLimitMs > 0 ? idleLimitMs - humanElapsed : Number.POSITIVE_INFINITY
  const urgent = isServerTouchUrgent(nowWall, nowMono, minIntervalMs, idleLimitMs)
  let delayMs: number | null = null

  if (!isNavigatorOnline() || pendingTouch.deferredUntilUrgent) {
    if (isNavigatorOnline() && urgent) {
      if (failedTouchState === null) {
        void sendPendingStoreDeviceServerTouch(minIntervalMs, idleLimitMs)
        return
      }
      if (failedTouchState.attempts <= URGENT_RETRY_DELAYS_MS.length) {
        const baseDelay =
          URGENT_RETRY_DELAYS_MS[failedTouchState.attempts - 1]
          ?? URGENT_RETRY_DELAYS_MS[URGENT_RETRY_DELAYS_MS.length - 1]
        const sinceFail = monotonicElapsedMs(failedTouchState.at, nowWall, nowMono)
        const waitMs = Math.max(1, baseDelay - sinceFail)
        delayMs = idleLimitMs > 0 ? Math.min(waitMs, Math.max(50, remainingWindow - 50)) : waitMs
      }
    } else if (!urgent) {
      const lastConfirmed = getStoreDeviceLastServerTouchAt()
      if (lastConfirmed !== null) {
        const dueInMs = lastConfirmed + urgentTouchThresholdMs(minIntervalMs, idleLimitMs) - nowWall
        if (dueInMs > 0 && dueInMs < remainingWindow) {
          delayMs = Math.max(1, dueInMs)
        }
      }
    }
  } else if (failedTouchState !== null) {
    if (urgent) {
      if (failedTouchState.attempts <= URGENT_RETRY_DELAYS_MS.length) {
        const baseDelay =
          URGENT_RETRY_DELAYS_MS[failedTouchState.attempts - 1]
          ?? URGENT_RETRY_DELAYS_MS[URGENT_RETRY_DELAYS_MS.length - 1]
        const sinceFail = monotonicElapsedMs(failedTouchState.at, nowWall, nowMono)
        const waitMs = Math.max(1, baseDelay - sinceFail)
        delayMs = idleLimitMs > 0 ? Math.min(waitMs, Math.max(50, remainingWindow - 50)) : waitMs
      }
    } else {
      const lastConfirmed = getStoreDeviceLastServerTouchAt()
      if (lastConfirmed !== null) {
        const dueInMs = lastConfirmed + urgentTouchThresholdMs(minIntervalMs, idleLimitMs) - nowWall
        if (dueInMs > 0 && dueInMs < remainingWindow) {
          delayMs = Math.max(1, dueInMs)
        }
      }
    }
  } else {
    const throttleWait = remainingThrottleMs(nowWall, nowMono, minIntervalMs)
    if (throttleWait <= 0) {
      void sendPendingStoreDeviceServerTouch(minIntervalMs, idleLimitMs)
      return
    }
    if (throttleWait < remainingWindow) {
      delayMs = Math.max(1, throttleWait)
    }
  }

  if (delayMs === null) return
  touchTimerId = setTimeout(() => {
    touchTimerId = null
    void sendPendingStoreDeviceServerTouch(minIntervalMs, idleLimitMs)
  }, delayMs)
}

async function sendPendingStoreDeviceServerTouch(
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  idleLimitMs: number = STORE_DEVICE_IDLE_LOCK_MS,
): Promise<void> {
  if (touchInFlight) return
  const touch = pendingTouch
  if (touch === null) return

  // 送信直前に「ロック状態・表示状態・オンライン状態・操作からの単調経過時間」を必ず確かめる
  if (!isUnlockedAndVisible()) {
    cancelPendingStoreDeviceServerTouch()
    return
  }
  const nowWall = Date.now()
  const nowMono = readMonoMs()
  const elapsedMs = monotonicElapsedMs(touch, nowWall, nowMono)
  if (idleLimitMs > 0 && elapsedMs >= idleLimitMs) {
    cancelPendingStoreDeviceServerTouch()
    return
  }
  if (!isNavigatorOnline()) {
    pendingTouch = { ...touch, deferredUntilUrgent: true }
    scheduleSingleTouchTimer(minIntervalMs, idleLimitMs)
    return
  }
  const latestConfirmed = getStoreDeviceLastServerTouchAt()
  if (
    latestConfirmed !== null
    && touch.wallMs <= latestConfirmed
    && nowWall >= latestConfirmed
    && nowWall - latestConfirmed < minIntervalMs
  ) {
    pendingTouch = null
    clearTouchTimer()
    return
  }

  clearTouchTimer()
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
      failedTouchState = null
      lastTouchCompleted = captureTouchPoint(Date.now())
      const prevConfirmed = getStoreDeviceLastServerTouchAt()
      setStoreDeviceLastServerTouchAt(
        prevConfirmed !== null ? Math.max(prevConfirmed, touch.wallMs) : touch.wallMs,
      )
      if (
        pendingTouch !== null
        && pendingTouch.monoMs <= touch.monoMs
        && pendingTouch.wallMs <= touch.wallMs
      ) {
        pendingTouch = null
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
      if (pendingTouch !== null) {
        pendingTouch = { ...pendingTouch, deferredUntilUrgent: true }
      }
      failedTouchState = {
        at: captureTouchPoint(Date.now()),
        attempts: (failedTouchState?.attempts ?? 0) + 1,
      }
    }
  } catch {
    // 通信失敗時は送信済み時刻を進めず、未確認の最後の操作1件だけを保持する
    if (pendingTouch !== null) {
      pendingTouch = { ...pendingTouch, deferredUntilUrgent: true }
    }
    failedTouchState = {
      at: captureTouchPoint(Date.now()),
      attempts: (failedTouchState?.attempts ?? 0) + 1,
    }
  } finally {
    touchInFlight = false
    if (pendingTouch !== null) {
      scheduleSingleTouchTimer(minIntervalMs, idleLimitMs)
    }
  }
}

/**
 * 通信復旧時、サーバーの30分失効期限が迫っている未達の人間操作が1件ある場合だけ即座に伝える。
 * 通常の短い通信断では送らず、次の人間操作または期限10分前の補完タイマーまで待つ。
 */
export function flushUrgentStoreDeviceServerTouchOnOnline(
  nowMs: number = Date.now(),
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  idleLimitMs: number = STORE_DEVICE_IDLE_LOCK_MS,
): void {
  if (!isUnlockedAndVisible() || !isNavigatorOnline() || pendingTouch === null) return
  const nowMono = readMonoMs()
  if (idleLimitMs > 0 && monotonicElapsedMs(pendingTouch, nowMs, nowMono) >= idleLimitMs) {
    cancelPendingStoreDeviceServerTouch()
    return
  }
  if (!isServerTouchUrgent(nowMs, nowMono, minIntervalMs, idleLimitMs)) {
    scheduleSingleTouchTimer(minIntervalMs, idleLimitMs)
    return
  }
  failedTouchState = null
  clearTouchTimer()
  void sendPendingStoreDeviceServerTouch(minIntervalMs, idleLimitMs)
}

/**
 * 人が画面を触ったときだけ、5分に1回までの間隔でサーバーへ「操作あり」を伝える。
 * 自動の読み直し・ロック中・非表示タブでは送らず、通信断の間は未確認の最後の1件だけ保持する。
 */
export function notifyStoreDeviceServerTouchIfDue(
  nowMs: number = Date.now(),
  minIntervalMs: number = STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS,
  idleLimitMs: number = STORE_DEVICE_IDLE_LOCK_MS,
): void {
  if (!isUnlockedAndVisible()) {
    cancelPendingStoreDeviceServerTouch()
    return
  }

  const online = isNavigatorOnline()
  const touchPoint = captureTouchPoint(nowMs, !online)
  pendingTouch = touchPoint

  if (!online) {
    failedTouchState = null
    scheduleSingleTouchTimer(minIntervalMs, idleLimitMs)
    return
  }

  if (failedTouchState !== null) {
    const urgent = isServerTouchUrgent(nowMs, touchPoint.monoMs, minIntervalMs, idleLimitMs)
    const backoffMs = urgent ? URGENT_FAILED_TOUCH_BACKOFF_MS : NORMAL_FAILED_TOUCH_BACKOFF_MS
    if (monotonicElapsedMs(failedTouchState.at, nowMs, touchPoint.monoMs) >= backoffMs) {
      failedTouchState = null
    } else {
      pendingTouch = { ...touchPoint, deferredUntilUrgent: true }
      scheduleSingleTouchTimer(minIntervalMs, idleLimitMs)
      return
    }
  }

  scheduleSingleTouchTimer(minIntervalMs, idleLimitMs)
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

/**
 * 初回起動からオフラインのまま30分ロックに入り sessionTarget が未取得だった場合、
 * 復帰時は読み取りだけで既に失効済み（401）かを確かめ、別ログインを勝手に消さない。
 */
export async function probeLockedStoreDeviceSessionWithoutTarget(): Promise<'done' | 'active' | 'waiting'> {
  cancelPendingStoreDeviceServerTouch()
  try {
    const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '')
    const response = await fetch(`${apiUrl}/api/auth/session`, {
      credentials: 'include',
      cache: 'no-store',
      headers: adminSessionHeaders(),
    })
    if (response.status === 401) {
      forgetAuthCheck()
      clearCommonCaches()
      setStoreDevicePendingLogout(false)
      return 'done'
    }
    setStoreDevicePendingLogout(true)
    return response.ok ? 'active' : 'waiting'
  } catch {
    setStoreDevicePendingLogout(true)
    return 'waiting'
  }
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
