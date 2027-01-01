'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  useRegisterStoreDeviceChrome,
  type StoreDeviceOfflineBannerState,
  type StoreDeviceStoreOption,
} from '@/components/shell/store-device-chrome'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { useAccount } from '@/contexts/account-context'
import { jstCalendar } from '@/lib/jst-datetime'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import { canEditFeature } from '@/lib/staff-capability'
import { useStaffRole } from '@/lib/staff-role'
import {
  STORE_DEVICE_OFFLINE_WRITE_LOCK_REASON,
  isStoreDeviceNetworkError,
} from '@/lib/store-device-network'

export type StoreDeviceCheckoutCustomer = {
  friendId: string
  displayName: string
  customerName: string | null
  maskedPhone: string | null
  reservationId: string | null
  tableLabel: string | null
  startsAt: string | null
  status: string | null
}

const pad2 = (n: number) => String(n).padStart(2, '0')

export function jstTodayYmd(at: Date = new Date()): string {
  const cal = jstCalendar(at)
  return `${cal.getUTCFullYear()}-${pad2(cal.getUTCMonth() + 1)}-${pad2(cal.getUTCDate())}`
}

export function jstNowHm(at: Date = new Date()): string {
  const cal = jstCalendar(at)
  return `${pad2(cal.getUTCHours())}:${pad2(cal.getUTCMinutes())}`
}

export function jstHmFromIso(iso: string | null | undefined): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  return jstNowHm(new Date(ms))
}

/** 店舗共用端末の画面表示用に電話番号の先頭も伏せた `***-****-1234` 形式にそろえる。 */
export function formatStoreDeviceMaskedPhone(value: string | null | undefined): string | null {
  if (!value) return null
  const tail = value.replace(/\D/g, '').slice(-4)
  return tail.length === 4 ? `***-****-${tail}` : '***-****-****'
}

export function useStoreDeviceCheckoutContext() {
  const { selectedAccountId, accounts } = useAccount()
  const accountId = selectedAccountId || accounts[0]?.id || ''
  const accountName =
    accounts.find((item) => item.id === accountId)?.displayName
    ?? accounts.find((item) => item.id === accountId)?.name
    ?? ''

  const role = useStaffRole()
  const readOnly = role === 'viewer'
  const canAct = role !== null && canEditFeature('/restaurant-test/reservations', role) && !readOnly
  const permissionLockedReason = usePermissionLockReason(canAct)

  const [stores, setStores] = useState<StoreDeviceStoreOption[]>([])
  const [selectedStoreId, setSelectedStoreId] = useState('')
  const [storeLoading, setStoreLoading] = useState(true)
  const [storeError, setStoreError] = useState('')
  const [updatedAtLabel, setUpdatedAtLabel] = useState<string | null>(null)
  const [lastSyncedAtMs, setLastSyncedAtMs] = useState<number | null>(null)
  const [isOffline, setIsOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false,
  )
  const [reconnecting, setReconnecting] = useState(false)
  const retryHandlerRef = useRef<(() => Promise<void>) | null>(null)
  const storeLoadSeqRef = useRef(0)

  const markSyncedNow = useCallback(() => {
    const now = new Date()
    setUpdatedAtLabel(jstNowHm(now))
    setLastSyncedAtMs(now.getTime())
    setIsOffline(false)
  }, [])

  const markNetworkErrorIfOffline = useCallback((error: unknown): boolean => {
    if (isStoreDeviceNetworkError(error) || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      setIsOffline(true)
      return true
    }
    return false
  }, [])

  const loadStores = useCallback(async () => {
    const seq = ++storeLoadSeqRef.current
    if (!accountId) {
      setStores([])
      setSelectedStoreId('')
      setStoreLoading(false)
      return
    }
    setStoreLoading(true)
    setStoreError('')
    try {
      const [listRes, contextRes] = await Promise.all([
        restaurantTestApi.listStores(accountId),
        restaurantTestApi.storeContext(accountId).catch(() => null),
      ])
      if (seq !== storeLoadSeqRef.current) return
      const activeStores = (listRes.data.stores ?? [])
        .filter((item) => item.status === 'active')
        .map((item) => ({ id: item.id, name: item.name }))
      setStores(activeStores)
      const preferred =
        contextRes?.data?.selectedStore?.id
        && activeStores.some((item) => item.id === contextRes.data.selectedStore?.id)
          ? contextRes.data.selectedStore.id
          : activeStores[0]?.id ?? ''
      setSelectedStoreId((prev) =>
        prev && activeStores.some((item) => item.id === prev) ? prev : preferred,
      )
      markSyncedNow()
    } catch (error) {
      if (seq !== storeLoadSeqRef.current) return
      if (!markNetworkErrorIfOffline(error)) {
        setStoreError(describeApiFailure(error, '店舗情報の読み込み'))
      } else {
        setStoreError('通信が切れているため店舗情報を読み込めませんでした。')
      }
    } finally {
      if (seq === storeLoadSeqRef.current) {
        setStoreLoading(false)
      }
    }
  }, [accountId, markNetworkErrorIfOffline, markSyncedNow])

  useEffect(() => {
    void loadStores()
  }, [loadStores])

  useEffect(() => {
    const onOffline = () => setIsOffline(true)
    const onOnline = () => {
      setIsOffline(false)
      if (retryHandlerRef.current) {
        void retryHandlerRef.current()
      }
    }
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    return () => {
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
    }
  }, [])

  const registerRetryHandler = useCallback((fn: () => Promise<void>) => {
    retryHandlerRef.current = fn
  }, [])

  const handleReconnect = useCallback(async () => {
    if (reconnecting) return
    setReconnecting(true)
    try {
      await loadStores()
      if (retryHandlerRef.current) {
        await retryHandlerRef.current()
      }
    } finally {
      setReconnecting(false)
    }
  }, [loadStores, reconnecting])

  const storeName =
    stores.find((item) => item.id === selectedStoreId)?.name || accountName || '店舗端末'

  const offlineBanner: StoreDeviceOfflineBannerState | null = useMemo(() => {
    if (!isOffline) return null
    const elapsedMinutes =
      lastSyncedAtMs !== null ? Math.max(0, Math.floor((Date.now() - lastSyncedAtMs) / 60_000)) : 0
    const headline = updatedAtLabel
      ? elapsedMinutes >= 1
        ? `通信が切れています — ${updatedAtLabel} 時点の情報を表示中（${elapsedMinutes}分前）`
        : `通信が切れています — ${updatedAtLabel} 時点の情報を表示中`
      : '通信が切れています — 最新の情報を取得できていません'
    return {
      kind: 'offline',
      headline,
      description: '二重の押印や消込を防ぐため、通信が戻るまで更新操作を止めています。',
      reconnecting,
      onRetry: handleReconnect,
    }
  }, [handleReconnect, isOffline, lastSyncedAtMs, reconnecting, updatedAtLabel])

  useRegisterStoreDeviceChrome(true, {
    storeName,
    stores,
    selectedStoreId,
    lineAccountId: accountId || null,
    onSelectStore: stores.length > 1 ? setSelectedStoreId : null,
    updatedAtLabel: isOffline ? null : updatedAtLabel,
    canWrite: false,
    readOnly,
    createDisabled: true,
    onOpenCreate: null,
    offlineBanner,
  })

  const writeLockedReason = isOffline
    ? STORE_DEVICE_OFFLINE_WRITE_LOCK_REASON
    : !canAct
      ? (permissionLockedReason ?? '閲覧のみの権限です')
      : undefined

  return {
    accountId,
    storeName,
    stores,
    selectedStoreId,
    setSelectedStoreId,
    storeLoading,
    storeError,
    reloadStores: loadStores,
    canAct,
    readOnly,
    isOffline,
    writeLockedReason,
    markSyncedNow,
    markNetworkErrorIfOffline,
    registerRetryHandler,
  }
}

/* ── クーポン消込の結果不明（通信途絶）保護用の控え ── */
export type CouponUnsettledPayload = {
  storeId: string
  friendId: string
  friendName: string
  couponId: string
  couponTitle: string
}

export type CouponUnsettledState = {
  readonly accountId: string
  readonly payload: CouponUnsettledPayload
  readonly requestId: string
  readonly phase: 'first' | 'unknown' | 'retry'
  readonly refused: boolean
}

const couponWrites = new Map<string, CouponUnsettledState>()
const couponListeners = new Set<() => void>()

function notifyCouponWrites() {
  for (const listener of [...couponListeners]) listener()
}

function classifyCouponReply(caught: unknown): 'refused' | 'unknown' {
  const e = caught as { status?: unknown } | null
  const status = e?.status
  if (typeof status !== 'number' || status === 408 || status === 429) return 'unknown'
  return status >= 400 && status < 500 ? 'refused' : 'unknown'
}

export function readCouponUnsettledWrite(accountId: string): CouponUnsettledState | null {
  return couponWrites.get(accountId) ?? null
}

export function subscribeCouponUnsettledWrites(listener: () => void): () => void {
  couponListeners.add(listener)
  return () => {
    couponListeners.delete(listener)
  }
}

export function startCouponUnsettledWrite(
  accountId: string,
  payload: CouponUnsettledPayload,
  makeRequestId: () => string,
): CouponUnsettledState | null {
  const current = couponWrites.get(accountId) ?? null
  if (!current) {
    const created: CouponUnsettledState = {
      accountId,
      payload,
      requestId: makeRequestId(),
      phase: 'first',
      refused: false,
    }
    couponWrites.set(accountId, created)
    notifyCouponWrites()
    return created
  }
  if (
    current.phase !== 'unknown'
    || current.payload.storeId !== payload.storeId
    || current.payload.friendId !== payload.friendId
    || current.payload.couponId !== payload.couponId
  ) {
    return null
  }
  const retrying: CouponUnsettledState = { ...current, phase: 'retry' }
  couponWrites.set(accountId, retrying)
  notifyCouponWrites()
  return retrying
}

export function replyCouponUnsettledWrite(
  write: CouponUnsettledState,
  caught: unknown | null,
): boolean {
  const current = couponWrites.get(write.accountId)
  if (!current || current.requestId !== write.requestId) return false
  if (caught === null) {
    couponWrites.delete(write.accountId)
    notifyCouponWrites()
    return false
  }
  const reply = classifyCouponReply(caught)
  if (current.phase === 'first' && reply === 'refused') {
    couponWrites.delete(write.accountId)
    notifyCouponWrites()
    return false
  }
  const next: CouponUnsettledState = {
    ...current,
    phase: 'unknown',
    refused: current.refused || reply === 'refused',
  }
  couponWrites.set(write.accountId, next)
  notifyCouponWrites()
  return true
}

export function forgetCouponUnsettledWrites(): void {
  couponWrites.clear()
  notifyCouponWrites()
}
