'use client'

import { compareInstant } from '@/lib/instant-order'
import { useStaffRole } from '@/lib/staff-role'
import { useIsStoreDevice } from '@/lib/store-device-identity'
import FavoriteFiltersMenu, { favoriteFilterChoices } from '@/components/shared/favorite-filters-menu';

import { useState, type ReactNode } from 'react'
import { Inbox } from 'lucide-react'
import { seatBoardEntry, type AccountStyle, type ReservationAxis } from '@line-crm/shared'
import ReservationAllergyNotice, { resolveRowAllergyNotice } from '@/components/shared/reservation-allergy-notice'
import Button from '@/components/shared/button'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import { ListToolbarSearchSlot } from '@/components/shared/list-toolbar'
import PageSizeSelect, { DEFAULT_PAGE_SIZE } from '@/components/shared/page-size-select'
import Pagination from '@/components/shared/pagination'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import ReservationBoard from '@/components/shared/reservation-board'
import { RowActions } from '@/components/shared/row-actions'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import Select from '@/components/shared/select'
import StatusBadge from '@/components/shared/status-badge'
import { useNewBookingLockReason } from '@/components/shared/style-gate'
import { DataTable, RowNameButton, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import TruncatedText from '@/components/shared/truncated-text'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { ListPagePagination } from '@/components/templates/list-page'
import { useAccount } from '@/contexts/account-context'
import { allBoardPages } from '@/lib/api/helpers/reservation-board'
import { formatListDateTime, formatNumber } from '@/lib/format'
import type { RestaurantMenuItem, RestaurantReservation, RestaurantTable } from '@/lib/restaurant-test-api'
import { StatRow } from '@/v8/restaurant/booking-kit/public/shell/index'
import {
  INACTIVE_STATUSES,
  dayRange,
  isHold,
  ledgerReservationStatus,
  matchesReservationSearch,
  mdhm,
  monthRange,
  reservationSourceLabel,
  reservationTableSummary,
  sourceKind,
  toYmd,
  dayTitle,
  weekRange,
  type LedgerView,
} from './format'
import LedgerEmpty from './ledger-empty'
import styles from './reservations.module.css'
import { useLedgerFloor } from './use-ledger-floor'
import { useMonthBoard } from './use-month-board'

/*
 * ★V8 予約台帳「一覧」。
 *
 * 数4（予約記録・ご来店人数・LINE予約・媒体予約）＋帯の下の短い1行（未配席）→
 * 1行の道具の段（検索・期間・状態・表示切り替え・件数・ほかの操作）→
 * 平らな1行の表（日時・お客さま・人数・卓・経路・状態・「…」）→ 下の件数とページ送り（10/20/50、初期20）。
 * 行を押すと予約の詳細ドロワー（食事情報・顧客カルテ）を開く。空の顧客カルテのカードは出さない。
 */

const LINE_CONTACT_LABEL = 'LINEと連携済み'

export { DEFAULT_PAGE_SIZE as PAGE_SIZE } from '@/components/shared/page-size-select'

export const LEDGER_PERIOD_OPTIONS = [
  { value: 'today', label: '今日' },
  { value: 'upcoming', label: '今後の予約' },
  { value: 'all', label: 'すべての期間' },
  { value: 'past', label: '過去の予約' },
]

export const LEDGER_STATUS_OPTIONS = [
  { value: 'all', label: 'すべて' },
  { value: 'pending,confirmed,seated,visited', label: '有効のみ' },
  { value: 'cancelled,no_show', label: '取消・無断のみ' },
]

export default function ListView({
  monthRevision = 0,
  view,
  rows,
  total,
  tables,
  courses = [],
  page,
  period,
  status,
  search,
  busy,
  canWrite,
  writeLockedReason = null,
  canImport,
  onPeriod,
  onStatus,
  onSearch,
  onPage,
  onImport,
  onCreate,
  onOpen,
  onEdit,
  onCancel,
  onRestore,
  onAttendance,
  day,
  onDay,
  storeId,
  storeName,
  onView,
  selectedId,
  pageSize = DEFAULT_PAGE_SIZE,
  onPageSize,
}: {
  monthRevision?: number
  accountStyle?: AccountStyle | null
  selectedId?: string
  pageSize?: number
  onPageSize?: (size: number) => void
  onView: (view: LedgerView, initialAxis?: 'floor') => void
  detail?: ReactNode
  storeName?: string
  day: Date
  onDay: (day: Date) => void
  storeId: string
  view: LedgerView
  rows: RestaurantReservation[]
  /** 一覧は口の総数（ページ送りの母数）。今週・今月は表示中の数。 */
  total: number
  tables: RestaurantTable[]
  courses?: RestaurantMenuItem[]
  page: number
  period: string
  status: string
  search?: string
  busy: boolean
  canWrite: boolean
  writeLockedReason?: string | null
  /** 受信データの試し（媒体受信の口）は管理者だけ。 */
  canImport: boolean
  onPeriod: (value: string) => void
  onStatus: (value: string) => void
  onSearch?: (value: string) => void
  onPage: (page: number) => void
  onImport: () => void
  onCreate: () => void
  onOpen: (id: string) => void
  onEdit: (id: string) => void
  onCancel: (id: string) => void
  onRestore: (id: string) => void
  onAttendance?: (id: string, action: 'visited' | 'depart') => void
}) {
  const { selectedAccountId } = useAccount()
  const storeDevice = useIsStoreDevice()
  const [localSearch, setLocalSearch] = useState('')
  const currentSearch = search ?? localSearch
  const trimmedSearch = currentSearch.trim()
  const handleSearch = (next: string) => {
    if (onSearch) onSearch(next)
    else setLocalSearch(next)
  }

  const [axis, setAxis] = useState<ReservationAxis>(view === 'month' ? 'month' : 'list')
  const { floor, error: floorError, reload: reloadFloor } = useLedgerFloor(selectedAccountId, storeId)

  const today = dayRange(new Date())
  const range = view === 'week'
    ? weekRange(day)
    : view === 'month'
      ? monthRange(day)
      : period === 'today'
        ? today
        : {
            from: period === 'past' ? '1970-01-01T00:00:00Z' : period === 'upcoming' ? today.from : '1970-01-01T00:00:00Z',
            to: period === 'past' ? today.from : '2100-01-01T00:00:00Z',
          }

  const shownRows = trimmedSearch ? rows.filter((item) => matchesReservationSearch(item, trimmedSearch)) : rows
  const effectiveTotal = trimmedSearch && total === rows.length && shownRows.length !== rows.length ? shownRows.length : total

  const monthBoard = useMonthBoard({ enabled: view === 'month', accountId: selectedAccountId, storeId, from: range.from, to: range.to, revision: monthRevision })
  const emptyRows = view === 'month' ? monthBoard.ready && monthBoard.entries.length === 0 : shownRows.length === 0

  const rowById = new Map(shownRows.map((row) => [row.id, row]))
  const tableById = new Map(tables.map((table) => [table.id, table]))

  const printEntries = selectedAccountId
    ? () => {
        const entries = trimmedSearch
          ? allBoardPages('seats', selectedAccountId, range.from, range.to, storeId, { search: trimmedSearch, status })
          : allBoardPages('seats', selectedAccountId, range.from, range.to, storeId)
        return entries.then(items => items.filter(entry => status === 'all' || status.split(',').includes(entry.status)))
      }
    : undefined

  const live = shownRows.filter((item) => !INACTIVE_STATUSES.includes(item.status) && !isHold(item))
  const guests = live.reduce((sum, item) => sum + item.guest_count, 0)
  const cancelledGuests = shownRows.filter((item) => INACTIVE_STATUSES.includes(item.status)).reduce((sum, item) => sum + item.guest_count, 0)
  const lineCount = live.filter((item) => item.source === 'line').length
  const mediaCount = live.filter((item) => sourceKind(item.source) === 'media' || item.source === 'restaurant_board').length
  const unseatedRows = live.filter((item) => !item.departed_at && !reservationTableSummary(item, tableById).assigned).sort((a, b) => compareInstant(a.starts_at, b.starts_at))
  const unseated = unseatedRows.length
  /* 未配席のいちばん早い日の時間×卓へ移る。 */
  const openFirstUnseated = () => {
    const first = unseatedRows[0]
    if (first) onDay(new Date(toYmd(new Date(first.starts_at)) + 'T00:00:00+09:00'))
    onView('today')
  }
  const [year, month] = toYmd(day).split('-').map(Number)
  const moveMonth = (offset: number) => onDay(new Date(Date.UTC(year, month - 1 + offset, 1, 3)))
  const pageCount = Math.max(1, Math.ceil(effectiveTotal / pageSize))
  const writeLockReason = usePermissionLockReason(canWrite, 'feature')
  const effectiveWriteLock = (!canWrite ? writeLockReason : undefined) ?? (writeLockedReason || undefined)
  /* 予約を任されていない担当者には、行の操作を理由つきの押せない形で残す。閲覧のみの人には置かない。 */
  const showRowActions = useStaffRole() === 'staff' || canWrite
  const writeDisabled = busy || (!canWrite && !writeLockReason)
  /* 前に飲食店だった店として開いた時は、新しい予約を作る・取り込む入口を灰色＋理由にする（既存の予約の変更・取消は止めない）。 */
  const newLock = useNewBookingLockReason()

  const handleImport = () => {
    if (!canImport || busy || newLock || writeLockedReason) return
    return onImport()
  }
  const handleCreate = () => {
    if (!canWrite || busy || newLock || writeLockedReason) return
    return onCreate()
  }
  const handleEdit = (id: string) => {
    if (!canWrite || busy || writeLockedReason) return
    return onEdit(id)
  }
  const handleCancel = (id: string) => {
    if (!canWrite || busy || writeLockedReason) return
    return onCancel(id)
  }
  const handleRestore = (id: string) => {
    if (!canWrite || busy || writeLockedReason) return
    return onRestore(id)
  }
  const handleAttendance = (id: string, action: 'visited' | 'depart') => {
    if (!canWrite || busy || writeLockedReason || !onAttendance) return
    return onAttendance(id, action)
  }

  const renderActionsFor = (target: {
    id: string
    customerName: string
    status: string
    arrivedAt?: string | null
    departedAt?: string | null
    holdExpiresAt?: string | null
  }) => {
    const inactive = INACTIVE_STATUSES.includes(target.status)
    const hold = target.status === 'pending' && Boolean(target.holdExpiresAt)
    const visited = Boolean(target.arrivedAt) || target.status === 'visited' || target.status === 'seated'
    const attendanceMenu = !inactive && !hold && !target.departedAt && onAttendance
      ? [
          visited
            ? {
                id: 'depart',
                label: storeDevice ? '空席にする' : '退店にする',
                disabled: writeDisabled,
                disabledReason: busy ? 'ほかの操作を反映しています' : undefined,
                lockedReason: effectiveWriteLock,
                onSelect: () => handleAttendance(target.id, 'depart'),
              }
            : {
                id: 'visit',
                label: '来店にする',
                disabled: writeDisabled,
                disabledReason: busy ? 'ほかの操作を反映しています' : undefined,
                lockedReason: effectiveWriteLock,
                onSelect: () => handleAttendance(target.id, 'visited'),
              },
        ]
      : []

    return (
      <RowActions
        subjectName={target.customerName}
        edit={{
          label: '変更',
          disabled: writeDisabled,
          lockedReason: effectiveWriteLock,
          onClick: () => handleEdit(target.id),
        }}
        menuItems={[
          { id: 'detail', label: '詳細を見る', onSelect: () => onOpen(target.id) },
          ...attendanceMenu,
          ...(inactive
            ? [{
                id: 'restore',
                label: '予約を有効に戻す',
                disabled: writeDisabled,
                disabledReason: busy ? 'ほかの操作を反映しています' : undefined,
                lockedReason: effectiveWriteLock,
                onSelect: () => handleRestore(target.id),
              }]
            : [{
                id: 'cancel',
                label: '取消',
                tone: 'danger' as const,
                disabled: writeDisabled,
                disabledReason: busy ? 'ほかの操作を反映しています' : undefined,
                lockedReason: effectiveWriteLock,
                onSelect: () => handleCancel(target.id),
              }]),
        ]}
      />
    )
  }

  const periodContextLabel = view === 'week'
    ? '今週'
    : view === 'month'
      ? '今月'
      : period === 'today'
        ? '今日'
        : period === 'past'
          ? '過去の予約'
          : period === 'upcoming'
            ? '今後の予約'
            : 'すべての予約'

  const renderFlatList = () => (
    <DataTable columnSizing="content" aria-label="予約の一覧">
      <thead>
        <TableHeadRow>
          <Th>日時</Th>
          <Th grow>お客さま</Th>
          <Th>アレルギー</Th>
          <Th>人数</Th>
          <Th>卓</Th>
          <Th>経路</Th>
          <Th>状態</Th>
          {showRowActions ? <Th columnKind="menu">操作</Th> : null}
        </TableHeadRow>
      </thead>
      <tbody>
        {shownRows.map((row) => {
          const tableInfo = reservationTableSummary(row, tableById)
          const statusInfo = ledgerReservationStatus(row, tableInfo.assigned)
          const sourceText = reservationSourceLabel(row)
          const allergyNotice = resolveRowAllergyNotice(row, courses)
          return (
            <Tr key={row.id} data-row-id={row.id} selected={selectedId ? row.id === selectedId : undefined} onOpen={() => onOpen(row.id)}>
              <Td>
                <span data-list-date-time title={mdhm(row.starts_at)}>
                  {formatListDateTime(row.starts_at)}
                </span>
              </Td>
              <Td grow>
                <RowNameButton title={row.customer_name} onClick={() => onOpen(row.id)}>
                  {row.customer_name}
                </RowNameButton>
                <TruncatedText value={row.course_name || '席のみ'} />
              </Td>
              <Td>
                <ReservationAllergyNotice notice={allergyNotice} variant="list" singleLine />
              </Td>
              <Td>{`${formatNumber(row.guest_count)}名`}</Td>
              <Td>{tableInfo.assigned ? <TruncatedText value={tableInfo.label} /> : tableInfo.label}</Td>
              <Td>{sourceText === '—' ? sourceText : <TruncatedText value={sourceText} />}</Td>
              <Td>
                <StatusBadge tone={statusInfo.tone}>{statusInfo.label}</StatusBadge>
              </Td>
              {showRowActions ? <Td columnKind="menu">
                  {renderActionsFor({
                    id: row.id,
                    customerName: row.customer_name,
                    status: row.status,
                    arrivedAt: row.arrived_at,
                    departedAt: row.departed_at,
                    holdExpiresAt: row.hold_expires_at,
                  })}
              </Td> : null}
            </Tr>
          )
        })}
      </tbody>
    </DataTable>
  )

  const filtered = Boolean(trimmedSearch) || status !== 'all' || (view === 'list' && period !== 'all')

  return (
    <>
      <StatRow fusion>
        <KpiCard title="予約記録" value={effectiveTotal} unit="件" detail={`取消・押さえを含む・表示中 ${formatNumber(shownRows.length)}件`} icon={undefined} presentation="band" />
        <KpiCard title="ご来店人数" value={guests} unit="名" detail={cancelledGuests > 0 ? `表示中の有効な予約・取消 ${cancelledGuests}名を除く` : '表示中の有効な予約'} icon={undefined} presentation="band" />
        <KpiCard title="LINE予約" value={lineCount} unit="件" detail="自社導線" icon={undefined} presentation="band" />
        <KpiCard title="媒体予約" value={mediaCount} unit="件" detail="受信した予約" icon={undefined} presentation="band" />
      </StatRow>
      {/* R11: 5つ目は帯の下の短い1行に残す。配席は今日の盤で付ける。 */}
      <p className={styles.fifthLine}>
        未配席 {formatNumber(unseated)} 件 {unseated > 0 ? <Button variant="text" size="inline" onClick={openFirstUnseated}>{unseatedRows[0] ? `${dayTitle(new Date(unseatedRows[0].starts_at))}の配席へ →` : '配席へ →'}</Button> : null}
      </p>
      <ReservationBoard
        key={`${selectedAccountId}:${storeId}`}
        singleRowToolbar={view === 'list'}
        formatListDateTime={mdhm}
        notice={floorError ? <ListState kind="error" title="座席表を読み込めませんでした" error={floorError} onRetry={reloadFloor} /> : undefined}
        selectedId={selectedId}
        printContext={`${storeName ?? storeId} ／ ${periodContextLabel} ／ ${LEDGER_STATUS_OPTIONS.find((o) => o.value === status)?.label ?? status}`}
        title="予約台帳"
        loadPrintEntries={printEntries}
        axis={axis}
        floor={floor}
        hideMonthAxis={storeDevice}
        hidePrint={storeDevice}
        dates={[toYmd(day)]}
        onAxis={(v) => {
          setAxis(v)
          if (v === 'resource') onView('today')
          else if (v === 'month') onView('month')
          else if (v === 'floor' && (view === 'month' || storeDevice)) onView('today', 'floor')
          else if (v === 'list') onView('list')
        }}
        columns="dining"
        diningContentColumns
        monthNamePresentation="readable"
        onMonthDay={view === 'month' ? date => { onDay(new Date(date + 'T00:00:00+09:00')); onView('today') } : undefined}
        entries={view === 'month' ? monthBoard.entries : shownRows.map((r) => {
          const matchedCourse = r.course_id ? courses.find((c) => c.id === r.course_id) : undefined
          const entry = seatBoardEntry({
            ...(r as unknown as Record<string, unknown>),
            ...(r.course_allergens_json == null && matchedCourse?.allergens_json ? { course_allergens_json: matchedCourse.allergens_json } : {}),
          })
          return r.line_uid ? { ...entry, contactLabel: LINE_CONTACT_LABEL } : entry
        })}
        resources={tables.map((t) => ({ id: t.id, label: t.code, active: !!t.is_active, capacity: t.max_capacity }))}
        onOpen={onOpen}
        renderList={view === 'list' ? renderFlatList : undefined}
        actions={(e) => {
          const raw = rowById.get(e.id)
          return renderActionsFor({
            id: e.id,
            customerName: e.customerName,
            status: e.status,
            arrivedAt: raw?.arrived_at ?? e.arrivedAt,
            departedAt: raw?.departed_at ?? e.departedAt,
            holdExpiresAt: raw?.hold_expires_at ?? e.holdExpiresAt,
          })
        }}
        canWrite={canWrite}
        busy={busy}
        toolbar={
          view === 'month'
            ? [
                <Button key="prev-month" presentation="restaurant" onClick={() => moveMonth(-1)} aria-label="前の月">前の月</Button>,
                <strong key="month-label">{year}年{month}月</strong>,
                <Button key="next-month" presentation="restaurant" onClick={() => moveMonth(1)} aria-label="次の月">次の月</Button>,
              ]
            : view === 'list'
              ? [
                  <ListToolbarSearchSlot
                    key="search"
                    width={220}
                    search={{
                      label: '名前・電話番号で探す',
                      placeholder: '名前・電話番号で探す',
                      value: currentSearch,
                      onChange: handleSearch,
                      maxLength: 100,
                    }}
                  />,
                  <SaveErrorField key="period" names={['period']}>
                    <Select aria-label="期間" label="期間" size="content" value={period} onChange={onPeriod} options={LEDGER_PERIOD_OPTIONS} />
                  </SaveErrorField>,
                  <SaveErrorField key="status" names={['status']}>
                    <FavoriteFiltersMenu groups={[favoriteFilterChoices({ id: "list-state", label: "状態", defaultValue: "all", value: status, options: LEDGER_STATUS_OPTIONS, onChange: onStatus })]} />
                  </SaveErrorField>,
                ]
              : null
        }
        trailingToolbar={
          <>
            {view !== 'list' ? <span className={styles.dateSpacer} /> : null}
            {view === 'list' && onPageSize ? <PageSizeSelect value={pageSize} onChange={onPageSize} disabled={busy} /> : null}
            {!storeDevice ? (
              <PermissionGatedButton
                allowed={canImport && !newLock}
                need="manager"
                deniedReason={newLock ?? undefined}
                size={view === 'list' ? 'compact' : undefined}
                presentation="restaurant"
                disabled={busy}
                onClick={handleImport}
              >
                <Inbox size={16} aria-hidden="true" />受信データを試す
              </PermissionGatedButton>
            ) : null}
          </>
        }
        renderBody={(body) => (
          <>
            {tables.length === 0 ? (
              <LedgerEmpty noTables canWrite={canWrite} busy={busy} onCreate={handleCreate} />
            ) : emptyRows ? (
              <LedgerEmpty noTables={false} filtered={filtered} canWrite={canWrite} busy={busy} onCreate={handleCreate} />
            ) : null}
            {view === 'month' && !monthBoard.ready ? <ListState kind={monthBoard.error ? 'error' : 'loading'} title={monthBoard.error ? '月の予約を読み込めませんでした' : undefined} error={monthBoard.error} onRetry={monthBoard.reload} /> : null}
            {(view === 'month' && !monthBoard.ready) || (emptyRows && axis !== 'month') || (axis === 'floor' && floorError) ? null : body}
            {view === 'list' && shownRows.length > 0 ? (
              <ListPagePagination>
                <Pagination
                  page={page}
                  pageCount={pageCount}
                  onPageChange={onPage}
                  ariaLabel="予約台帳のページ送り"
                  disabled={busy}
                  range={{
                    total: effectiveTotal,
                    first: (page - 1) * pageSize + 1,
                    last: Math.min((page - 1) * pageSize + shownRows.length, effectiveTotal),
                  }}
                />
                {onPageSize ? <PageSizeSelect value={pageSize} onChange={onPageSize} disabled={busy} /> : null}
              </ListPagePagination>
            ) : null}
          </>
        )}
      />
    </>
  )
}
