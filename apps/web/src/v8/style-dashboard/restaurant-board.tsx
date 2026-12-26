'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { seatBoardEntry } from '@line-crm/shared'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import Button from '@/components/shared/button'
import DateField from '@/components/shared/date-field'
import EntitySelect from '@/components/shared/entity-select'
import IconButton from '@/components/shared/icon-button'
import ListState from '@/components/shared/list-state'
import { ListToolbarSearchSlot } from '@/components/shared/list-toolbar'
import Notice from '@/components/shared/notice'
import ReservationBoard from '@/components/shared/reservation-board'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { notifyToast } from '@/components/shared/toast'
import { allBoardPages, reservationBoardApi } from '@/lib/api/helpers/reservation-board'
import { formatDate, formatNumber } from '@/lib/format'
import { jstDayStartIso } from '@/lib/jst-datetime'
import { compareRestaurantTables } from '@/lib/restaurant-table-order'
import {
  restaurantTestApi,
  type RestaurantClosure,
  type RestaurantMenuItem,
  type RestaurantReservation,
  type RestaurantTable,
} from '@/lib/restaurant-test-api'
import { canManageRole } from '@/lib/staff-role'
import { ReservationDetailDialog } from '@/v8/restaurant-reservations/index'
import { useFutureVisitConfirm } from '@/v8/restaurant-reservations/public/future-visit-confirm/index'
import { INACTIVE_STATUSES, hm, stoppedTablesText } from '@/v8/restaurant/reservations/public/format/index'
import { overnightEntries, useOvernightRows } from '@/v8/restaurant-reservations/public/overnight-entries/index'
import { shiftDate } from './date-range'
import styles from './style-dashboard.module.css'

/*
 * 飲食店ダッシュボードの「盤（時間×卓）」。
 * 予約台帳の「時間×卓」と同じ共通部品 ReservationBoard を使い、
 * 予約帯のクリックで予約の詳細（ReservationDetailDialog）、空きマスのクリックで共通「予約を入れる」窓を開く。
 */

/** 盤の道具の右端に置く検索。日にちと卓を先頭に置くため、一覧の先頭の検索とは分ける。 */
function BoardSearch(search: { value: string; onChange: (next: string) => void; placeholder: string }) {
  return <div className={styles.boardSearch}><ListToolbarSearchSlot search={search} /></div>
}

export function RestaurantTimeTableBoard({
  accountId,
  storeId,
  storeName,
  date,
  staffFilter,
  staffFilterName,
  search,
  onSearch,
  searchPlaceholder,
  tables,
  courses,
  canWrite,
  role,
  storeReady,
  busy,
  revision,
  onSlot,
  onCancelReservation,
  onEditReservation,
  onReloadDashboard,
  previousRows = null,
  onDate,
  today,
  staffOptions,
  onStaff,
}: {
  /** 盤だけの日にち。上の数の帯は動かさない。 */
  onDate: (date: string) => void
  today: string
  staffOptions: { value: string; label: string }[]
  onStaff: (staff: string) => void
  accountId: string
  storeId: string
  storeName?: string
  date: string
  staffFilter: string
  staffFilterName?: string
  search: string
  onSearch: (next: string) => void
  searchPlaceholder: string
  tables: RestaurantTable[]
  courses: RestaurantMenuItem[]
  canWrite: boolean
  role: string | null
  storeReady: boolean
  busy: boolean
  revision: number
  onSlot: (tableId: string, time: string) => void
  onCancelReservation: (reservation: RestaurantReservation) => void
  onEditReservation: (id: string) => void
  onReloadDashboard: () => void
  /** 最新を読み終えるまで出す、この端末に残した前回の予約（同じ店舗・同じ日だけ）。操作は止めて渡す。 */
  previousRows?: RestaurantReservation[] | null
}) {
  const [retryCount, setRetryCount] = useState(0)
  const baseScope = JSON.stringify([accountId, storeId, date])
  const fetchScope = JSON.stringify([accountId, storeId, date, revision, retryCount])
  const [dayState, setDayState] = useState<{ baseScope: string; rows: RestaurantReservation[]; closures: RestaurantClosure[] } | null>(null)
  const [dayError, setDayError] = useState<{ baseScope: string; error: unknown } | null>(null)
  const [detailTarget, setDetailTarget] = useState<{ baseScope: string; id: string } | null>(null)
  const [working, setWorking] = useState(false)
  const saveErrors = useSaveFormErrors()
  const activeRef = useRef(true)

  useEffect(() => {
    activeRef.current = true
    return () => { activeRef.current = false }
  }, [])

  useEffect(() => {
    let current = true
    setDayError(null)
    if (!accountId || !storeId || !date) return
    const loadDay = () =>
      restaurantTestApi.reservationsDay(accountId, storeId, date)
        .then((res) => {
          if (!current) return
          if (!Array.isArray(res.data?.reservations)) throw new Error('予約を読み込めませんでした')
          setDayError(null)
          setDayState({
            baseScope,
            rows: res.data.reservations,
            closures: Array.isArray(res.data?.closures) ? res.data.closures : [],
          })
        })
        .catch((error) => {
          if (current) setDayError({ baseScope, error })
        })
    void loadDay()
    const timer = setInterval(() => { void loadDay() }, 30_000)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [accountId, storeId, date, baseScope, fetchScope])

  const hasFreshRows = dayState?.baseScope === baseScope
  const currentError = dayError?.baseScope === baseScope ? dayError.error : null
  const hasCurrentRows = hasFreshRows || Boolean(previousRows)
  const dayRows = useMemo(() => (hasFreshRows && dayState ? dayState.rows : previousRows ?? []), [hasFreshRows, dayState, previousRows])

  /* 0時をまたぐ日だけ読む、翌日の明け方までの予約。押した時の詳細・来店の操作も当日と同じに扱う。 */
  const night = useOvernightRows({ accountId, storeId, date, rows: dayRows, refreshKey: dayState })
  const nightRows = night.rows
  const findRow = (id: string) => dayRows.find((r) => r.id === id) ?? nightRows.find((r) => r.id === id)

  const liveRows = useMemo(
    () => dayRows.filter((item) => !INACTIVE_STATUSES.includes(item.status)),
    [dayRows],
  )

  /* 押さえは組数に数えない（予約台帳の数の帯と同じ）。 */
  const counted = liveRows.filter((row) => !row.hold_expires_at && Date.parse(row.starts_at) >= Date.parse(`${date}T00:00:00+09:00`))

  const queryText = search.trim()
  const searchedRows = useMemo(() => {
    if (!queryText) return liveRows
    return liveRows.filter((item) =>
      [item.customer_name, item.customer_phone, item.course_name, item.allergy_note, item.note, item.table_label]
        .some((field) => (field ?? '').includes(queryText)),
    )
  }, [liveRows, queryText])

  const matchedTableIds = useMemo(() => {
    if (!staffFilter || staffFilter === 'all') return null
    const needles = [staffFilter, staffFilterName].filter((v): v is string => Boolean(v)).map((v) => v.toLowerCase())
    const matched = tables.filter((t) =>
      t.id === staffFilter ||
      needles.includes(t.code.toLowerCase()) ||
      (t.label ? needles.includes(t.label.toLowerCase()) : false),
    )
    return matched.length > 0 ? new Set(matched.map((t) => t.id)) : null
  }, [staffFilter, staffFilterName, tables])

  const allEntries = useMemo(
    () => searchedRows.map((row) => seatBoardEntry(row as unknown as Record<string, unknown>)),
    [searchedRows],
  )

  const entries = useMemo(
    () => (matchedTableIds ? allEntries.filter((entry) => entry.resourceIds.some((id) => matchedTableIds.has(id))) : allEntries),
    [allEntries, matchedTableIds],
  )

  const nightEntries = useMemo(() => overnightEntries(nightRows, date), [nightRows, date])
  const nextDayEntries = useMemo(
    () => nightEntries.filter((entry) => {
      if (matchedTableIds && !entry.resourceIds.some((id) => matchedTableIds.has(id))) return false
      return !queryText || [entry.customerName, entry.courseName, entry.currentAllergy, entry.note].some((field) => (field ?? '').includes(queryText))
    }),
    [nightEntries, matchedTableIds, queryText],
  )

  const allColumns = useMemo(() => {
    const used = new Set([...allEntries, ...nightEntries].flatMap((item) => item.resourceIds))
    return tables.filter((table) => table.is_active || used.has(table.id)).sort(compareRestaurantTables)
  }, [tables, allEntries, nightEntries])

  /* 紙は絞り込みに関係なく、前の夜から続く予約と翌日の明け方の予約も全件を載せる。 */
  const printAroundEntries = useMemo(() => {
    const start = Date.parse(`${date}T00:00:00+09:00`)
    return [...liveRows.filter((row) => Date.parse(row.starts_at) < start).map((row) => seatBoardEntry(row as unknown as Record<string, unknown>)), ...nightEntries]
  }, [liveRows, nightEntries, date])

  const columns = useMemo(
    () => (matchedTableIds ? allColumns.filter((table) => matchedTableIds.has(table.id)) : allColumns),
    [allColumns, matchedTableIds],
  )

  const hiddenTables = useMemo(
    () => tables.filter((table) => !table.is_active && !allColumns.includes(table)),
    [tables, allColumns],
  )

  const detailId = detailTarget?.baseScope === baseScope ? detailTarget.id : ''
  const detailedReservation = detailId ? findRow(detailId) ?? null : null
  const operationScope = useMemo(() => ({ baseScope, detailId }), [baseScope, detailId])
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
    row: (typeof dayRows)[number],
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
      setRetryCount((n) => n + 1)
      onReloadDashboard()
      return { stampNotice: [success, stampText].filter(Boolean).join(' ') }
    } catch (error) {
      if (!activeRef.current) return undefined
      setRetryCount((n) => n + 1)
      onReloadDashboard()
      return { error }
    } finally {
      if (activeRef.current) setWorking(false)
    }
  }

  const handleRestore = async (id: string) => {
    const target = findRow(id)
    if (!canWrite || busy || working || !target) return
    saveErrors.reset()
    setWorking(true)
    try {
      await restaurantTestApi.updateReservation(accountId, id, {
        status: 'confirmed',
        expectedVersion: target.customer_version ?? 1,
      })
      if (!activeRef.current) return
      setDetailTarget(null)
      notifyToast('予約を有効に戻しました。')
      setRetryCount((n) => n + 1)
      onReloadDashboard()
    } catch (caught) {
      if (!activeRef.current) return
      if (!saveErrors.capture(caught)) {
        notifyToast(japaneseDetailOf(caught) || '予約を有効に戻せませんでした。', { tone: 'error' })
      }
    } finally {
      if (activeRef.current) setWorking(false)
    }
  }

  const noMatch = Boolean(queryText) && entries.length === 0 && nextDayEntries.length === 0 && liveRows.length + nightEntries.length > 0
  /* 読み込み中と失敗でも日にちの操作は残し、盤の中身だけを替える。 */
  const pendingBody = hasCurrentRows ? null : currentError !== null ? (
    <ListState kind="error" title="予約を読み込めませんでした" error={currentError} onRetry={() => setRetryCount((n) => n + 1)} />
  ) : <ListState kind="loading" />

  const dayDate = new Date(`${date}T00:00:00+09:00`)
  const dayLabel = formatDate(dayDate, { style: 'day' })
  const writable = canWrite && storeReady
  const isBusy = busy || working

  return (
    <SaveErrorScope errors={saveErrors}>
      <div role="region" className={styles.boardWrap} aria-label={`${dayLabel}の時間×卓`}>
        <ReservationBoard
          singleRowToolbar
          keepFrame
          hideAxisSwitch
          axis="resource"
          dates={[date]}
          entries={entries}
          nextDayEntries={nextDayEntries}
          printAroundEntries={printAroundEntries}
          openingHours={night.openingHours}
          closures={hasFreshRows ? dayState?.closures : undefined}
          resourceNames={Object.fromEntries(
            columns.map((t) => [t.id, t.label?.trim() && t.label.trim() !== t.code ? `${t.code} ${t.label.trim()}` : t.code]),
          )}
          resources={columns.map((t) => ({
            id: t.id,
            label: t.code,
            groupLabel: t.join_group ? `結合 ${t.join_group}` : undefined,
            capacity: t.max_capacity,
            active: Boolean(t.is_active),
          }))}
          toolbar={
            <>
              <IconButton aria-label="前の日" onClick={() => onDate(shiftDate(date, 'today', -1))}><ChevronLeft size={16} aria-hidden="true" /></IconButton>
              <div className={styles.dateBox}><DateField value={date} onChange={(value) => { if (value) onDate(value) }} displayFormat="day" clearable={false} /></div>
              <IconButton aria-label="次の日" onClick={() => onDate(shiftDate(date, 'today', 1))}><ChevronRight size={16} aria-hidden="true" /></IconButton>
              <Button presentation="restaurant" onClick={() => onDate(today)} disabled={date === today}>今日へ</Button>
              <EntitySelect compact width={132} aria-label="卓" valuePrefix="卓：" value={staffFilter} onChange={onStaff} options={staffOptions} />
              <span className={styles.boardCount}>{date === today ? '今日' : 'この日'} <strong>{pendingBody ? '—' : `${formatNumber(counted.length)}組・${formatNumber(counted.reduce((sum, row) => sum + row.guest_count, 0))}名`}</strong></span>
            </>
          }
          trailingToolbar={
            <BoardSearch value={search} onChange={onSearch} placeholder={searchPlaceholder} />
          }
          notice={
            pendingBody ? null : currentError !== null || night.failed ? (
              <Notice tone="danger" action={<Button size="compact" onClick={() => { setRetryCount((n) => n + 1); night.retry() }}>もう一度読み込む</Button>}>
                最新の予約を読み込めませんでした。
              </Notice>
            ) : hiddenTables.length > 0 ? (
              <Notice tone="warn">{stoppedTablesText(hiddenTables, tables)}</Notice>
            ) : null
          }
          renderBody={
            pendingBody ? () => pendingBody : columns.length === 0 || noMatch
              ? (boardBody) =>
                  noMatch ? (
                    <ListState kind="empty" emptyPreset="filtered" action={<Button onClick={() => onSearch('')}>検索を外す</Button>} />
                  ) : (
                    <>
                      <ListState
                        kind="empty"
                        title={tables.length === 0 ? '卓がまだ設定されていません' : '利用できる卓がありません'}
                        description={
                          tables.length === 0
                            ? '時間と卓で予約を確認するには、先に座席・卓管理で卓を登録してください。'
                            : 'すべての卓が停止中です。座席・卓管理で使う卓を有効にしてください。'
                        }
                        action={
                          canManageRole(role) ? (
                            <Button variant="primary" href="/restaurant-test/tables">座席・卓を設定する</Button>
                          ) : undefined
                        }
                      />
                      {entries.length > 0 ? boardBody : null}
                    </>
                  )
              : undefined
          }
          canWrite={writable}
          busy={isBusy}
          onOpen={(id) => {
            saveErrors.reset()
            setDetailTarget({ baseScope, id })
          }}
          onSlot={writable ? (tableId, startsAt) => onSlot(tableId, hm(startsAt)) : undefined}
          loadFreeTables={async(entry)=>{if(!accountId)throw new Error('アカウント未取得');const result=await restaurantTestApi.seatAvailability(accountId,{storeId:entry.scopeId,startsAt:entry.startsAt,endsAt:entry.endsAt,guestCount:entry.guestCount,excludeReservationId:entry.id});return result.data.tables}}
          onMove={
            writable
              ? async (id, move) => {
                  if (!accountId) throw new Error('アカウント未取得')
                  try {
                    await reservationBoardApi.move(accountId, id, move)
                  } finally {
                    // 断られたときも、先に変わった予約をすぐ出すために読み直す。
                    setRetryCount((n) => n + 1)
                    onReloadDashboard()
                  }
                }
              : undefined
          }
          title={`${dayLabel}の予約`}
          printContext={`${storeName ?? storeId} ／ 有効な予約・押さえ`}
          loadPrintEntries={
            accountId
              ? () =>
                  allBoardPages('seats', accountId, jstDayStartIso(dayDate), jstDayStartIso(dayDate, 1), storeId).then((list) =>
                    list.filter((e) => !INACTIVE_STATUSES.includes(e.status)),
                  )
              : undefined
          }
        />
      </div>

      <ReservationDetailDialog
        operationScope={operationScope}
        reservation={detailedReservation}
        accountId={accountId}
        tables={tables}
        courses={courses}
        busy={isBusy}
        canWrite={writable}
        onClose={() => {
          saveErrors.reset()
          setDetailTarget(null)
        }}
        onReload={() => {
          setRetryCount((n) => n + 1)
          onReloadDashboard()
        }}
        onAttendance={handleAttendance}
        onCancel={(id) => {
          const target = findRow(id)
          if (!target) return
          setDetailTarget(null)
          onCancelReservation(target)
        }}
        onRestore={(id) => { void handleRestore(id) }}
        onEdit={(id) => {
          setDetailTarget(null)
          onEditReservation(id)
        }}
      />
      {futureVisit.dialog}
    </SaveErrorScope>
  )
}
