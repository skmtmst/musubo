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
export const STORE_DEVICE_OPERATOR_PROMPT_EVENT = 'lh:store-device-operator-prompt'

let cachedOperator: StoreDeviceSelectedOperator | null | undefined = undefined
let cachedLockReason: 'manual' | 'idle' | null | undefined = undefined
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
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(OPERATOR_STORAGE_KEY)
      window.sessionStorage.removeItem(LOCK_STORAGE_KEY)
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
