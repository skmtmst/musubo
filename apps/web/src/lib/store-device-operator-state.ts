'use client'

import { useSyncExternalStore } from 'react'
import {
  STORE_DEVICE_OPERATOR_INVALID_CODE,
  STORE_DEVICE_OPERATOR_REQUIRED_CODE,
} from '@line-crm/shared'
import { isApiErrorInstance } from '@/components/shared/api-error-message'

export type StoreDeviceSelectedOperator = {
  id: string
  name: string
  storeId: string
}

export type StoreDeviceOperatorPromptRequest = {
  reason: string
  onSelected?: () => void
}

const OPERATOR_STORAGE_KEY = 'lh_store_device_operator'
const LOCK_STORAGE_KEY = 'lh_store_device_locked'
const SESSION_STARTED_STORAGE_KEY = 'lh_store_device_session_started_at'
const LAST_ACTIVE_STORAGE_KEY = 'lh_store_device_last_active_at'
const LAST_SERVER_TOUCH_STORAGE_KEY = 'lh_store_device_last_server_touch_at'
const PENDING_LOGOUT_STORAGE_KEY = 'lh_store_device_pending_logout'
export const STORE_DEVICE_SERVER_TOUCH_INTERVAL_MS = 5 * 60 * 1000
export const STORE_DEVICE_OPERATOR_PROMPT_EVENT = 'lh:store-device-operator-prompt'

let cachedOperator: StoreDeviceSelectedOperator | null | undefined = undefined
let cachedLockReason: 'manual' | 'idle' | null | undefined = undefined
let cachedSessionStartedAtMs: number | null | undefined = undefined
let cachedLastActiveAtMs: number | null | undefined = undefined
let cachedLastActiveMonoMs: number | null = null
let cachedLastServerTouchAtMs: number | null | undefined = undefined
let cachedPendingLogout: boolean | undefined = undefined
let storageListenerAttached = false
const listeners = new Set<() => void>()

function readMonoNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : 0
}

function emitChange(): void {
  for (const listener of listeners) listener()
}

function readStoredOperator(): StoreDeviceSelectedOperator | null {
  if (typeof window === 'undefined') return null
  try {
    const raw =
      window.localStorage.getItem(OPERATOR_STORAGE_KEY)
      ?? window.sessionStorage.getItem(OPERATOR_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoreDeviceSelectedOperator> | null
    if (
      parsed
      && typeof parsed.id === 'string'
      && parsed.id.trim()
      && typeof parsed.name === 'string'
      && parsed.name.trim()
      && typeof parsed.storeId === 'string'
      && parsed.storeId.trim()
    ) {
      return {
        id: parsed.id.trim(),
        name: parsed.name.trim(),
        storeId: parsed.storeId.trim(),
      }
    }
  } catch {
    // ストレージが使えない環境ではメモリ状態だけを使う
  }
  return null
}

function readStoredLockReason(): 'manual' | 'idle' | null {
  if (typeof window === 'undefined') return null
  try {
    const raw =
      window.localStorage.getItem(LOCK_STORAGE_KEY)
      ?? window.sessionStorage.getItem(LOCK_STORAGE_KEY)
    if (raw === 'manual' || raw === 'idle') return raw
  } catch {
    // ignore
  }
  return null
}

function readStoredLastActiveAt(): number | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(LAST_ACTIVE_STORAGE_KEY)
    if (!raw) return null
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  } catch {
    // ignore
  }
  return null
}

function readStoredLastServerTouchAt(): number | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(LAST_SERVER_TOUCH_STORAGE_KEY)
    if (!raw) return null
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  } catch {
    // ignore
  }
  return null
}

function readStoredPendingLogout(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(PENDING_LOGOUT_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function syncStoreDeviceStateFromStorage(): void {
  const prevLastActive = cachedLastActiveAtMs
  const nextLastActive = readStoredLastActiveAt()
  cachedOperator = readStoredOperator()
  cachedLockReason = readStoredLockReason()
  cachedLastActiveAtMs = nextLastActive
  if (nextLastActive === null) {
    cachedLastActiveMonoMs = null
  } else if (prevLastActive !== nextLastActive || cachedLastActiveMonoMs === null) {
    cachedLastActiveMonoMs = readMonoNowMs() - Math.max(0, Date.now() - nextLastActive)
  }
  cachedLastServerTouchAtMs = readStoredLastServerTouchAt()
  cachedPendingLogout = readStoredPendingLogout()
  emitChange()
}

function ensureStorageListener(): void {
  if (storageListenerAttached || typeof window === 'undefined') return
  storageListenerAttached = true
  window.addEventListener('storage', (event: StorageEvent) => {
    if (
      event.key === null
      || event.key === OPERATOR_STORAGE_KEY
      || event.key === LOCK_STORAGE_KEY
      || event.key === SESSION_STARTED_STORAGE_KEY
      || event.key === LAST_ACTIVE_STORAGE_KEY
      || event.key === LAST_SERVER_TOUCH_STORAGE_KEY
      || event.key === PENDING_LOGOUT_STORAGE_KEY
    ) {
      syncStoreDeviceStateFromStorage()
    }
  })
}

export function getStoreDeviceOperator(storeId?: string | null): StoreDeviceSelectedOperator | null {
  if (cachedOperator === undefined) {
    cachedOperator = readStoredOperator()
  }
  if (!cachedOperator) return null
  if (storeId && cachedOperator.storeId !== storeId) return null
  return cachedOperator
}

export function setStoreDeviceOperator(next: StoreDeviceSelectedOperator | null): void {
  cachedOperator = next
  if (typeof window !== 'undefined') {
    try {
      if (next) {
        window.localStorage.setItem(OPERATOR_STORAGE_KEY, JSON.stringify(next))
      } else {
        window.localStorage.removeItem(OPERATOR_STORAGE_KEY)
      }
      window.sessionStorage.removeItem(OPERATOR_STORAGE_KEY)
    } catch {
      // ignore
    }
  }
  emitChange()
}

export function clearStoreDeviceOperator(): void {
  setStoreDeviceOperator(null)
}

export function getStoreDeviceLockReason(): 'manual' | 'idle' | null {
  if (cachedLockReason === undefined) {
    cachedLockReason = readStoredLockReason()
  }
  return cachedLockReason
}

export function setStoreDeviceLockReason(next: 'manual' | 'idle' | null): void {
  cachedLockReason = next
  if (typeof window !== 'undefined') {
    try {
      if (next) {
        window.localStorage.setItem(LOCK_STORAGE_KEY, next)
      } else {
        window.localStorage.removeItem(LOCK_STORAGE_KEY)
      }
      window.sessionStorage.removeItem(LOCK_STORAGE_KEY)
    } catch {
      // ignore
    }
  }
  emitChange()
}

export function getStoreDeviceLastActiveAt(): number | null {
  if (cachedLastActiveAtMs === undefined) {
    const stored = readStoredLastActiveAt()
    cachedLastActiveAtMs = stored
    if (stored !== null && cachedLastActiveMonoMs === null) {
      cachedLastActiveMonoMs = readMonoNowMs() - Math.max(0, Date.now() - stored)
    }
  }
  return cachedLastActiveAtMs ?? null
}

/**
 * 壁時計の差と単調増加時計（performance.now）の差の大きい方で無操作経過時間を測る。
 * 端末の時計が過去へ戻されても30分ロックが延びず、スリープ復帰で壁時計だけ進んだ場合も即検知する。
 */
export function getStoreDeviceIdleElapsedMs(nowMs: number = Date.now()): number | null {
  const lastWall = getStoreDeviceLastActiveAt()
  if (lastWall === null) return null
  const wallDiff = nowMs - lastWall
  const monoDiff =
    cachedLastActiveMonoMs !== null ? readMonoNowMs() - cachedLastActiveMonoMs : 0
  return Math.max(0, wallDiff, monoDiff)
}

export function ensureStoreDeviceLastActiveAt(nowMs: number = Date.now()): number {
  const existing = readStoredLastActiveAt()
  if (existing !== null) {
    if (cachedLastActiveAtMs !== existing || cachedLastActiveMonoMs === null) {
      cachedLastActiveMonoMs = readMonoNowMs() - Math.max(0, nowMs - existing)
    }
    cachedLastActiveAtMs = existing
    return existing
  }
  cachedLastActiveAtMs = nowMs
  cachedLastActiveMonoMs = readMonoNowMs()
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LAST_ACTIVE_STORAGE_KEY, String(nowMs))
    } catch {
      // ignore
    }
  }
  return nowMs
}

export function touchStoreDeviceLastActiveAt(
  nowMs: number = Date.now(),
  minIntervalMs: number = 1_000,
): void {
  const monoNow = readMonoNowMs()
  const prev = cachedLastActiveAtMs ?? readStoredLastActiveAt()
  if (
    prev !== null
    && nowMs >= prev
    && nowMs - prev < minIntervalMs
    && (cachedLastActiveMonoMs === null || monoNow - cachedLastActiveMonoMs < minIntervalMs)
  ) {
    return
  }
  cachedLastActiveAtMs = nowMs
  cachedLastActiveMonoMs = monoNow
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LAST_ACTIVE_STORAGE_KEY, String(nowMs))
    } catch {
      // ignore
    }
  }
}

export function getStoreDeviceLastServerTouchAt(): number | null {
  const stored = readStoredLastServerTouchAt()
  if (stored !== null) {
    cachedLastServerTouchAtMs = stored
    return stored
  }
  return cachedLastServerTouchAtMs ?? null
}

export function setStoreDeviceLastServerTouchAt(nowMs: number | null): void {
  cachedLastServerTouchAtMs = nowMs
  if (typeof window !== 'undefined') {
    try {
      if (nowMs === null) {
        window.localStorage.removeItem(LAST_SERVER_TOUCH_STORAGE_KEY)
      } else {
        window.localStorage.setItem(LAST_SERVER_TOUCH_STORAGE_KEY, String(nowMs))
      }
    } catch {
      // ignore
    }
  }
}

export function getStoreDevicePendingLogout(): boolean {
  if (cachedPendingLogout === undefined) {
    cachedPendingLogout = readStoredPendingLogout()
  }
  return cachedPendingLogout
}

export function setStoreDevicePendingLogout(pending: boolean): void {
  cachedPendingLogout = pending
  if (typeof window !== 'undefined') {
    try {
      if (pending) {
        window.localStorage.setItem(PENDING_LOGOUT_STORAGE_KEY, '1')
      } else {
        window.localStorage.removeItem(PENDING_LOGOUT_STORAGE_KEY)
      }
    } catch {
      // ignore
    }
  }
  emitChange()
}

export function clearStoreDeviceOperatorAndLock(): void {
  cachedOperator = null
  cachedLockReason = null
  cachedSessionStartedAtMs = null
  cachedLastActiveAtMs = null
  cachedLastActiveMonoMs = null
  cachedLastServerTouchAtMs = null
  cachedPendingLogout = false
  if (typeof window !== 'undefined') {
    for (const storage of [window.localStorage, window.sessionStorage]) {
      try {
        storage.removeItem(OPERATOR_STORAGE_KEY)
        storage.removeItem(LOCK_STORAGE_KEY)
        storage.removeItem(SESSION_STARTED_STORAGE_KEY)
        storage.removeItem(LAST_ACTIVE_STORAGE_KEY)
        storage.removeItem(LAST_SERVER_TOUCH_STORAGE_KEY)
        storage.removeItem(PENDING_LOGOUT_STORAGE_KEY)
      } catch {
        // ignore
      }
    }
  }
  emitChange()
}

export function ensureStoreDeviceSessionStartedAt(nowMs: number = Date.now()): number {
  if (
    typeof cachedSessionStartedAtMs === 'number'
    && Number.isFinite(cachedSessionStartedAtMs)
    && cachedSessionStartedAtMs > 0
  ) {
    return cachedSessionStartedAtMs
  }
  if (typeof window !== 'undefined') {
    try {
      const raw =
        window.localStorage.getItem(SESSION_STARTED_STORAGE_KEY)
        ?? window.sessionStorage.getItem(SESSION_STARTED_STORAGE_KEY)
      if (raw) {
        const parsed = Number(raw)
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= nowMs + 60_000) {
          cachedSessionStartedAtMs = parsed
          window.localStorage.setItem(SESSION_STARTED_STORAGE_KEY, String(parsed))
          return parsed
        }
      }
      window.localStorage.setItem(SESSION_STARTED_STORAGE_KEY, String(nowMs))
    } catch {
      // ignore
    }
  }
  cachedSessionStartedAtMs = nowMs
  return nowMs
}

export function setStoreDeviceSessionStartedAtForTest(startedAtMs: number | null): void {
  cachedSessionStartedAtMs = startedAtMs ?? undefined
  if (typeof window !== 'undefined') {
    try {
      if (startedAtMs === null) {
        window.localStorage.removeItem(SESSION_STARTED_STORAGE_KEY)
        window.sessionStorage.removeItem(SESSION_STARTED_STORAGE_KEY)
      } else {
        window.localStorage.setItem(SESSION_STARTED_STORAGE_KEY, String(startedAtMs))
      }
    } catch {
      // ignore
    }
  }
  emitChange()
}

export function storeDeviceOperatorHeaders(): Record<string, string> {
  const current = getStoreDeviceOperator()
  if (!current) return {}
  return { 'X-Store-Device-Operator-Id': current.id }
}

export function subscribeStoreDeviceState(listener: () => void): () => void {
  ensureStorageListener()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useStoreDeviceOperator(storeId?: string | null): StoreDeviceSelectedOperator | null {
  return useSyncExternalStore(
    subscribeStoreDeviceState,
    () => getStoreDeviceOperator(storeId),
    () => null,
  )
}

export function useStoreDeviceLockReason(): 'manual' | 'idle' | null {
  return useSyncExternalStore(
    subscribeStoreDeviceState,
    getStoreDeviceLockReason,
    () => null,
  )
}

export function useStoreDevicePendingLogout(): boolean {
  return useSyncExternalStore(
    subscribeStoreDeviceState,
    getStoreDevicePendingLogout,
    () => false,
  )
}

export function isStoreDeviceOperatorError(error: unknown): boolean {
  return (
    isApiErrorInstance(error)
    && (error.code === STORE_DEVICE_OPERATOR_REQUIRED_CODE
      || error.code === STORE_DEVICE_OPERATOR_INVALID_CODE)
  )
}

export function requestStoreDeviceOperatorSelection(request: StoreDeviceOperatorPromptRequest): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent<StoreDeviceOperatorPromptRequest>(STORE_DEVICE_OPERATOR_PROMPT_EVENT, {
      detail: request,
    }),
  )
}

export function ensureStoreDeviceOperator(
  storeId: string | null | undefined,
  action: () => void,
  reason = '操作する前に、あなたの名前（担当者）を選んでください。',
): boolean {
  if (getStoreDeviceOperator(storeId)) {
    action()
    return true
  }
  requestStoreDeviceOperatorSelection({ reason, onSelected: action })
  return false
}
