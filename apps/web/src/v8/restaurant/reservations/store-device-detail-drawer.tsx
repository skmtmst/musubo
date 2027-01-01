'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, TriangleAlert, UserRoundX } from 'lucide-react'
import {
  STORE_DEVICE_PHONE_REVEAL_SECONDS,
  reservationOccupies,
  seatBoardEntry,
  withHonorific,
} from '@line-crm/shared'
import ActionMenu from '@/components/shared/action-menu'
import { describeApiFailure, isSaveConflict } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Drawer from '@/components/shared/drawer'
import { emptyValue } from '@/components/shared/empty-value'
import Notice from '@/components/shared/notice'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { resolveRowAllergyNotice } from '@/components/shared/reservation-allergy-notice'
import StatusBadge from '@/components/shared/status-badge'
import TouchChoiceButton from '@/components/shared/touch-choice-button'
import { formatDate, formatNumber } from '@/lib/format'
import { jstDate } from '@/lib/jst-datetime'
import {
  compareRestaurantTables,
  restaurantTestApi,
  type RestaurantClosure,
  type RestaurantMenuItem,
  type RestaurantReservation,
  type RestaurantTable,
} from '@/lib/restaurant-test-api'
import {
  clearStoreDeviceOperator,
  ensureStoreDeviceOperator,
  isStoreDeviceOperatorError,
  requestStoreDeviceOperatorSelection,
} from '@/lib/store-device-operator-state'
import {
  INACTIVE_STATUSES,
  hm,
  isHold,
  ledgerReservationStatus,
  maskPhone,
  mdWeek,
  reservationSourceLabel,
  reservationTableSummary,
} from './format'
import { reservationRemark } from './reservation-note'
import styles from './store-device-drawers.module.css'

type VisitHistoryState =
  | { state: 'loading' }
  | { state: 'none' }
  | { state: 'unavailable' }
  | { state: 'error' }
  | { state: 'ready'; count: number; last: string | null }

function formatStayDuration(startsAt: string, endsAt: string): string {
  const mins = Math.round((Date.parse(endsAt) - Date.parse(startsAt)) / 60_000)
  if (!Number.isFinite(mins) || mins <= 0) return ''
  if (mins % 60 === 0) return `${mins / 60}時間`
  if (mins % 30 === 0) return `${mins / 60}時間`
  const hours = Math.floor(mins / 60)
  const rest = mins % 60
  return hours > 0 ? `${hours}時間${rest}分` : `${rest}分`
}

function formatHistoryValue(history: VisitHistoryState): string {
  if (history.state === 'loading') return '読み込み中…'
  if (history.state === 'none') return emptyValue('unknown')
  if (history.state === 'unavailable') return '回数を確認できません'
  if (history.state === 'error') return '読み込めませんでした'
  if (history.count === 0) return '0回（はじめて）'
  const last = formatDate(history.last, { style: 'list-day', fallback: '' })
  return `${formatNumber(history.count)}回${last ? `（前回 ${last}）` : ''}`
}

function formatSeatLabel(
  reservation: RestaurantReservation,
  tableById: Map<string, RestaurantTable>,
): string {
  const entry = seatBoardEntry(reservation as unknown as Record<string, unknown>)
  if (entry.resourceIds.length >= 2) {
    const joinedTables = entry.resourceIds
      .map((tableId) => tableById.get(tableId))
      .filter((item): item is RestaurantTable => Boolean(item))
      .sort(compareRestaurantTables)
    if (joinedTables.length >= 2) {
      const codes = joinedTables.map((item) => item.code).join('+')
      const maxCap = joinedTables.reduce((sum, item) => sum + item.max_capacity, 0)
      return `${codes} 結合（${maxCap}名）`
    }
  }
  const table = reservation.table_id ? tableById.get(reservation.table_id) : undefined
  if (table) {
    const label = table.label?.trim()
    const base = label && label !== table.code ? `${table.code} ${label}` : table.code
    return `${base}（${table.max_capacity}席）`
  }
  const summary = reservationTableSummary(reservation, tableById)
  return summary.assigned ? summary.label : '未配席'
}

export type StoreDeviceSeatCandidate = {
  key: string
  tableId: string
  tableIds: string[]
  joined: boolean
  codeLabel: string
  maxCapacity: number
  chipLabel: string
  autoLabel: string
}

function isTableClosedInPeriod(
  tableId: string,
  closures: readonly RestaurantClosure[] | undefined,
  startMs: number,
  endMs: number,
): boolean {
  if (!closures || closures.length === 0) return false
  return closures.some((closure) => {
    const affectsTable = closure.tableIds.length === 0 || closure.tableIds.includes(tableId)
    if (!affectsTable) return false
    if (closure.allDay) {
      const cStart = Date.parse(`${closure.startDate}T00:00:00+09:00`)
      const cEnd = Date.parse(`${closure.endDate}T24:00:00+09:00`)
      return cStart < endMs && cEnd > startMs
    }
    const sTime = closure.startTime || '00:00'
    const eTime = closure.endTime || '23:59'
    const cStart = Date.parse(`${closure.startDate}T${sTime}:00+09:00`)
    const cEnd = Date.parse(`${closure.endDate}T${eTime}:00+09:00`)
    return cStart < endMs && cEnd > startMs
  })
}

function findUnoccupiedActiveTables(
  tables: readonly RestaurantTable[],
  reservations: readonly RestaurantReservation[],
  target: {
    startsAt: string
    endsAt: string
    excludeReservationId?: string
    closures?: readonly RestaurantClosure[]
  },
  nowMs: number,
): RestaurantTable[] {
  const startMs = Date.parse(target.startsAt)
  const endMs = Date.parse(target.endsAt)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return []
  return [...tables].filter((table) => {
    if (!table.is_active) return false
    if (isTableClosedInPeriod(table.id, target.closures, startMs, endMs)) return false
    const occupied = reservations.some((other) => {
      if (other.id === target.excludeReservationId) return false
      if (INACTIVE_STATUSES.includes(other.status)) return false
      if (
        !reservationOccupies(
          other.status,
          other.hold_expires_at ?? null,
          nowMs,
          other.departed_at ?? null,
        )
      ) {
        return false
      }
      const entry = seatBoardEntry(other as unknown as Record<string, unknown>)
      if (!entry.resourceIds.includes(table.id)) return false
      return Date.parse(other.starts_at) < endMs && Date.parse(other.ends_at) > startMs
    })
    return !occupied
  })
}

export function computeStoreDeviceFreeTables(
  tables: readonly RestaurantTable[],
  reservations: readonly RestaurantReservation[],
  target: {
    startsAt: string
    endsAt: string
    guestCount: number
    excludeReservationId?: string
    closures?: readonly RestaurantClosure[]
  },
  nowMs: number = Date.now(),
): RestaurantTable[] {
  const openTables = findUnoccupiedActiveTables(tables, reservations, target, nowMs)
  return openTables
    .filter(
      (table) => target.guestCount >= table.min_capacity && target.guestCount <= table.max_capacity,
    )
    .sort(
      (a, b) =>
        a.max_capacity - target.guestCount - (b.max_capacity - target.guestCount)
        || compareRestaurantTables(a, b),
    )
}

/**
 * サーバー側（seatTableAvailability / planRestaurantSeats）と同じ条件で、
 * 1卓の空席に加えて結合グループ（join_group 全卓が稼働中かつ空きで、1卓では収まらず合算定員に入る場合）も候補に含める。
 */
export function computeStoreDeviceSeatCandidates(
  tables: readonly RestaurantTable[],
  reservations: readonly RestaurantReservation[],
  target: {
    startsAt: string
    endsAt: string
    guestCount: number
    excludeReservationId?: string
    closures?: readonly RestaurantClosure[]
  },
  nowMs: number = Date.now(),
): StoreDeviceSeatCandidate[] {
  const openTables = findUnoccupiedActiveTables(tables, reservations, target, nowMs)
  const singleCandidates: StoreDeviceSeatCandidate[] = openTables
    .filter(
      (table) => target.guestCount >= table.min_capacity && target.guestCount <= table.max_capacity,
    )
    .sort(
      (a, b) =>
        a.max_capacity - target.guestCount - (b.max_capacity - target.guestCount)
        || compareRestaurantTables(a, b),
    )
    .map((table) => ({
      key: table.id,
      tableId: table.id,
      tableIds: [table.id],
      joined: false,
      codeLabel: table.code,
      maxCapacity: table.max_capacity,
      chipLabel: `${table.code}（${table.max_capacity}席）`,
      autoLabel: `自動（おすすめ：${table.code}・${table.max_capacity}人卓）`,
    }))

  const joinedCandidates: StoreDeviceSeatCandidate[] = []
  const joinGroups = [...new Set(openTables.map((t) => t.join_group).filter((g): g is string => Boolean(g)))]
  for (const group of joinGroups) {
    const allInGroup = tables.filter((t) => t.join_group === group)
    const openMembers = openTables
      .filter((t) => t.join_group === group)
      .sort(compareRestaurantTables)
    if (openMembers.length < 2 || openMembers.length !== allInGroup.length) continue
    const minCapacity = openMembers.reduce((sum, t) => sum + t.min_capacity, 0)
    const maxCapacity = openMembers.reduce((sum, t) => sum + t.max_capacity, 0)
    if (
      target.guestCount >= minCapacity
      && target.guestCount <= maxCapacity
      && openMembers.every((t) => t.max_capacity < target.guestCount)
    ) {
      const codes = openMembers.map((t) => t.code).join('+')
      joinedCandidates.push({
        key: `join:${group}`,
        tableId: openMembers[0].id,
        tableIds: openMembers.map((t) => t.id),
        joined: true,
        codeLabel: `${codes} 結合`,
        maxCapacity,
        chipLabel: `${codes} 結合（${maxCapacity}名）`,
        autoLabel: `自動（おすすめ：${codes} 結合・${maxCapacity}名）`,
      })
    }
  }

  joinedCandidates.sort((a, b) => a.maxCapacity - b.maxCapacity || a.tableId.localeCompare(b.tableId))
  return [...singleCandidates, ...joinedCandidates].sort(
    (a, b) => a.maxCapacity - target.guestCount - (b.maxCapacity - target.guestCount),
  )
}

export default function StoreDeviceDetailDrawer({
  reservation,
  dayReservations,
  accountId,
  tables,
  courses,
  busy,
  canWrite,
  writeLockedReason = null,
  verifyingLabel = null,
  onClose,
  onCancel,
  onRestore,
  onEdit,
  onAssignTable,
  onAttendance,
  onReload,
  operationScope,
}: {
  reservation: RestaurantReservation | null
  dayReservations: readonly RestaurantReservation[]
  accountId: string
  tables: RestaurantTable[]
  courses: RestaurantMenuItem[]
  busy: boolean
  canWrite: boolean
  writeLockedReason?: string | null
  verifyingLabel?: string | null
  onClose: () => void
  onCancel: (id: string) => void
  onRestore: (id: string) => void | Promise<unknown>
  onEdit: (id: string) => void
  onAssignTable?: (id: string, tableId: string | null, expectedVersion: number) => Promise<boolean>
  onAttendance?: (
    id: string,
    action: 'visited' | 'depart' | 'undo_departure' | 'undo_visit' | 'no_show',
    checkout?: { checkoutAmount?: number; requestId: string },
  ) => unknown
  onReload?: () => void | Promise<unknown>
  operationScope?: object
}) {
  const [history, setHistory] = useState<VisitHistoryState>({ state: 'loading' })
  const [pickingTable, setPickingTable] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmNoShow, setConfirmNoShow] = useState(false)
  const menuAnchorRef = useRef<HTMLButtonElement | null>(null)

  const id = reservation?.id ?? ''
  const storeId = reservation?.store_id ?? ''
  const phone = reservation?.customer_phone ?? ''
  const lineUid = reservation?.line_uid ?? ''

  const currentScope = useRef({ id, accountId, storeId, operationScope })
  if (
    currentScope.current.id !== id
    || currentScope.current.accountId !== accountId
    || currentScope.current.storeId !== storeId
    || currentScope.current.operationScope !== operationScope
  ) {
    currentScope.current = { id, accountId, storeId, operationScope }
  }
  const scope = currentScope.current

  const [failure, setFailure] = useState<{ scope: object; error: unknown } | null>(null)
  const [unread, setUnread] = useState<{ scope: object; version: number } | null>(null)
  const [stampNotice, setStampNotice] = useState<{ scope: object; message: string } | null>(null)
  const [revealingPhone, setRevealingPhone] = useState(false)
  const [revealedPhone, setRevealedPhone] = useState<{
    scope: object
    phone: string
    remainingSeconds: number
  } | null>(null)
  const revealTimeoutRef = useRef<number | null>(null)
  const revealIntervalRef = useRef<number | null>(null)
  const waitingForReload = unread?.scope === scope && unread.version === (reservation?.customer_version ?? 1)
  const working = useRef(false)
  const active = useRef(true)

  const clearRevealedPhone = useCallback(() => {
    if (revealTimeoutRef.current !== null) {
      window.clearTimeout(revealTimeoutRef.current)
      revealTimeoutRef.current = null
    }
    if (revealIntervalRef.current !== null) {
      window.clearInterval(revealIntervalRef.current)
      revealIntervalRef.current = null
    }
    setRevealedPhone(null)
    setRevealingPhone(false)
  }, [])

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      clearRevealedPhone()
    }
  }, [clearRevealedPhone])

  useEffect(() => {
    setPickingTable(false)
    setMenuOpen(false)
    setConfirmNoShow(false)
    clearRevealedPhone()
  }, [id, accountId, storeId, clearRevealedPhone])

  useEffect(() => {
    if (!writeLockedReason) return
    setPickingTable(false)
    setMenuOpen(false)
    setConfirmNoShow(false)
  }, [writeLockedReason])

  useEffect(() => {
    if (!id) return
    if (!phone && !lineUid) {
      setHistory({ state: 'none' })
      return
    }
    let current = true
    setHistory({ state: 'loading' })
    restaurantTestApi
      .customerHistory(accountId, storeId, { reservationId: id, excludeReservationId: id })
      .then((res) => {
        if (!current) return
        const data = res?.data
        if (data && data.visitCount === null) {
          setHistory({ state: 'unavailable' })
          return
        }
        if (!data || typeof data.visitCount !== 'number') {
          setHistory({ state: 'error' })
          return
        }
        setHistory({ state: 'ready', count: data.visitCount, last: data.visits?.[0]?.starts_at ?? null })
      })
      .catch(() => {
        if (current) setHistory({ state: 'error' })
      })
    return () => {
      current = false
    }
  }, [id, accountId, storeId, phone, lineUid])

  const tableById = useMemo(() => new Map(tables.map((table) => [table.id, table])), [tables])

  const candidateTables = useMemo(() => {
    if (!reservation) return []
    return computeStoreDeviceSeatCandidates(tables, dayReservations, {
      startsAt: reservation.starts_at,
      endsAt: reservation.ends_at,
      guestCount: reservation.guest_count,
      excludeReservationId: reservation.id,
    })
  }, [tables, dayReservations, reservation])

  const handleClose = () => {
    clearRevealedPhone()
    onClose()
  }

  if (!reservation) {
    return (
      <Drawer
        open={false}
        title="予約の詳細"
        width="editor"
        headerIcon={false}
        heightMode="viewport"
        onClose={handleClose}
      />
    )
  }

  const handleRevealPhone = async () => {
    if (!canWrite || writeLockedReason || !id || !accountId || revealingPhone || busy || waitingForReload || !active.current) return
    setRevealingPhone(true)
    setFailure(null)
    try {
      const res = await restaurantTestApi.revealReservationPhone(accountId, id)
      if (!active.current || currentScope.current !== scope) return
      const rawPhone = res.data.customerPhone?.trim() || ''
      const ttlSeconds = Math.max(
        1,
        Math.min(60, Number(res.data.expiresInSeconds) || STORE_DEVICE_PHONE_REVEAL_SECONDS),
      )
      clearRevealedPhone()
      if (!rawPhone) return
      setRevealedPhone({ scope, phone: rawPhone, remainingSeconds: ttlSeconds })
      const expiresAtMs = Date.now() + ttlSeconds * 1000
      revealTimeoutRef.current = window.setTimeout(() => {
        clearRevealedPhone()
      }, ttlSeconds * 1000)
      revealIntervalRef.current = window.setInterval(() => {
        const left = Math.ceil((expiresAtMs - Date.now()) / 1000)
        if (left <= 0) {
          clearRevealedPhone()
        } else {
          setRevealedPhone((prev) =>
            prev && prev.scope === scope ? { ...prev, remainingSeconds: left } : prev,
          )
        }
      }, 1000)
    } catch (error) {
      if (!active.current || currentScope.current !== scope) return
      if (isStoreDeviceOperatorError(error)) {
        clearStoreDeviceOperator()
        requestStoreDeviceOperatorSelection({
          reason: describeApiFailure(error, '電話番号の表示'),
          onSelected: () => {
            void handleRevealPhone()
          },
        })
      } else {
        setFailure({ scope, error })
      }
    } finally {
      if (active.current && currentScope.current === scope) {
        setRevealingPhone(false)
      }
    }
  }

  const performAttendance = async (
    action: 'visited' | 'depart' | 'undo_departure' | 'undo_visit' | 'no_show',
    checkout?: { requestId: string },
  ) => {
    if (!onAttendance || !canWrite || writeLockedReason || busy || waitingForReload || working.current || !active.current) return
    working.current = true
    setFailure(null)
    setStampNotice(null)
    try {
      const result = await (checkout ? onAttendance(id, action, checkout) : onAttendance(id, action))
      if (active.current && currentScope.current === scope && result && typeof result === 'object') {
        if ('error' in result && result.error) {
          if (isStoreDeviceOperatorError(result.error)) {
            clearStoreDeviceOperator()
            requestStoreDeviceOperatorSelection({
              reason: describeApiFailure(result.error, '来店・退店の記録'),
              onSelected: () => {
                void performAttendance(action, checkout)
              },
            })
          } else {
            setFailure({ scope, error: result.error })
          }
        }
        if ('savedButUnread' in result && result.savedButUnread === true) {
          setUnread({ scope, version: reservation.customer_version ?? 1 })
        }
        if ('stampNotice' in result && typeof result.stampNotice === 'string') {
          setStampNotice({ scope, message: result.stampNotice })
        }
      }
      return result
    } catch (error) {
      if (active.current && currentScope.current === scope) {
        if (isStoreDeviceOperatorError(error)) {
          clearStoreDeviceOperator()
          requestStoreDeviceOperatorSelection({
            reason: describeApiFailure(error, '来店・退店の記録'),
            onSelected: () => {
              void performAttendance(action, checkout)
            },
          })
        } else {
          setFailure({ scope, error })
        }
      }
      return { error }
    } finally {
      working.current = false
    }
  }

  const tableSummary = reservationTableSummary(reservation, tableById)
  const statusInfo = ledgerReservationStatus(reservation, tableSummary.assigned)
  const seatLabel = formatSeatLabel(reservation, tableById)
  const stayText = formatStayDuration(reservation.starts_at, reservation.ends_at)
  const course = reservation.course_id ? courses.find((c) => c.id === reservation.course_id) ?? null : null
  const courseName = reservation.course_name?.trim() || course?.name?.trim() || '席のみ'
  const allergyNotice = resolveRowAllergyNotice(reservation, courses)
  const remark = reservationRemark(reservation.source, reservation.note)
  const inactive = INACTIVE_STATUSES.includes(reservation.status)
  const hold = isHold(reservation)
  const seated = ['visited', 'seated'].includes(reservation.status) || Boolean(reservation.arrived_at)
  const departed = Boolean(reservation.departed_at) || reservation.status === 'completed'

  const sourceText = reservation.line_uid
    ? `${reservationSourceLabel(reservation)}（LINEと連携済み）`
    : reservationSourceLabel(reservation)

  const conflict = failure?.scope === scope && isSaveConflict(failure.error)
  const failureNotice =
    failure?.scope === scope ? (
      <Notice
        tone="danger"
        role="alert"
        message={
          conflict
            ? 'ほかの操作で予約が変わりました。読み直してから、もう一度選んでください。'
            : describeApiFailure(failure.error, '来店・退店の記録')
        }
        action={
          onReload ? (
            <Button type="button" variant="secondary" onClick={onReload}>
              読み直す
            </Button>
          ) : undefined
        }
      />
    ) : null

  const unreadNotice = waitingForReload ? (
    <Notice
      tone="warn"
      role="alert"
      message="保存しましたが、最新の予約を読み込めませんでした。読み直してから続けてください。"
      action={
        onReload ? (
          <Button type="button" variant="secondary" onClick={onReload}>
            読み直す
          </Button>
        ) : undefined
      }
    />
  ) : null

  const secondaryMenuItems = [
    ...(departed
      ? [
          {
            id: 'undo-depart',
            label: '空席（退店）を取り消す',
            disabled: busy || waitingForReload,
            onSelect: () => {
              ensureStoreDeviceOperator(
                storeId,
                () => {
                  void performAttendance('undo_departure')
                },
                '記録を戻す前に、操作する担当者を選んでください。',
              )
            },
          },
        ]
      : seated
        ? [
            {
              id: 'undo-visit',
              label: '席への案内を取り消す',
              disabled: busy || waitingForReload,
              onSelect: () => {
                ensureStoreDeviceOperator(
                  storeId,
                  () => {
                    void performAttendance('undo_visit')
                  },
                  '記録を戻す前に、操作する担当者を選んでください。',
                )
              },
            },
          ]
        : []),
    {
      id: 'cancel',
      label: hold ? '仮押さえを解除する' : '予約を取り消す',
      tone: 'danger' as const,
      disabled: busy || waitingForReload,
      onSelect: () => {
        ensureStoreDeviceOperator(
          storeId,
          () => onCancel(reservation.id),
          '予約を取り消す前に、操作する担当者を選んでください。',
        )
      },
    },
    ...(!seated && !departed && !hold && reservation.status !== 'pending'
      ? [
          {
            id: 'no-show',
            label: '無断キャンセルにする',
            tone: 'danger' as const,
            disabled: busy || waitingForReload,
            onSelect: () => {
              ensureStoreDeviceOperator(
                storeId,
                () => setConfirmNoShow(true),
                '無断キャンセルにする前に、操作する担当者を選んでください。',
              )
            },
          },
        ]
      : []),
  ]

  const allergyPills: string[] = []
  if (allergyNotice.reservationValues.length > 0) {
    allergyPills.push(`予約で答えた：${allergyNotice.reservationValues.join('・')}`)
  } else if (allergyNotice.reservationState === 'none') {
    allergyPills.push('予約で答えた：なし')
  }
  if (allergyNotice.friendValues.length > 0) {
    allergyPills.push(`友だち情報：${allergyNotice.friendValues.join('・')}`)
  }
  if (allergyNotice.snapshotValues.length > 0 && allergyNotice.reservationValues.length === 0) {
    allergyPills.push(`予約時の控え：${allergyNotice.snapshotValues.join('・')}`)
  }

  return (
    <>
      <Drawer
        open
        width="editor"
        headerIcon={false}
        heightMode="viewport"
        title={`${withHonorific(reservation.customer_name, 'さま', { space: true })}・${formatNumber(reservation.guest_count)}名`}
        titleAccessory={<StatusBadge tone={statusInfo.tone}>{statusInfo.label}</StatusBadge>}
        description={`${mdWeek(new Date(reservation.starts_at))}${hm(reservation.starts_at)}〜${hm(reservation.ends_at)}${stayText ? `（${stayText}）` : ''} ・ ${seatLabel}`}
        busy={busy}
        onClose={handleClose}
        footer={
          <div className={styles.footerBar}>
            {canWrite ? (
              <>
                <div className={styles.footerLeft}>
                  {!hold ? (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy || waitingForReload}
                      lockedReason={writeLockedReason ?? undefined}
                      onClick={() => {
                        if (writeLockedReason) return
                        ensureStoreDeviceOperator(
                          storeId,
                          () => {
                            clearRevealedPhone()
                            onEdit(reservation.id)
                          },
                          '予約を変更する前に、操作する担当者を選んでください。',
                        )
                      }}
                    >
                      内容を直す
                    </Button>
                  ) : null}
                  {inactive ? (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy || waitingForReload}
                      lockedReason={writeLockedReason ?? undefined}
                      onClick={() => {
                        if (writeLockedReason) return
                        ensureStoreDeviceOperator(
                          storeId,
                          () => {
                            void onRestore(reservation.id)
                          },
                          '予約を有効に戻す前に、操作する担当者を選んでください。',
                        )
                      }}
                    >
                      予約を有効に戻す
                    </Button>
                  ) : (
                    <>
                      <Button
                        ref={menuAnchorRef}
                        type="button"
                        variant="danger-outline"
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        disabled={busy || waitingForReload}
                        lockedReason={writeLockedReason ?? undefined}
                        onClick={() => {
                          if (writeLockedReason) return
                          setMenuOpen((prev) => !prev)
                        }}
                      >
                        <span>{hold ? '仮押さえ解除' : '取消・無断'}</span>
                        <ChevronDown size={16} aria-hidden="true" />
                      </Button>
                      <ActionMenu
                        open={menuOpen}
                        anchorRef={menuAnchorRef}
                        onClose={() => setMenuOpen(false)}
                        items={secondaryMenuItems}
                      />
                    </>
                  )}
                </div>
                <div className={styles.footerRight}>
                  {!inactive && !hold && !departed ? (
                    seated ? (
                      <Button
                        type="button"
                        presentation="restaurant"
                        variant="primary"
                        disabled={busy || waitingForReload}
                        lockedReason={writeLockedReason ?? undefined}
                        onClick={() => {
                          if (writeLockedReason) return
                          ensureStoreDeviceOperator(
                            storeId,
                            () => {
                              void performAttendance('depart', { requestId: crypto.randomUUID() })
                            },
                            '空席にする前に、操作する担当者を選んでください。',
                          )
                        }}
                      >
                        <Check size={16} aria-hidden="true" />
                        空席にする
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        presentation="restaurant"
                        variant="primary"
                        disabled={busy || waitingForReload}
                        lockedReason={writeLockedReason ?? undefined}
                        onClick={() => {
                          if (writeLockedReason) return
                          ensureStoreDeviceOperator(
                            storeId,
                            () => {
                              void performAttendance('visited')
                            },
                            '席に案内する前に、操作する担当者を選んでください。',
                          )
                        }}
                      >
                        <Check size={16} aria-hidden="true" />
                        席に案内（来店にする）
                      </Button>
                    )
                  ) : null}
                </div>
              </>
            ) : (
              <div className={styles.footerRight}>
                <Button type="button" variant="secondary" onClick={handleClose}>
                  閉じる
                </Button>
              </div>
            )}
          </div>
        }
      >
        <div className={styles.drawerStack}>
          {allergyNotice.kind === 'danger' ? (
            <div className={styles.allergyBox} role="note">
              <div className={styles.allergyHeadline}>
                <TriangleAlert size={18} aria-hidden="true" />
                <span>
                  {`アレルギー：${allergyNotice.combinedValues.join('・')}${allergyNotice.hasCourseOverlap ? '（コースと重なり）' : ''}`}
                </span>
              </div>
              {allergyPills.length > 0 ? (
                <div className={styles.allergyPills}>
                  {allergyPills.map((pill) => (
                    <span key={pill} className={styles.allergyPill}>
                      {pill}
                    </span>
                  ))}
                </div>
              ) : null}
              {remark ? <p className={styles.requestLine}>{`ご要望：${remark.text}`}</p> : null}
            </div>
          ) : allergyNotice.kind === 'friend_caution' || allergyNotice.kind === 'unreadable' ? (
            <div className={styles.allergyBoxCaution} role="note">
              <div className={styles.allergyHeadlineCaution}>
                <TriangleAlert size={18} aria-hidden="true" />
                <span>{allergyNotice.friendCautionText || allergyNotice.unreadableText}</span>
              </div>
              {allergyPills.length > 0 ? (
                <div className={styles.allergyPills}>
                  {allergyPills.map((pill) => (
                    <span key={pill} className={styles.allergyPill}>
                      {pill}
                    </span>
                  ))}
                </div>
              ) : null}
              {remark ? <p className={styles.requestLine}>{`ご要望：${remark.text}`}</p> : null}
            </div>
          ) : remark ? (
            <div className={styles.allergyBoxNeutral} role="note">
              <p className={styles.requestLine} style={{ borderTop: 0, paddingTop: 0, marginTop: 0 }}>
                {`ご要望：${remark.text}`}
              </p>
            </div>
          ) : null}

          <dl className={styles.detailList}>
            <div className={styles.detailRow}>
              <dt>卓・お席</dt>
              <dd>
                <span>{seatLabel}</span>
                {canWrite && !inactive && !departed && onAssignTable ? (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy || waitingForReload}
                    lockedReason={writeLockedReason ?? undefined}
                    onClick={() => {
                      if (writeLockedReason) return
                      setPickingTable((prev) => !prev)
                    }}
                  >
                    {pickingTable ? '閉じる' : '卓を変更する'}
                  </Button>
                ) : null}
              </dd>
            </div>

            {pickingTable && canWrite && onAssignTable ? (
              <div className={styles.tablePickerPanel}>
                <p className={styles.tablePickerTitle}>
                  {candidateTables.length > 0
                    ? 'この時間帯と人数で案内できる空席を選んでください'
                    : 'この時間帯と人数に合う空席はありません'}
                </p>
                <div className={styles.choices}>
                  {candidateTables.map((candidate, index) => {
                    const current = candidate.tableId === reservation.table_id
                    return (
                      <TouchChoiceButton
                        key={candidate.key}
                        selected={current}
                        disabled={busy}
                        onClick={() => {
                          ensureStoreDeviceOperator(
                            storeId,
                            () => {
                              void onAssignTable(
                                reservation.id,
                                candidate.tableId,
                                reservation.customer_version ?? 1,
                              ).then((ok) => {
                                if (ok) setPickingTable(false)
                              })
                            },
                            '卓を変更する前に、操作する担当者を選んでください。',
                          )
                        }}
                      >
                        {`${candidate.chipLabel}${index === 0 ? '・おすすめ' : ''}`}
                      </TouchChoiceButton>
                    )
                  })}
                </div>
              </div>
            ) : null}

            <div className={styles.detailRow}>
              <dt>人数・コース</dt>
              <dd>
                <span>{`${formatNumber(reservation.guest_count)}名 ・ ${courseName}`}</span>
              </dd>
            </div>
            <div className={styles.detailRow}>
              <dt>経路</dt>
              <dd>
                <span>{sourceText}</span>
              </dd>
            </div>
            <div className={styles.detailRow}>
              <dt>これまでの来店</dt>
              <dd>
                <span>{formatHistoryValue(history)}</span>
              </dd>
            </div>
            <div className={styles.detailRow}>
              <dt>回数券</dt>
              <dd>
                {reservation.line_uid ? (
                  <>
                    <span aria-hidden="true" />
                    <Button
                      variant="secondary"
                      href={`/restaurant-test/reservations/passes?${new URLSearchParams({
                        storeId,
                        reservationId: reservation.id,
                        date: jstDate(new Date(reservation.starts_at)),
                        ...(reservation.customer_name?.trim() ? { q: reservation.customer_name.trim() } : {}),
                      }).toString()}`}
                    >
                      回数券を確認・使う
                    </Button>
                  </>
                ) : (
                  <span>LINE未連携のため対象外</span>
                )}
              </dd>
            </div>
            <div className={styles.detailRow}>
              <dt>電話番号</dt>
              <dd>
                {revealedPhone?.scope === scope ? (
                  <>
                    <span
                      className={styles.phoneRawNumber}
                      data-store-device-revealed-phone=""
                    >
                      {revealedPhone.phone}
                    </span>
                    <span className={styles.phoneRevealGroup}>
                      <StatusBadge tone="warning">
                        {`残り${revealedPhone.remainingSeconds}秒`}
                      </StatusBadge>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={clearRevealedPhone}
                      >
                        隠す
                      </Button>
                    </span>
                  </>
                ) : (
                  <>
                    <span>{maskPhone(reservation.customer_phone) || emptyValue('unknown')}</span>
                    {canWrite && reservation.customer_phone ? (
                      <Button
                        type="button"
                        variant="secondary"
                        busy={revealingPhone}
                        busyLabel="取得中…"
                        disabled={busy || waitingForReload || revealingPhone}
                        lockedReason={writeLockedReason ?? undefined}
                        data-store-device-phone-slot=""
                        onClick={() => {
                          if (writeLockedReason) return
                          ensureStoreDeviceOperator(
                            storeId,
                            () => {
                              void handleRevealPhone()
                            },
                            '電話番号を表示する前に、操作する担当者を選んでください。',
                          )
                        }}
                      >
                        10秒だけ表示
                      </Button>
                    ) : null}
                  </>
                )}
              </dd>
            </div>
            <div className={styles.detailRow}>
              <dt>店内メモ</dt>
              <dd>
                <span className={styles.memoValue}>
                  {reservation.staff_memo?.trim() || emptyValue('unknown')}
                </span>
              </dd>
            </div>
          </dl>

          {verifyingLabel ? (
            <Notice
              tone="warn"
              statusWord={false}
              role="status"
              message={`直前の操作（${verifyingLabel}）の結果を確かめています。通信が戻ると最新の予約表を読み込んでお知らせします。`}
            />
          ) : null}
          {failureNotice}
          {unreadNotice}
          {stampNotice?.scope === scope ? (
            <Notice tone="info" role="status" message={stampNotice.message} />
          ) : null}
        </div>
      </Drawer>

      <ConfirmDialog
        open={canWrite && confirmNoShow && reservation.status === 'confirmed'}
        title="無断キャンセルにしますか？"
        description={`${withHonorific(reservation.customer_name, 'さま')}・${mdWeek(new Date(reservation.starts_at))}${hm(reservation.starts_at)}〜${hm(reservation.ends_at)}。卓が空いていれば後から予約を有効に戻せます。`}
        destructive
        titleIcon={<TriangleAlert size={20} />}
        confirmIcon={<UserRoundX size={16} />}
        confirmVariant="danger"
        confirmLabel="無断にする"
        busy={busy}
        busyLabel="処理しています…"
        onConfirm={() => {
          setConfirmNoShow(false)
          if (canWrite && reservation.status === 'confirmed') {
            return performAttendance('no_show')
          }
        }}
        onCancel={() => {
          if (!busy) setConfirmNoShow(false)
        }}
      >
        <OperationTargetSummary
          accounts={[{ id: accountId }]}
          store={{ id: reservation.store_id, name: reservation.store_name }}
        />
      </ConfirmDialog>
    </>
  )
}
