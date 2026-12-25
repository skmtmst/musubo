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
export const STORE_DEVICE_OPERATOR_PROMPT_EVENT = 'lh:store-device-operator-prompt'

let cachedOperator: StoreDeviceSelectedOperator | null | undefined = undefined
let cachedLockReason: 'manual' | 'idle' | null | undefined = undefined
let cachedSessionStartedAtMs: number | null | undefined = undefined
const listeners = new Set<() => void>()

function emitChange(): void {
  for (const listener of listeners) listener()
}

function readStoredOperator(): StoreDeviceSelectedOperator | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(OPERATOR_STORAGE_KEY)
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
    // sessionStorage が使えない環境ではメモリ状態だけを使う
  }
  return null
}

function readStoredLockReason(): 'manual' | 'idle' | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(LOCK_STORAGE_KEY)
    if (raw === 'manual' || raw === 'idle') return raw
  } catch {
    // ignore
  }
  return null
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
        window.sessionStorage.setItem(OPERATOR_STORAGE_KEY, JSON.stringify(next))
      } else {
        window.sessionStorage.removeItem(OPERATOR_STORAGE_KEY)
      }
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
        window.sessionStorage.setItem(LOCK_STORAGE_KEY, next)
      } else {
        window.sessionStorage.removeItem(LOCK_STORAGE_KEY)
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
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(OPERATOR_STORAGE_KEY)
      window.sessionStorage.removeItem(LOCK_STORAGE_KEY)
      window.sessionStorage.removeItem(SESSION_STARTED_STORAGE_KEY)
    } catch {
      // ignore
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
      const raw = window.sessionStorage.getItem(SESSION_STARTED_STORAGE_KEY)
      if (raw) {
        const parsed = Number(raw)
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= nowMs + 60_000) {
          cachedSessionStartedAtMs = parsed
          return parsed
        }
      }
      window.sessionStorage.setItem(SESSION_STARTED_STORAGE_KEY, String(nowMs))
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
        window.sessionStorage.removeItem(SESSION_STARTED_STORAGE_KEY)
      } else {
        window.sessionStorage.setItem(SESSION_STARTED_STORAGE_KEY, String(startedAtMs))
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
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useStoreDeviceOperator(storeId?: string | null): StoreDeviceSelectedOperator | null {
  const current = useSyncExternalStore(
    subscribeStoreDeviceState,
    () => getStoreDeviceOperator(storeId),
    () => null,
  )
  return current
}

export function useStoreDeviceLockReason(): 'manual' | 'idle' | null {
  return useSyncExternalStore(
    subscribeStoreDeviceState,
    getStoreDeviceLockReason,
    () => null,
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
