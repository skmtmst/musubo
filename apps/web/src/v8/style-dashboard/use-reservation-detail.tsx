'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import { useSaveFormErrors } from '@/components/shared/save-form-errors'
import { notifyToast } from '@/components/shared/toast'
import { restaurantTestApi, type RestaurantMenuItem, type RestaurantReservation, type RestaurantTable } from '@/lib/restaurant-test-api'
import { ReservationDetailDialog } from '@/v8/restaurant-reservations/index'
import { useFutureVisitConfirm } from '@/v8/restaurant-reservations/public/future-visit-confirm/index'

/** 飲食店ダッシュボードの予約の詳細。盤と「予約済みのお客さま」で、来店・退店・無断・取り消しを同じ動きにする。 */
export function useReservationDetail({ accountId, scope, findRow, tables, courses, busy, canWrite, onChanged, onCancelReservation, onEditReservation }: {
  accountId: string
  /** 開いた時と違う店・日付・条件になったら詳細を閉じるための目印。 */
  scope: string
  findRow: (id: string) => RestaurantReservation | undefined
  tables: RestaurantTable[]
  courses: RestaurantMenuItem[]
  busy: boolean
  canWrite: boolean
  /** 予約が変わった時・断られた時に一覧を読み直す。 */
  onChanged: () => void
  onCancelReservation: (reservation: RestaurantReservation) => void
  onEditReservation: (id: string) => void
}) {
  const [target, setTarget] = useState<{ scope: string; id: string } | null>(null)
  const [working, setWorking] = useState(false)
  const saveErrors = useSaveFormErrors()
  const activeRef = useRef(true)
  useEffect(() => {
    activeRef.current = true
    return () => { activeRef.current = false }
  }, [])

  const detailId = target?.scope === scope ? target.id : ''
  const detailedReservation = detailId ? findRow(detailId) ?? null : null
  const operationScope = useMemo(() => ({ scope, detailId }), [scope, detailId])
  /* 先の日付の予約を来店にする前の確かめ（予約台帳と同じ窓）。詳細を閉じる・日付を変えると「やめる」で閉じる。 */
  const futureVisit = useFutureVisitConfirm(operationScope)
  const attendanceLock = useRef(false)

  const handleAttendance = async (
    id: string,
    action: 'visited' | 'depart' | 'undo_departure' | 'undo_visit' | 'no_show',
    checkout?: { checkoutAmount?: number; requestId: string },
  ) => {
    const row = findRow(id)
    if (!canWrite || busy || working || attendanceLock.current || !row) return undefined
    attendanceLock.current = true
    try {
      // 確かめの窓の間は背後を「処理中」にしない。送信を始めてから出す。
      if (action === 'visited' && row.attendanceWarning) {
        const confirmed = await futureVisit.confirm({ customerName: row.customer_name, startsAt: row.starts_at, warning: row.attendanceWarning })
        if (!confirmed || !activeRef.current) return undefined
      }
      return await sendAttendance(id, action, row, checkout)
    } finally { attendanceLock.current = false }
  }

  const sendAttendance = async (
    id: string,
    action: 'visited' | 'depart' | 'undo_departure' | 'undo_visit' | 'no_show',
    row: RestaurantReservation,
    checkout?: { checkoutAmount?: number; requestId: string },
  ) => {
    setWorking(true)
    const success =
      action === 'visited'
        ? '来店にしました。'
        : action === 'depart'
          ? '退店にしました。卓が空きました。'
          : action === 'no_show'
            ? '無断にしました。'
            : '来店・退店の記録を訂正しました。'
    try {
      const result = await restaurantTestApi.attendance(accountId, id, {
        action,
        expectedVersion: row.customer_version ?? 1,
        requestId: checkout?.requestId ?? crypto.randomUUID(),
        ...(checkout ? { checkoutAmount: checkout.checkoutAmount } : {}),
      })
      if (!activeRef.current) return undefined
      const stampText =
        action === 'visited'
          ? result.data.stamp.status === 'recorded'
            ? `来店スタンプ ${result.data.stamp.count} 個を確認しました。`
            : 'スタンプは会計待ち・停止中・未連携の場合には増えません。'
          : null
      onChanged()
      return { stampNotice: [success, stampText].filter(Boolean).join(' ') }
    } catch (error) {
      if (!activeRef.current) return undefined
      onChanged()
      return { error }
    } finally {
      if (activeRef.current) setWorking(false)
    }
  }

  const handleRestore = async (id: string) => {
    const row = findRow(id)
    if (!canWrite || busy || working || !row) return
    saveErrors.reset()
    setWorking(true)
    try {
      await restaurantTestApi.updateReservation(accountId, id, {
        status: 'confirmed',
        expectedVersion: row.customer_version ?? 1,
      })
      if (!activeRef.current) return
      setTarget(null)
      notifyToast('予約を有効に戻しました。')
      onChanged()
    } catch (caught) {
      if (!activeRef.current) return
      if (!saveErrors.capture(caught)) {
        notifyToast(japaneseDetailOf(caught) || '予約を有効に戻せませんでした。', { tone: 'error' })
      }
    } finally {
      if (activeRef.current) setWorking(false)
    }
  }

  const open = (id: string) => {
    saveErrors.reset()
    setTarget({ scope, id })
  }
  const dialog = <>
    <ReservationDetailDialog
      operationScope={operationScope}
      reservation={detailedReservation}
      accountId={accountId}
      tables={tables}
      courses={courses}
      busy={busy || working}
      canWrite={canWrite}
      onClose={() => {
        saveErrors.reset()
        setTarget(null)
      }}
      onReload={() => {
        onChanged()
      }}
      onAttendance={handleAttendance}
      onCancel={(id) => {
        const row = findRow(id)
        if (!row) return
        setTarget(null)
        onCancelReservation(row)
      }}
      onRestore={(id) => { void handleRestore(id) }}
      onEdit={(id) => {
        setTarget(null)
        onEditReservation(id)
      }}
    />
    {futureVisit.dialog}
  </>
  return { saveErrors, open, dialog, working }
}
