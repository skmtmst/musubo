'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { seatBoardEntry, withHonorific } from '@line-crm/shared'
import { describeApiFailure, isApiErrorInstance, isSaveConflict } from '@/components/shared/api-error-message'
import type { StoreDeviceOfflineBannerState } from '@/components/shell/store-device-chrome'
import { notifyToast } from '@/components/shared/toast'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import {
  compareRestaurantTables,
  restaurantTestApi,
  type RestaurantClosure,
  type RestaurantReservation,
  type RestaurantTable,
} from '@/lib/restaurant-test-api'
import {
  STORE_DEVICE_OFFLINE_WRITE_LOCK_REASON,
  STORE_DEVICE_VERIFYING_WRITE_LOCK_REASON,
  formatStoreDeviceOfflineHeadline,
  isStoreDeviceNetworkError,
} from '@/lib/store-device-network'
import {
  clearStoreDeviceOperator,
  isStoreDeviceOperatorError,
  requestStoreDeviceOperatorSelection,
} from '@/lib/store-device-operator-state'
import { hm } from './format'

export type StoreDeviceUncertainWrite = {
  label: string
  verify: (
    freshDayRows: readonly RestaurantReservation[],
    helpers: { fetchDayRows: (dateYmd: string) => Promise<RestaurantReservation[]> },
  ) => Promise<'applied' | 'not_applied'> | 'applied' | 'not_applied'
  onResolvedApplied?: () => void
}

export function resolveStoreDeviceUndoMessage(
  row: RestaurantReservation,
  action: 'visited' | 'depart',
  tables: readonly RestaurantTable[],
): { subject: string; message: string } {
  const tableById = new Map(tables.map((t) => [t.id, t]))
  const entry = seatBoardEntry(row as unknown as Record<string, unknown>)
  let tableSubject = ''
  if (entry.resourceIds.length >= 2) {
    const joined = entry.resourceIds
      .map((id) => tableById.get(id))
      .filter((t): t is RestaurantTable => Boolean(t))
      .sort(compareRestaurantTables)
    if (joined.length >= 2) {
      tableSubject = joined.map((t) => t.code).join('+')
    }
  }
  if (!tableSubject && row.table_id) {
    tableSubject = tableById.get(row.table_id)?.code?.trim() ?? ''
  }
  if (!tableSubject && row.table_label?.trim()) {
    tableSubject = row.table_label.trim()
  }
  if (tableSubject) {
    return {
      subject: tableSubject,
      message: action === 'depart' ? `${tableSubject} を空席にしました` : `${tableSubject} に案内しました`,
    }
  }
  const customerSubject = withHonorific(row.customer_name, 'さま')
  return {
    subject: customerSubject,
    message:
      action === 'depart'
        ? `${customerSubject} を退店にしました`
        : `${customerSubject} を来店にしました`,
  }
}

export function useStoreDeviceResilience({
  enabled,
  accountId,
  storeId,
  dayYmd,
  isTodayView,
  tables,
  getLocalRow,
  onDayLoaded,
  applyAttendance,
  reloadSnapshot,
}: {
  enabled: boolean
  accountId: string
  storeId: string
  dayYmd: string
  isTodayView: boolean
  tables: readonly RestaurantTable[]
  getLocalRow: (id: string) => RestaurantReservation | undefined
  onDayLoaded: (payload: { reservations: RestaurantReservation[]; closures: RestaurantClosure[] }) => void
  applyAttendance: (
    id: string,
    result: Awaited<ReturnType<typeof restaurantTestApi.attendance>>,
  ) => boolean
  reloadSnapshot: () => Promise<void>
}) {
  const [browserOffline, setBrowserOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine === false : false,
  )
  const [fetchOffline, setFetchOffline] = useState(false)
  const [reconnecting, setReconnecting] = useState(false)
  const [lastSyncedAtMs, setLastSyncedAtMs] = useState<number | null>(null)
  const [lastUpdatedHm, setLastUpdatedHm] = useState<string | null>(() =>
    hm(new Date().toISOString()),
  )
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now())
  const [uncertainWrite, setUncertainWrite] = useState<StoreDeviceUncertainWrite | null>(null)

  const reconnectingRef = useRef(false)
  const uncertainWriteRef = useRef<StoreDeviceUncertainWrite | null>(null)
  uncertainWriteRef.current = uncertainWrite
  const undoInFlightIdsRef = useRef<Set<string>>(new Set())

  const isOffline = enabled && (browserOffline || fetchOffline)
  const isOfflineRef = useRef(isOffline)
  isOfflineRef.current = isOffline

  const getLocalRowRef = useRef(getLocalRow)
  getLocalRowRef.current = getLocalRow
  const onDayLoadedRef = useRef(onDayLoaded)
  onDayLoadedRef.current = onDayLoaded
  const applyAttendanceRef = useRef(applyAttendance)
  applyAttendanceRef.current = applyAttendance
  const reloadSnapshotRef = useRef(reloadSnapshot)
  reloadSnapshotRef.current = reloadSnapshot
  const tablesRef = useRef(tables)
  tablesRef.current = tables

  const markSynced = useCallback((nowMs: number = Date.now()) => {
    setLastSyncedAtMs(nowMs)
    setLastUpdatedHm(hm(new Date(nowMs).toISOString()))
    setNowTickMs(nowMs)
    setFetchOffline(false)
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      setBrowserOffline(false)
    }
  }, [])

  const markNetworkDisconnected = useCallback(() => {
    if (!enabled) return
    setFetchOffline(true)
    setNowTickMs(Date.now())
  }, [enabled])

  const fetchDayRows = useCallback(
    async (targetYmd: string): Promise<RestaurantReservation[]> => {
      clearApiReadCache()
      const res = await restaurantTestApi.reservationsDay(accountId, storeId, targetYmd)
      if (!Array.isArray(res.data?.reservations)) {
        throw new Error('読み込めませんでした')
      }
      if (targetYmd === dayYmd) {
        onDayLoadedRef.current({
          reservations: res.data.reservations,
          closures: Array.isArray(res.data?.closures) ? res.data.closures : [],
        })
      }
      return res.data.reservations
    },
    [accountId, storeId, dayYmd],
  )

  const resolveUncertainIfAny = useCallback(
    async (freshDayRows: readonly RestaurantReservation[]) => {
      const pending = uncertainWriteRef.current
      if (!pending) return
      let outcome: 'applied' | 'not_applied' = 'not_applied'
      try {
        outcome = await pending.verify(freshDayRows, { fetchDayRows })
      } catch {
        // 別の日の確認読取まで通信断だった場合はまだ確定させない
        setFetchOffline(true)
        return
      }
      uncertainWriteRef.current = null
      setUncertainWrite(null)
      if (outcome === 'applied') {
        pending.onResolvedApplied?.()
        notifyToast(`確かめました。「${pending.label}」は反映されていました。`, {
          tone: 'success',
          duration: 6000,
        })
      } else {
        notifyToast(
          `確かめました。「${pending.label}」は反映されていませんでした。最新の予約表を確認してから操作してください。`,
          {
            tone: 'error',
            duration: 6000,
          },
        )
      }
    },
    [fetchDayRows],
  )

  const handleDayPollLoaded = useCallback(
    (payload: { reservations: RestaurantReservation[]; closures: RestaurantClosure[] }) => {
      const syncedNow = Date.now()
      markSynced(syncedNow)
      if (uncertainWriteRef.current) {
        void resolveUncertainIfAny(payload.reservations)
      }
    },
    [markSynced, resolveUncertainIfAny],
  )

  const reconnect = useCallback(async (): Promise<boolean> => {
    if (!enabled || !accountId || !storeId) return false
    if (reconnectingRef.current) return false
    reconnectingRef.current = true
    setReconnecting(true)
    try {
      const freshRows = await fetchDayRows(dayYmd)
      markSynced(Date.now())
      await resolveUncertainIfAny(freshRows)
      void reloadSnapshotRef.current().catch(() => {})
      return true
    } catch (error) {
      if (isStoreDeviceNetworkError(error)) {
        setFetchOffline(true)
        setNowTickMs(Date.now())
      }
      return false
    } finally {
      reconnectingRef.current = false
      setReconnecting(false)
    }
  }, [enabled, accountId, storeId, dayYmd, fetchDayRows, markSynced, resolveUncertainIfAny])

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return
    const onOffline = () => {
      setBrowserOffline(true)
      setNowTickMs(Date.now())
    }
    const onOnline = () => {
      setBrowserOffline(false)
      void reconnect()
    }
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    return () => {
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
    }
  }, [enabled, reconnect])

  useEffect(() => {
    if (!enabled || (!isOffline && !uncertainWrite)) return
    setNowTickMs(Date.now())
    const id = window.setInterval(() => {
      setNowTickMs(Date.now())
    }, 15_000)
    return () => window.clearInterval(id)
  }, [enabled, isOffline, uncertainWrite])

  const beginUncertainWrite = useCallback(
    (entry: StoreDeviceUncertainWrite) => {
      if (!enabled) return
      uncertainWriteRef.current = entry
      setUncertainWrite(entry)
      setFetchOffline(true)
      setNowTickMs(Date.now())
    },
    [enabled],
  )

  const showAttendanceUndoToast = useCallback(
    ({
      row,
      action,
      expectedUndoVersion,
    }: {
      row: RestaurantReservation
      action: 'visited' | 'depart'
      expectedUndoVersion: number
    }) => {
      if (!enabled || !accountId || !storeId) return
      const { subject, message } = resolveStoreDeviceUndoMessage(row, action, tablesRef.current)
      const undoAction = action === 'depart' ? 'undo_departure' : 'undo_visit'
      let undoTriggered = false

      notifyToast(message, {
        tone: 'success',
        actionLabel: '元に戻す',
        duration: 8000,
        onAction: () => {
          if (undoTriggered || undoInFlightIdsRef.current.has(row.id)) return
          undoTriggered = true

          if (isOfflineRef.current || uncertainWriteRef.current !== null) {
            notifyToast(
              '通信が切れているため元に戻せません。通信が戻ってから最新の予約表を確認してください。',
              { tone: 'error', duration: 6000 },
            )
            return
          }

          const localCurrent = getLocalRowRef.current(row.id)
          if (
            localCurrent
            && typeof localCurrent.customer_version === 'number'
            && localCurrent.customer_version !== expectedUndoVersion
          ) {
            void reconnect()
            notifyToast(
              'ほかの操作でこの予約が変更されたため、元に戻せませんでした。最新の予約表を表示しています。',
              { tone: 'error', duration: 6000 },
            )
            return
          }

          undoInFlightIdsRef.current.add(row.id)
          void (async () => {
            let sentWrite = false
            try {
              clearApiReadCache()
              const freshEntry = await restaurantTestApi.reservationEntry(accountId, row.id)
              const freshReservation = freshEntry.data?.reservation as
                | { version?: number; customer_version?: number }
                | undefined
              const serverVersion =
                typeof freshReservation?.version === 'number'
                  ? freshReservation.version
                  : freshReservation?.customer_version
              if (typeof serverVersion === 'number' && serverVersion !== expectedUndoVersion) {
                await fetchDayRows(dayYmd).catch(() => {})
                void reloadSnapshotRef.current().catch(() => {})
                notifyToast(
                  'ほかの操作でこの予約が変更されたため、元に戻せませんでした。最新の予約表を表示しています。',
                  { tone: 'error', duration: 6000 },
                )
                return
              }

              sentWrite = true
              const result = await restaurantTestApi.attendance(accountId, row.id, {
                action: undoAction,
                expectedVersion: expectedUndoVersion,
                requestId: crypto.randomUUID(),
              })
              applyAttendanceRef.current(row.id, result)
              markSynced(Date.now())
              void fetchDayRows(dayYmd).catch(() => {})
              void reloadSnapshotRef.current().catch(() => {})
              notifyToast('元に戻しました。', { tone: 'success' })
            } catch (error) {
              if (isStoreDeviceOperatorError(error)) {
                clearStoreDeviceOperator()
                requestStoreDeviceOperatorSelection({
                  reason: describeApiFailure(error, '担当者の確認'),
                })
                return
              }
              if (isSaveConflict(error)) {
                await fetchDayRows(dayYmd).catch(() => {})
                void reloadSnapshotRef.current().catch(() => {})
                const conflictCode = isApiErrorInstance(error) ? error.code : undefined
                notifyToast(
                  conflictCode === 'table_conflict'
                    ? describeApiFailure(error, '元に戻す操作')
                    : 'ほかの操作でこの予約が変更されたため、元に戻せませんでした。最新の予約表を表示しています。',
                  { tone: 'error', duration: 6000 },
                )
                return
              }
              if (isStoreDeviceNetworkError(error)) {
                if (!sentWrite) {
                  setFetchOffline(true)
                  setNowTickMs(Date.now())
                  notifyToast(
                    '通信が切れたため元に戻せませんでした。通信が戻ってから最新の予約表を確認してください。',
                    { tone: 'error', duration: 6000 },
                  )
                  return
                }
                beginUncertainWrite({
                  label: `${subject} を元に戻す操作`,
                  verify: (freshRows) => {
                    const fresh = freshRows.find((r) => r.id === row.id)
                    if (!fresh) return 'not_applied'
                    if (action === 'depart') {
                      return !fresh.departed_at && fresh.status !== 'completed'
                        ? 'applied'
                        : 'not_applied'
                    }
                    return !fresh.arrived_at && !['visited', 'seated'].includes(fresh.status)
                      ? 'applied'
                      : 'not_applied'
                  },
                })
                return
              }
              void fetchDayRows(dayYmd).catch(() => {})
              notifyToast(describeApiFailure(error, '元に戻す操作'), { tone: 'error' })
            } finally {
              undoInFlightIdsRef.current.delete(row.id)
            }
          })()
        },
      })
    },
    [enabled, accountId, storeId, dayYmd, reconnect, fetchDayRows, markSynced, beginUncertainWrite],
  )

  const writeLockedReason = useMemo<string | null>(() => {
    if (!enabled) return null
    if (uncertainWrite) return STORE_DEVICE_VERIFYING_WRITE_LOCK_REASON
    if (isOffline) return STORE_DEVICE_OFFLINE_WRITE_LOCK_REASON
    return null
  }, [enabled, uncertainWrite, isOffline])

  const offlineBanner = useMemo<StoreDeviceOfflineBannerState | null>(() => {
    if (!enabled) return null
    if (uncertainWrite) {
      return {
        kind: 'verifying',
        headline: lastUpdatedHm
          ? `直前の操作（${uncertainWrite.label}）の結果を確かめています — ${lastUpdatedHm} 時点の予約表を表示中`
          : `直前の操作（${uncertainWrite.label}）の結果を確かめています`,
        description:
          '押した直後に通信が切れたため、反映されたかまだ分かりません。自動で送り直さず、通信が戻り次第最新の予約表を読み込んで結果をお知らせします。',
        reconnecting,
        onRetry: reconnect,
      }
    }
    if (isOffline) {
      return {
        kind: 'offline',
        headline: formatStoreDeviceOfflineHeadline(lastUpdatedHm, lastSyncedAtMs, nowTickMs),
        description:
          '新しいLINE予約や変更が反映されていません。古い表での案内ミスを防ぐため、新規受付・変更は通信が戻るまで止めています。',
        reconnecting,
        onRetry: reconnect,
      }
    }
    return null
  }, [
    enabled,
    uncertainWrite,
    isOffline,
    isTodayView,
    lastUpdatedHm,
    lastSyncedAtMs,
    nowTickMs,
    reconnecting,
    reconnect,
  ])

  return {
    isOffline,
    uncertainWrite,
    writeLockedReason,
    offlineBanner,
    lastUpdatedHm,
    handleDayPollLoaded,
    markNetworkDisconnected,
    beginUncertainWrite,
    showAttendanceUndoToast,
    reconnect,
  }
}
