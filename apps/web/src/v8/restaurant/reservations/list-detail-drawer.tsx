'use client'

import { reservationRemark } from './reservation-note'
import { useEffect, useMemo, useRef, useState } from 'react'
import { TriangleAlert, UserRoundX } from 'lucide-react'
import { seatBoardEntry, withHonorific, type AccountStyle } from '@line-crm/shared'
import { describeApiFailure, isSaveConflict } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { DetailContent, DetailField, DetailFields, DetailSection } from '@/components/shared/detail-content'
import Drawer from '@/components/shared/drawer'
import { emptyValue } from '@/components/shared/empty-value'
import Notice from '@/components/shared/notice'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { permissionLockReason } from '@/components/shared/permission-lock'
import { ReservationDining } from '@/components/shared/reservation-board'
import StatusBadge from '@/components/shared/status-badge'
import { formatDate, formatNumber, formatYen } from '@/lib/format'
import { jstDate } from '@/lib/jst-datetime'
import {
  restaurantTestApi,
  type RestaurantMenuItem,
  type RestaurantReservation,
  type RestaurantTable,
} from '@/lib/restaurant-test-api'
import { CheckoutDialog } from '@/v8/restaurant-reservations/public/checkout'
import { useStaffRole } from '@/lib/staff-role'
import styles from './reservations.module.css'
import { styleTerm } from '@/lib/terms'
import {
  INACTIVE_STATUSES,
  hm,
  ledgerReservationStatus,
  maskPhone,
  mdWeek,
  reservationSourceLabel,
  reservationTableSummary,
} from './format'

type VisitHistoryState =
  | { state: 'loading' }
  | { state: 'none' }
  | { state: 'unavailable' }
  | { state: 'error' }
  | { state: 'ready'; count: number; last: string | null }

const LINE_LINKED_LABEL = 'LINEと連携済み'

function formatHistoryValue(history: VisitHistoryState): string {
  if (history.state === 'loading') return '読み込み中…'
  if (history.state === 'none') return emptyValue('unknown')
  if (history.state === 'unavailable') return '回数を確認できません'
  if (history.state === 'error') return '読み込めませんでした'
  if (history.count === 0) return '0回（はじめて）'
  const last = formatDate(history.last, { style: 'list-day', fallback: '' })
  return `${formatNumber(history.count)}回${last ? `（前回 ${last}）` : ''}`
}

export default function ReservationListDetailDrawer({
  accountStyle = 'standard',
  reservation,
  accountId,
  tables,
  courses,
  busy,
  canWrite,
  onClose,
  onCancel,
  onRestore,
  onEdit,
  onAttendance,
  onReload,
  operationScope,
}: {
  accountStyle?: AccountStyle | null
  reservation: RestaurantReservation | null
  accountId: string
  tables: RestaurantTable[]
  courses: RestaurantMenuItem[]
  busy: boolean
  canWrite: boolean
  onClose: () => void
  onCancel: (id: string) => void
  onRestore: (id: string) => void | Promise<unknown>
  onEdit: (id: string) => void
  onAttendance?: (id: string, action: 'visited' | 'depart' | 'undo_departure' | 'undo_visit' | 'no_show', checkout?: { checkoutAmount?: number; requestId: string }) => unknown
  onReload?: () => void | Promise<unknown>
  operationScope?: object
}) {
  const role = useStaffRole()
  const permissionReason = role === null ? undefined : permissionLockReason(role, canWrite)
  const person = styleTerm(accountStyle ?? 'standard', 'V12').split('（')[0]
  const [confirmNoShow, setConfirmNoShow] = useState<{ id: string; scope: object; ticket: object } | null>(null)
  const noShowTicket = useRef<object | null>(null)
  const [checkoutOpen, setCheckoutOpen] = useState<object | null>(null)
  const [history, setHistory] = useState<VisitHistoryState>({ state: 'loading' })

  const id = reservation?.id ?? ''
  const storeId = reservation?.store_id ?? ''
  const phone = reservation?.customer_phone ?? ''
  const lineUid = reservation?.line_uid ?? ''

  const confirmationScope = useRef({ accountId, id, storeId, canWrite, status: reservation?.status, operationScope })
  if (
    confirmationScope.current.accountId !== accountId
    || confirmationScope.current.id !== id
    || confirmationScope.current.storeId !== storeId
    || confirmationScope.current.canWrite !== canWrite
    || confirmationScope.current.status !== reservation?.status
    || confirmationScope.current.operationScope !== operationScope
  ) {
    confirmationScope.current = { accountId, id, storeId, canWrite, status: reservation?.status, operationScope }
    noShowTicket.current = null
  }
  const renderedScope = confirmationScope.current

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
  const waitingForReload = unread?.scope === scope && unread.version === (reservation?.customer_version ?? 1)
  const attempt = useRef(0)
  const working = useRef(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const performAttendance = async (action: 'visited' | 'depart' | 'undo_departure' | 'undo_visit' | 'no_show', checkout?: { checkoutAmount?: number; requestId: string }) => {
    if (!onAttendance || !canWrite || busy || waitingForReload || working.current || !active.current || currentScope.current !== scope) return
    const sequence = ++attempt.current
    const current = () => active.current && currentScope.current === scope && attempt.current === sequence
    working.current = true
    setFailure(null)
    setStampNotice(null)
    try {
      const result = await (checkout ? onAttendance(id, action, checkout) : onAttendance(id, action))
      if (current() && result && typeof result === 'object' && 'error' in result) setFailure({ scope, error: result.error })
      if (current() && result && typeof result === 'object' && 'savedButUnread' in result && result.savedButUnread === true) {
        setUnread({ scope, version: reservation?.customer_version ?? 1 })
      }
      if (current() && result && typeof result === 'object' && 'stampNotice' in result && typeof result.stampNotice === 'string') {
        setStampNotice({ scope, message: result.stampNotice })
      }
      return result
    } catch (error) {
      if (current()) setFailure({ scope, error })
      return { error }
    } finally {
      working.current = false
    }
  }

  useEffect(() => {
    if (!id) return
    if (!phone && !lineUid) {
      setHistory({ state: 'none' })
      return
    }
    let current = true
    setHistory({ state: 'loading' })
    restaurantTestApi.customerHistory(accountId, storeId, { reservationId: id, excludeReservationId: id })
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
    return () => { current = false }
  }, [id, accountId, storeId, phone, lineUid])

  const tableById = useMemo(() => new Map(tables.map((t) => [t.id, t])), [tables])

  if (!reservation) {
    return <Drawer open={false} title="予約の詳細" headerIcon={false} heightMode="viewport" onClose={onClose} />
  }

  const tableInfo = reservationTableSummary(reservation, tableById)
  const statusInfo = ledgerReservationStatus(reservation, tableInfo.assigned)
  const course = reservation.course_id ? courses.find((c) => c.id === reservation.course_id) ?? null : null
  const courseName = reservation.course_name?.trim() || course?.name?.trim() || ''
  const courseText = courseName
    ? `${courseName}${course?.price ? ` ${formatYen(course.price)}` : ''}`
    : '席のみ'
  const inactive = INACTIVE_STATUSES.includes(reservation.status)
  const entry = seatBoardEntry({
    ...(reservation as unknown as Record<string, unknown>),
    ...(reservation.course_allergens_json == null && course?.allergens_json ? { course_allergens_json: course.allergens_json } : {}),
  })
  const remark = reservationRemark(reservation.source, reservation.note)

  const conflict = failure?.scope === scope && isSaveConflict(failure.error)
  const failureNotice = failure?.scope === scope ? (
    <Notice
      tone="danger"
      role="alert"
      message={conflict ? 'ほかの操作で予約が変わりました。読み直してから、もう一度選んでください。' : describeApiFailure(failure.error, '来店・退店の記録')}
      action={onReload ? <Button type="button" variant="secondary" size="compact" busyLabel="読み込んでいます…" widthReserve="idle" onClick={onReload}>読み直す</Button> : undefined}
    />
  ) : null
  const unreadNotice = waitingForReload ? (
    <Notice
      tone="warn"
      role="alert"
      message="保存しましたが、最新の予約を読み込めませんでした。読み直してから続けてください。"
      action={onReload ? <Button type="button" variant="secondary" size="compact" busyLabel="読み込んでいます…" widthReserve="idle" onClick={onReload}>読み直す</Button> : undefined}
    />
  ) : null
  const stampStatus = stampNotice?.scope === scope ? <Notice tone="info" role="status" message={stampNotice.message} /> : null
  const workingStatus = busy ? <Notice tone="info" role="status" message="予約を反映しています。完了するまでお待ちください。" /> : null

  const attendanceItems = onAttendance && !inactive && !reservation.hold_expires_at
    ? reservation.departed_at
      ? [{ id: 'undo-depart', label: '退店を訂正する', disabled: busy, onSelect: () => performAttendance('undo_departure') }]
      : ['visited', 'seated'].includes(reservation.status) || Boolean(reservation.arrived_at)
        ? [
            { id: 'depart', label: '退店にする', disabled: busy, onSelect: () => { if (canWrite && !busy && !waitingForReload) setCheckoutOpen(scope) } },
            { id: 'undo-visit', label: '来店を取り消す', disabled: busy, onSelect: () => performAttendance('undo_visit') },
          ]
        : [
            { id: 'visit', label: '来店にする', disabled: busy, onSelect: () => performAttendance('visited') },
            {
              id: 'no-show',
              label: '無断にする',
              disabled: busy,
              onSelect: () => {
                if (!canWrite || reservation.status === 'pending' || renderedScope !== confirmationScope.current) return
                const ticket = {}
                noShowTicket.current = ticket
                setConfirmNoShow({ id: reservation.id, scope: renderedScope, ticket })
              },
            },
          ]
    : []

  const quickAttendance = attendanceItems.filter((item) => item.id === 'visit' || item.id === 'depart' || item.id === 'no-show')
  const undoAttendance = attendanceItems.filter((item) => item.id === 'undo-depart' || item.id === 'undo-visit')
  const noShowReason = reservation.status === 'pending' ? '承認してから無断にしてください。' : undefined
  const buttonFor = (item: (typeof attendanceItems)[number]) => (
    <Button
      key={`${reservation.id}:${item.id}`}
      type="button"
      busyLabel="処理中…"
      widthReserve="idle"
      disabled={busy || waitingForReload || !canWrite}
      lockedReason={permissionReason ?? (item.id === 'no-show' ? noShowReason : undefined)}
      onClick={item.onSelect}
    >
      {item.label}
    </Button>
  )

  return (
    <>
      <Drawer
        open
        title="予約の詳細"
        headerIcon={false}
        heightMode="viewport"
        description={`${mdWeek(new Date(reservation.starts_at))}${hm(reservation.starts_at)}〜${hm(reservation.ends_at)}・${tableInfo.label}`}
        onClose={onClose}
        actions={{
          primary: quickAttendance[0] ? buttonFor(quickAttendance[0]) : null,
          secondary: quickAttendance[1] ? buttonFor(quickAttendance[1]) : null,
          menuItems: [
            ...undoAttendance.map((item) => ({ ...item, allowed: canWrite })),
            {
              id: 'edit-reservation',
              label: '内容を変更する',
              allowed: canWrite,
              disabled: busy || waitingForReload,
              onSelect: () => { if (canWrite) onEdit(reservation.id) },
            },
            ...(!inactive
              ? [{
                  id: 'change-table',
                  label: '卓を変更する',
                  allowed: canWrite,
                  disabled: busy || waitingForReload,
                  onSelect: () => { if (canWrite) onEdit(reservation.id) },
                }]
              : []),
            {
              id: 'cancel-reservation',
              label: inactive ? '予約を有効に戻す' : '取り消す',
              tone: inactive ? 'default' : 'danger',
              allowed: canWrite,
              disabled: busy || waitingForReload,
              onSelect: () => {
                if (!canWrite) return
                if (inactive) onRestore(reservation.id)
                else onCancel(reservation.id)
              },
            },
          ],
        }}
      >
        <DetailContent>
          <DetailField label="状態">
            <StatusBadge tone={statusInfo.tone}>{statusInfo.label}</StatusBadge>
          </DetailField>
          <DetailField label={person}>
            {withHonorific(reservation.customer_name, 'さま', { space: true })}
          </DetailField>
          <DetailField label="経路">{reservationSourceLabel(reservation)}</DetailField>
          <DetailField label="人数・コース">{`${formatNumber(reservation.guest_count)}名・${courseText}`}</DetailField>
          <DetailField label="卓">{tableInfo.label}</DetailField>
          <ReservationDining dense presentation="detail" title="お客さまの食事情報" entry={entry} />
          <DetailSection title="顧客カルテ">
            <DetailFields>
              <div>
                <dt>電話</dt>
                <dd>{maskPhone(reservation.customer_phone) || emptyValue('unknown')}</dd>
              </div>
              <div>
                <dt>LINE</dt>
                <dd>{reservation.line_uid ? LINE_LINKED_LABEL : emptyValue('unknown')}</dd>
              </div>
              {reservation.line_uid ? (
                <div>
                  <dt>回数券</dt>
                  <dd>
                    <Button
                      variant="secondary"
                      size="compact"
                      href={`/restaurant-test/reservations/passes?${new URLSearchParams({
                        storeId,
                        reservationId: reservation.id,
                        date: jstDate(new Date(reservation.starts_at)),
                        ...(reservation.customer_name?.trim() ? { q: reservation.customer_name.trim() } : {}),
                      }).toString()}`}
                    >
                      回数券を確認・使う
                    </Button>
                  </dd>
                </div>
              ) : null}
              <div>
                <dt>これまでの来店</dt>
                <dd>{formatHistoryValue(history)}</dd>
              </div>
              {remark ? (
                <div>
                  <dt>{remark.label}</dt>
                  <dd className={styles.memoText}>{remark.text}</dd>
                </div>
              ) : null}
              <div>
                <dt>店内メモ</dt>
                <dd className={styles.memoText}>{reservation.staff_memo?.trim() || emptyValue('unknown')}</dd>
              </div>
            </DetailFields>
          </DetailSection>
          {failureNotice}
          {unreadNotice}
          {stampStatus}
          {workingStatus}
        </DetailContent>
      </Drawer>
      <ConfirmDialog
        open={
          canWrite
          && reservation.status === 'confirmed'
          && confirmNoShow?.id === reservation.id
          && confirmNoShow.scope === renderedScope
          && confirmNoShow.ticket === noShowTicket.current
        }
        title="無断にしますか？"
        description={`${withHonorific(reservation.customer_name)}・${mdWeek(new Date(reservation.starts_at))}${hm(reservation.starts_at)}〜${hm(reservation.ends_at)}。卓が空いていれば予約を有効に戻せます。送信済みの連絡は取り消せません。`}
        destructive
        titleIcon={<TriangleAlert size={20} />}
        confirmIcon={<UserRoundX size={16} />}
        confirmVariant="danger"
        confirmLabel="無断にする"
        busy={busy}
        busyLabel="処理しています…"
        onConfirm={() => {
          if (busy || working.current || renderedScope !== confirmationScope.current || !confirmNoShow || confirmNoShow.ticket !== noShowTicket.current) return
          noShowTicket.current = null
          setConfirmNoShow(null)
          if (canWrite && reservation.status === 'confirmed') return performAttendance('no_show')
        }}
        onCancel={() => {
          if (!busy && renderedScope === confirmationScope.current && confirmNoShow?.ticket === noShowTicket.current) {
            noShowTicket.current = null
            setConfirmNoShow(null)
          }
        }}
      >
        <OperationTargetSummary accounts={[{ id: accountId }]} store={{ id: reservation.store_id, name: reservation.store_name }} />
      </ConfirmDialog>
      {checkoutOpen === scope && canWrite && !reservation.departed_at && (['visited', 'seated'].includes(reservation.status) || Boolean(reservation.arrived_at)) ? (
        <CheckoutDialog
          key={`${accountId}/${id}/${reservation.customer_version}`}
          description={`${withHonorific(reservation.customer_name)}・${reservation.guest_count}名・${tableInfo.label}`}
          canWrite={!busy && !waitingForReload}
          onClose={() => { if (currentScope.current === scope) setCheckoutOpen(null) }}
          onReload={onReload}
          onSave={(checkoutAmount, requestId) => performAttendance('depart', { checkoutAmount, requestId })}
        />
      ) : null}
    </>
  )
}
