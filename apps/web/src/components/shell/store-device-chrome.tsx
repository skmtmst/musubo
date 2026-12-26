'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

export type StoreDeviceStoreOption = {
  id: string
  name: string
}

export type StoreDeviceOfflineBannerState = {
  kind: 'offline' | 'verifying'
  headline: string
  description: string
  reconnecting: boolean
  onRetry: () => void | Promise<unknown>
}

export type StoreDeviceChromeState = {
  storeName: string
  stores: readonly StoreDeviceStoreOption[]
  selectedStoreId: string
  lineAccountId?: string | null
  onSelectStore: ((storeId: string) => void) | null
  updatedAtLabel: string | null
  canWrite: boolean
  readOnly: boolean
  createDisabled: boolean
  createLabel?: string | null
  createLockedReason?: string | null
  onOpenCreate: (() => void) | null
  offlineBanner?: StoreDeviceOfflineBannerState | null
}

const DEFAULT_CHROME_STATE: StoreDeviceChromeState = {
  storeName: '',
  stores: [],
  selectedStoreId: '',
  lineAccountId: null,
  onSelectStore: null,
  updatedAtLabel: null,
  canWrite: false,
  readOnly: false,
  createDisabled: true,
  createLabel: null,
  createLockedReason: null,
  onOpenCreate: null,
  offlineBanner: null,
}

type StoreDeviceChromeContextValue = {
  state: StoreDeviceChromeState
  setChromeState: (next: StoreDeviceChromeState) => void
  resetChromeState: () => void
}

const StoreDeviceChromeContext = createContext<StoreDeviceChromeContextValue>({
  state: DEFAULT_CHROME_STATE,
  setChromeState: () => undefined,
  resetChromeState: () => undefined,
})

function sameStores(
  a: readonly StoreDeviceStoreOption[],
  b: readonly StoreDeviceStoreOption[],
): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  return a.every((item, index) => item.id === b[index]?.id && item.name === b[index]?.name)
}

function sameOfflineBanner(
  a: StoreDeviceOfflineBannerState | null | undefined,
  b: StoreDeviceOfflineBannerState | null | undefined,
): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    a.kind === b.kind
    && a.headline === b.headline
    && a.description === b.description
    && a.reconnecting === b.reconnecting
    && a.onRetry === b.onRetry
  )
}

function sameChromeState(a: StoreDeviceChromeState, b: StoreDeviceChromeState): boolean {
  return (
    a.storeName === b.storeName
    && sameStores(a.stores, b.stores)
    && a.selectedStoreId === b.selectedStoreId
    && (a.lineAccountId ?? null) === (b.lineAccountId ?? null)
    && a.onSelectStore === b.onSelectStore
    && a.updatedAtLabel === b.updatedAtLabel
    && a.canWrite === b.canWrite
    && a.readOnly === b.readOnly
    && a.createDisabled === b.createDisabled
    && (a.createLabel ?? null) === (b.createLabel ?? null)
    && (a.createLockedReason ?? null) === (b.createLockedReason ?? null)
    && a.onOpenCreate === b.onOpenCreate
    && sameOfflineBanner(a.offlineBanner, b.offlineBanner)
  )
}

export function StoreDeviceChromeProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<StoreDeviceChromeState>(DEFAULT_CHROME_STATE)
  const setChromeState = useCallback((next: StoreDeviceChromeState) => {
    setState((prev) => (sameChromeState(prev, next) ? prev : next))
  }, [])
  const resetChromeState = useCallback(() => {
    setState((prev) => (sameChromeState(prev, DEFAULT_CHROME_STATE) ? prev : DEFAULT_CHROME_STATE))
  }, [])
  const value = useMemo(
    () => ({ state, setChromeState, resetChromeState }),
    [state, setChromeState, resetChromeState],
  )
  return (
    <StoreDeviceChromeContext.Provider value={value}>
      {children}
    </StoreDeviceChromeContext.Provider>
  )
}

export function useStoreDeviceChrome(): StoreDeviceChromeState {
  return useContext(StoreDeviceChromeContext).state
}

export function useRegisterStoreDeviceChrome(enabled: boolean, next: StoreDeviceChromeState): void {
  const { setChromeState, resetChromeState } = useContext(StoreDeviceChromeContext)
  useEffect(() => {
    if (!enabled) return
    setChromeState(next)
  }, [
    enabled,
    setChromeState,
    next.storeName,
    next.stores,
    next.selectedStoreId,
    next.lineAccountId,
    next.onSelectStore,
    next.updatedAtLabel,
    next.canWrite,
    next.readOnly,
    next.createDisabled,
    next.createLabel,
    next.createLockedReason,
    next.onOpenCreate,
    next.offlineBanner,
  ])
  useEffect(() => {
    if (!enabled) return
    return () => resetChromeState()
  }, [enabled, resetChromeState])
}
