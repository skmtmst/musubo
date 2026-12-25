'use client'
import { compareInstant } from '@/lib/instant-order'
import ErrorCountBadge from '@/components/shared/error-count-badge'
import { useSideRail } from '@/components/shared/use-side-rail'
import rail from '@/components/shared/today-check-rail.module.css'
import type { FloorTableLiveState } from '@/components/shared/restaurant-floor-map'
import { useIsStoreDevice } from '@/lib/staff-role'
import { computeStoreDeviceFreeTables } from './store-device-detail-drawer'
import { overnightEntries } from '@/v8/restaurant-reservations/public/overnight-entries/index'
import { compareRestaurantTables } from '@/lib/restaurant-table-order'
import { useLedgerFloor } from './use-ledger-floor'
import LedgerEmpty from './ledger-empty'
import ListState from '@/components/shared/list-state'
import ReservationAllergyNotice, { ReservationAllergyTodayList, resolveRowAllergyNotice } from '@/components/shared/reservation-allergy-notice'
import ReservationBoard,{ReservationSource} from '@/components/shared/reservation-board'
import { seatBoardEntry, withHonorific } from '@line-crm/shared'
import {reservationBoardApi,allBoardPages} from '@/lib/api/helpers/reservation-board'
import {useAccount} from '@/contexts/account-context'

/*
 * ★V8 予約台帳「今日」（時間×卓・板 `l9NlC0`、1152 は `xzCK6`）。
 *
 * 数4（今日の予約・承認待ち・未配席・押さえ）→ 日付の段（前後・今日・停止中の卓の注意・予約元）→
 * 左に時間×卓の表（列は卓、行は30分、予約は行をまたぐ箱）、右に次の予約・今日気をつけること・
 * 内訳・つながる先。1152 では右の欄が表の下に積まれる（CSS だけ）。
 * 箱は予約元の色（LINE・レストランボード＝緑、予約媒体＝赤、電話＝灰）、承認待ちは黄の枠、押さえは灰の枠。
 */
import { useEffect,useId,useMemo,useRef,useState } from 'react'
import type {ReservationAxis, RestaurantOpeningHours} from '@line-crm/shared'
import KpiCard from '@/components/shared/kpi-card'
import Link from '@/components/shared/list-navigation'
import { ChevronLeft, ChevronRight, Inbox } from 'lucide-react'
import Card from '@/components/shared/card'
import { DisclosureItem, DisclosureToggle } from '@/components/shared/disclosure'
import StatusBadge from '@/components/shared/status-badge'
import { useTodayCheckFolded, useTodayCheckOpen } from '@/v8/style-dashboard/public/today-check-open'

import Button from '@/components/shared/button'
import IconButton from '@/components/shared/icon-button'
import DateField from '@/components/shared/date-field'
import Select from '@/components/shared/select'
import { RowNameButton } from '@/components/shared/table'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'

import { restaurantTestApi, type RestaurantClosure, type RestaurantMenuItem, type RestaurantReservation, type RestaurantTable } from '@/lib/restaurant-test-api'
import KpiBand from '@/components/shared/kpi-band'
import { INACTIVE_STATUSES, SOURCE_LABEL, dayShort, dayTitle, hm, isHold, mdWeek, minutesOf, addDays, reservationSourceKey, sameDay, shortCourse, slotLabel, sourceName, dayRange, stoppedTablesText, toYmd } from './format'
import styles from './reservations.module.css'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import Notice, { NoticeStack } from '@/components/shared/notice'
import { scrollMotion } from '@/components/shared/overlay-utils'
import { formatNumber } from '@/lib/format'
import { useNewBookingLockReason } from '@/components/shared/style-gate'

export type PhonePreset = { date?: Date; time?: string; tableId?: string; hold?: boolean }

function formatSelectedTableHeading(table: RestaurantTable): string {
  const code = table.code.trim()
  const label = table.label?.trim() ?? ''
  const capacityText = `${table.max_capacity}席`
  if (
    !label
    || label === code
    || label === `${table.max_capacity}人卓`
    || label === capacityText
    || code.startsWith(label)
  ) {
    return `${code}（${capacityText}）`
  }
  if (/^\d+$/.test(code) && label.endsWith(code)) {
    return `${label}（${capacityText}）`
  }
  return `${code} ${label}（${capacityText}）`
}

function formatStayDuration(startsAt: string, endsAt: string): string {
  const mins = Math.round((Date.parse(endsAt) - Date.parse(startsAt)) / 60_000)
  if (!Number.isFinite(mins) || mins <= 0) return ''
  if (mins % 30 === 0) return `${mins / 60}時間`
  const hours = Math.floor(mins / 60)
  const rest = mins % 60
  return hours > 0 ? `${hours}時間${rest}分` : `${rest}分`
}

function resolveTableBookingStatus(item: RestaurantReservation): { tone: 'info' | 'warning' | 'success' | 'neutral'; label: string } {
  if (isHold(item)) return { tone: 'neutral', label: '仮押さえ' }
  if (item.departed_at || item.status === 'completed') return { tone: 'neutral', label: '退店済み' }
  if (item.status === 'visited' || item.status === 'seated') return { tone: 'success', label: '来店中' }
  if (item.status === 'pending') return { tone: 'warning', label: '承認待ち' }
  return { tone: 'info', label: '確定' }
}

function tableBookingCustomerLabel(item: RestaurantReservation): string {
  const raw = item.customer_name?.trim() ?? ''
  if (isHold(item)) return raw || '仮押さえ'
  if (!raw) return 'お名前未登録'
  if (/\d+\s*名$/.test(raw)) return raw
  return withHonorific(raw, 'さま')
}

function findScrollableAncestor(el: HTMLElement): HTMLElement | null {
  let node = el.parentElement
  while (node && node !== document.body && node !== document.documentElement) {
    const style = window.getComputedStyle(node)
    if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node
    }
    node = node.parentElement
  }
  return null
}

function isCardHiddenBelowScreen(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect()
  const viewportBottom = window.innerHeight || document.documentElement.clientHeight
  const scroller = findScrollableAncestor(el)
  const scrollerBottom = scroller ? scroller.getBoundingClientRect().bottom : 0
  const visibleBottom =
    viewportBottom > 0 && scrollerBottom > 0
      ? Math.min(viewportBottom, scrollerBottom)
      : viewportBottom || scrollerBottom
  return visibleBottom > 0 && rect.bottom > visibleBottom
}

function shortFloorCustomerLabel(item: RestaurantReservation, wide: boolean): string {
  const raw = item.customer_name?.trim() ?? ''
  if (isHold(item)) return '仮押さえ'
  if (!raw) return `${item.guest_count}名`
  if (wide) return `${raw} ${item.guest_count}名`
  const parts = raw.split(/[\s　]+/).filter(Boolean)
  if (parts.length >= 2 && parts[0] === '見本') return parts[1]
  return parts[0] ?? raw
}

const NO_NIGHT: RestaurantReservation[] = []

export default function TodayView({ rows, later, night = NO_NIGHT, openingHours, closures, onNightRetry, tables, courses = [], day, isToday, closed = false, busy, canWrite, canManage = canWrite, snapshotReady = true, source, onSource, onDay, onAdd, onOpen, onDetail, onStopTable, onReload, storeId,storeName,onView,initialAxis='resource' }: {
  initialAxis?: 'resource' | 'floor'
  onView:(view:import('./format').LedgerView)=>void
  /** その日の予約（取消・無断も含む。表と数では除く）。 */
  onReload:()=>void
  storeName?:string
  storeId:string
  rows: RestaurantReservation[]
  /** 次の予約を探すための、その月の予約（その日の残りが無いとき、次の日以降から出す）。 */
  later: RestaurantReservation[]
  /** 営業が0時をまたぐ日だけ渡す、翌日の予約。 */
  night?: RestaurantReservation[]
  /** 紙の空き時間をまとめるために使う、その日の営業時間。 */
  openingHours?: RestaurantOpeningHours | null
  /** その日の休業・貸切。 */
  closures?: ReadonlyArray<RestaurantClosure>
  /** 翌日の予約を読めなかった時だけ渡す、読み直しの操作。 */
  onNightRetry?: () => void
  tables: RestaurantTable[]
  courses?: RestaurantMenuItem[]
  day: Date
  isToday: boolean
  busy: boolean
  /** 定休日。空きマスから予約を入れさせない。 */
  closed?: boolean
  canWrite: boolean
  canManage?: boolean
  snapshotReady?: boolean
  source: string
  onSource: (value: string) => void
  onDay: (day: Date) => void
  onAdd: (preset: PhonePreset) => void
  /** 変更の窓（押さえの箱・卓を変える）。 */
  onOpen: (id: string) => void
  /** 予約の詳細の窓（予約の箱・詳細を見る。板 AjZhH）。 */
  onDetail: (id: string) => void
  /** 座席・卓管理と同じ確認窓で卓を停止する。 */
  onStopTable?: (tableId: string) => void
}) {
  const {selectedAccountId}=useAccount()
  const storeDevice = useIsStoreDevice()
  /* 前に飲食店だった店として開いた時は、空き枠から新しい予約を入れる口を出さない。 */
  const newLock=useNewBookingLockReason()
  const writeLockReason = usePermissionLockReason(canWrite, 'feature')
  const manageLockReason = usePermissionLockReason(canManage)
  const [axis,setAxis]=useState<ReservationAxis>(initialAxis)
  const floorState = useLedgerFloor(selectedAccountId,storeId)
  const { floor: primaryFloor, error: floorError, reload: reloadFloor } = floorState
  const rawFloors = useMemo(
    () => floorState.floors ?? (primaryFloor ? [primaryFloor] : null),
    [floorState.floors, primaryFloor],
  )
  const [selectedFloorId, setSelectedFloorId] = useState('')
  const [selectedTableId, setSelectedTableId] = useState('')
  const [selectionRevealSeq, setSelectionRevealSeq] = useState(0)
  const pendingRevealRef = useRef<{ tableId: string; seq: number } | null>(null)
  const sideRef = useRef<HTMLDivElement>(null)
  const handleSelectFloorTable = (tableId: string) => {
    setSelectedTableId(tableId)
    if (tableId) {
      setSelectionRevealSeq(prev => {
        const next = prev + 1
        pendingRevealRef.current = { tableId, seq: next }
        return next
      })
    } else {
      pendingRevealRef.current = null
    }
  }
  useEffect(() => {
    pendingRevealRef.current = null
    setSelectedFloorId('')
    setSelectedTableId('')
  }, [selectedAccountId, storeId])
  const live = useMemo(() => rows.filter((item) => !INACTIVE_STATUSES.includes(item.status)), [rows])
  const shown = useMemo(() => (source === 'all' ? live : live.filter((item) => reservationSourceKey(item) === source)), [live, source])
  const bookings = useMemo(() => shown.filter((item) => !isHold(item)), [shown])
  const countedBookings = useMemo(() => bookings.filter((item) => sameDay(new Date(item.starts_at), day)), [bookings, day])
  const holds = useMemo(() => shown.filter((item) => isHold(item) && sameDay(new Date(item.starts_at), day)), [shown, day])

  const entries = useMemo(() => shown.map(row => seatBoardEntry(row as unknown as Record<string,unknown>)), [shown])

  /* 日をまたいで営業する日だけ、翌日の明け方までの予約を盤の24時より後ろに続ける。 */
  const nextDayEntries = useMemo(() => overnightEntries(night.filter((item) => source === 'all' || reservationSourceKey(item) === source), toYmd(day)), [night, source, day])

  /* 結合予約の全卓を残し、時間の盤では卓番で並べる。 */
  const columns = useMemo(() => {
    // 翌日の明け方だけに使う停止中の卓も、時間の盤では行を残す。
    const used = new Set([...entries, ...(axis === 'resource' ? nextDayEntries : [])].flatMap(item => item.resourceIds))
    return tables.filter((table) => table.is_active || used.has(table.id)).sort(compareRestaurantTables)
  }, [tables, entries, nextDayEntries, axis])
  const visibleFloors = useMemo(
    () => rawFloors ? rawFloors.map(f => ({ ...f, tables: f.tables.filter(table => columns.some(column => column.id === table.id)) })) : undefined,
    [rawFloors, columns],
  )
  const visibleFloor = useMemo(
    () => visibleFloors ? (visibleFloors.find(f => f.id === selectedFloorId) ?? visibleFloors[0]) : undefined,
    [visibleFloors, selectedFloorId],
  )
  useEffect(() => {
    if (axis !== 'floor') {
      if (selectedTableId) setSelectedTableId('')
      return
    }
    if (selectedTableId && visibleFloor && !visibleFloor.tables.some(t => t.id === selectedTableId)) {
      setSelectedTableId('')
    }
  }, [axis, visibleFloor, selectedTableId])
  useEffect(() => {
    if (axis !== 'floor' || !selectedTableId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return
      setSelectedTableId('')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [axis, selectedTableId])
  const selectedTable = axis === 'floor' && selectedTableId
    ? columns.find(t => t.id === selectedTableId && (!visibleFloor || visibleFloor.tables.some(ft => ft.id === t.id))) ?? null
    : null
  useEffect(() => {
    const pending = pendingRevealRef.current
    if (!selectedTable || !pending || pending.tableId !== selectedTable.id || pending.seq !== selectionRevealSeq) return
    pendingRevealRef.current = null
    const el = sideRef.current
    if (!el || typeof el.scrollIntoView !== 'function') return
    if (!isCardHiddenBelowScreen(el)) return
    el.scrollIntoView({ behavior: scrollMotion(), block: 'nearest' })
  }, [selectedTable, selectionRevealSeq])
  const selectedTableBookings = useMemo(() => {
    if (!selectedTable) return []
    return shown
      .filter(item => sameDay(new Date(item.starts_at), day) && seatBoardEntry(item as unknown as Record<string, unknown>).resourceIds.includes(selectedTable.id))
      .sort((a, b) => compareInstant(a.starts_at, b.starts_at))
  }, [shown, day, selectedTable])
  const hidden = tables.filter((table) => !table.is_active && !columns.includes(table))

  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setTimeout(() => setNow(Date.now()), 1_800_000 - (now % 1_800_000))
    return () => window.clearTimeout(timer)
  }, [now])

  /* 次の予約：その日の残りから。無ければ（営業の後など）次の日以降の予約から出し、日付も書く。 */
  const next = useMemo(() => {
    const nowMs = isToday ? now : Date.parse(dayRange(day).from)
    const sorted = (list: RestaurantReservation[]) => list
      // これから来る予約だけ。来店中・退店済み・終了は「次の予約」に出さない。
      .filter((item) => !INACTIVE_STATUSES.includes(item.status) && !isHold(item) && !hasArrivedOrLeft(item) && new Date(item.starts_at).getTime() >= nowMs)
      .sort((a, b) => compareInstant(a.starts_at, b.starts_at))
    return sorted(bookings)[0] ?? sorted(later.filter((item) => source === 'all' || reservationSourceKey(item) === source))[0] ?? null
  }, [bookings, later, isToday, day, source, now])
  const nextOtherDay = next ? !sameDay(new Date(next.starts_at), day) : false

  const pending = countedBookings.filter((item) => item.status === 'pending')
  const allergyNotices = useMemo(
    () =>
      bookings
        .flatMap((item) => {
          const notice = resolveRowAllergyNotice(item, courses)
          return notice.needsTodayNotice ? [{ item, notice }] : []
        })
        .sort((a, b) => compareInstant(a.item.starts_at, b.item.starts_at)),
    [bookings, courses],
  )
  const tableById = new Map(tables.map((table) => [table.id, table]))

  /* 選んだ日の、これからの混む時間に空いている卓。 */
  const peak = useMemo(() => {
    const dayStart = Date.parse(dayRange(day).from)
    const sameDayRows = shown.filter((item) => sameDay(new Date(item.starts_at), day))
    let best = -1
    let bestSeats = 0
    for (const slot of Array.from({length:48},(_,i)=>i*30)) {
      if (dayStart + slot * 60_000 <= now) continue
      const seats = sameDayRows.filter((item) => minutesOf(item.starts_at) <= slot && minutesOf(item.ends_at) > slot).reduce((sum, item) => sum + item.guest_count, 0)
      if (seats > bestSeats) { best = slot; bestSeats = seats }
    }
    return best
  }, [shown, day, now])
  const freeAtPeak = peak < 0 ? [] : columns.filter((table) => table.is_active && !shown.some((item) => sameDay(new Date(item.starts_at), day) && !item.departed_at && seatBoardEntry(item as unknown as Record<string,unknown>).resourceIds.includes(table.id) && minutesOf(item.starts_at) <= peak && minutesOf(item.ends_at) > peak))

  const guests = countedBookings.reduce((sum, item) => sum + item.guest_count, 0)
  const lineCount = countedBookings.filter((item) => item.source === 'line').length
  const phoneCount = countedBookings.filter((item) => item.source === 'phone' || item.source === 'manual').length
  const mediaCount = countedBookings.length - lineCount - phoneCount
  const unseated = countedBookings.filter((item) => !item.departed_at && seatBoardEntry(item as unknown as Record<string,unknown>).resourceIds.length === 0).length
  const pendingSources = [...new Set(pending.map((item) => sourceName(item.source, item.entry_point)))].join('・')
  const sideId = useId()
  const { folded: sideFolded, toggle: toggleSide } = useTodayCheckFolded(selectedAccountId, 'restaurant', `reservations:${storeId}`)
  const canSideRail = useSideRail(sideRef)
  const sideRail = (storeDevice || canSideRail) && sideFolded
  const floorTableStates = useMemo<Record<string, FloorTableLiveState> | undefined>(() => {
    if (!storeDevice) return undefined
    const states: Record<string, FloorTableLiveState> = {}
    const sameDayShown = shown
      .filter((item) => sameDay(new Date(item.starts_at), day) && !item.departed_at && item.status !== 'completed')
      .sort((a, b) => compareInstant(a.starts_at, b.starts_at))
    for (const table of columns) {
      const tableItems = sameDayShown.filter((item) =>
        seatBoardEntry(item as unknown as Record<string, unknown>).resourceIds.includes(table.id),
      )
      if (tableItems.length === 0) continue
      const wide = (table.width ?? 80) >= 110
      const activeItem = tableItems.find(
        (item) => item.status === 'visited' || item.status === 'seated' || Boolean(item.arrived_at),
      )
      const pendingItem = tableItems.find((item) => item.status === 'pending' && !isHold(item))
      const confirmedItem = tableItems.find((item) => !isHold(item) && item.status !== 'pending')
      const holdItem = tableItems.find((item) => isHold(item))
      const chosen = activeItem ?? pendingItem ?? confirmedItem ?? holdItem
      if (!chosen) continue
      const allergy = resolveRowAllergyNotice(chosen, courses)
      const warningTone: FloorTableLiveState['warningTone'] =
        allergy.kind === 'danger'
          ? 'danger'
          : allergy.kind === 'friend_caution' || allergy.kind === 'unreadable'
            ? 'caution'
            : undefined
      if (activeItem) {
        states[table.id] = {
          status: 'active',
          timeLabel: wide ? `来店中 ${hm(activeItem.starts_at)}` : '来店中',
          customerLabel: shortFloorCustomerLabel(activeItem, wide),
          warningTone,
        }
      } else if (pendingItem) {
        states[table.id] = {
          status: 'attention',
          timeLabel: hm(pendingItem.starts_at),
          customerLabel: shortFloorCustomerLabel(pendingItem, wide),
          warningTone: 'danger',
        }
      } else if (confirmedItem) {
        states[table.id] = {
          status: 'reserved',
          timeLabel: hm(confirmedItem.starts_at),
          customerLabel: shortFloorCustomerLabel(confirmedItem, wide),
          warningTone,
        }
      } else if (holdItem) {
        states[table.id] = {
          status: 'hold',
          timeLabel: hm(holdItem.starts_at),
          customerLabel: '仮押さえ',
        }
      }
    }
    return states
  }, [storeDevice, shown, day, columns, courses])
  const { isOpen: sideOpen, setOpen: setSideOpen } = useTodayCheckOpen(selectedAccountId, 'restaurant', [], `reservations:${storeId}`, ['next', 'care', 'breakdown', 'links'])
  const nextSummary = next ? `${withHonorific(next.customer_name)}・${next.guest_count}名・${hm(next.starts_at)}` : 'この日の残りの予約はありません。'
  const careCount = pending.length + allergyNotices.length
  const careSummary = careCount ? `承認待ち ${pending.length}件・アレルギー ${allergyNotices.length}件` : '承認待ち・アレルギーはありません'
  const breakdown = `予約 ${formatNumber(countedBookings.length)}件・${guests}名 ／ LINE ${lineCount}・媒体 ${mediaCount}・電話 ${phoneCount} ／ 仮押さえ ${holds.length}枠`


  const dayHasNoReservations = useMemo(
    () => !live.some((item) => sameDay(new Date(item.starts_at), day)),
    [live, day],
  )
  const emptyFloorLead = source !== 'all' ? '条件に合う予約はありません' : '予約はまだありません'
  const emptyFloorHint = source !== 'all' ? '（予約元の条件を変えて確認してください）' : '（卓を押すとこの卓に予約を入れられます）'
  const emptyFloorNotice = axis === 'floor' && columns.length > 0 && shown.length === 0 ? (
    <Notice tone="info" compact title={`${emptyFloorLead}${emptyFloorHint}`}>
      <span>{emptyFloorLead}</span>
      <span>{emptyFloorHint}</span>
    </Notice>
  ) : null
  const stoppedTablesNotice = hidden.length > 0 ? (
    <Notice tone="warn">{stoppedTablesText(hidden, tables)}</Notice>
  ) : null
  const boardNotice = floorError ? (
    <ListState kind="error" title="座席表を読み込めませんでした" error={floorError} onRetry={reloadFloor} />
  ) : stoppedTablesNotice && emptyFloorNotice ? (
    <NoticeStack>
      {stoppedTablesNotice}
      {emptyFloorNotice}
    </NoticeStack>
  ) : (
    stoppedTablesNotice ?? emptyFloorNotice
  )

  return (
    <>
      <KpiBand data-restaurant-fusion>
        <KpiCard title={isToday ? "今日の予約" : "選んだ日の予約"} value={countedBookings.length} unit="件" detail={`${guests}名`} icon={<Inbox size={16} aria-hidden />} presentation="band" />
        <KpiCard title="承認待ち" value={pending.length} unit="件" detail={pendingSources || 'ありません'} valueTone={pending.length > 0 ? 'warning' : 'default'} icon={<Inbox size={16} aria-hidden />} presentation="band" />
        <KpiCard title="未配席" value={unseated} unit="件" detail={unseated === 0 ? 'すべて卓に入っています' : '卓の割当が必要'} valueTone={unseated > 0 ? 'warning' : 'default'} icon={<Inbox size={16} aria-hidden />} presentation="band" />
        <KpiCard title="仮押さえ" value={holds.length} unit="枠" detail={holds[0]?.note || holds[0]?.allergy_note || '期限付きの仮押さえ'} icon={<Inbox size={16} aria-hidden />} presentation="band" />
      </KpiBand>
      <div className={styles.todayColumns}>
        {/* 幅が狭いと「今日の確認」が盤の下へ回る。そこへ移るボタンは盤の日付の行の右（trailingToolbar）に出す。 */}
        <div className={styles.calendarWrap} role="region" aria-label={`${dayTitle(day)}の時間×卓`}>
        <ReservationBoard singleRowToolbar renderBody={axis==='floor'&&floorError ? ()=>null : columns.length===0 ? body=><>{shown.length===0 ? <LedgerEmpty noTables={tables.length===0} inactiveTables={tables.length>0&&columns.length===0} filtered={source!=='all'} canWrite={canWrite} busy={busy} onCreate={()=>onAdd({date:day})}/> : null}{columns.length===0&&shown.length===0 ? null : body}{columns.length===0&&shown.length>0 ? <Button presentation="restaurant" onClick={()=>onView('list')}>一覧で予約を見る</Button> : null}</> : undefined} axis={axis} onAxis={v=>{setAxis(v);if(v==='list')onView('list');else if(v==='month')onView('month')}} toolbar={<>
        <IconButton aria-label="前の日" onClick={() => onDay(addDays(day, -1))}><ChevronLeft size={16} aria-hidden="true" /></IconButton>
        <div className={styles.datePicker}><DateField aria-label="予約日" value={toYmd(day)} displayFormat="day" clearable={false} onChange={value => { if (value) onDay(new Date(`${value}T00:00:00+09:00`)) }} /></div>
        <IconButton aria-label="次の日" onClick={() => onDay(addDays(day, 1))}><ChevronRight size={16} aria-hidden="true" /></IconButton>
        <Button presentation="restaurant" onClick={() => onDay(new Date())} disabled={isToday} title={isToday ? '今日の予約を表示しています' : undefined}>今日</Button>

      </>} trailingToolbar={<>{!storeDevice ? <span className={styles.sideJumpRow}><Button presentation="restaurant" onClick={() => sideRef.current?.scrollIntoView({ behavior: scrollMotion(), block: 'start' })}>今日の確認を見る</Button></span> : null}<span className={styles.sourcePicker}>
          <SaveErrorField names={["source"]}><Select
            aria-label="予約元"
            size="full"
            value={source}
            onChange={onSource}
            options={[{ value: 'all', label: '予約元：すべて' }, ...Object.entries(SOURCE_LABEL).map(([value, label]) => ({ value, label: `予約元：${label}` }))]}
          /></SaveErrorField>
            </span></>} notice={onNightRetry && axis === 'resource' ? <NoticeStack>{boardNotice}<Notice tone="danger" action={<Button size="compact" onClick={onNightRetry}>もう一度読み込む</Button>}>最新の予約を読み込めませんでした。</Notice></NoticeStack> : boardNotice} floor={visibleFloor} floors={visibleFloors} onFloorChange={setSelectedFloorId} selectedFloorTableId={selectedTableId} onSelectFloorTable={handleSelectFloorTable} fitFloorScreen={axis === 'floor' && columns.length > 0 && dayHasNoReservations} defaultFitFloor={storeDevice} floorStatusLegend={storeDevice} floorTableStates={floorTableStates} hideMonthAxis={storeDevice} hidePrint={storeDevice} dates={[toYmd(day)]}
          nextDayEntries={nextDayEntries} openingHours={openingHours} closures={closures} onSlot={newLock || closed ? undefined : (tableId,startsAt)=>onAdd({date:day,time:hm(startsAt),tableId})} entries={entries}
          resourceNames={Object.fromEntries(columns.map(t=>[t.id,t.label?.trim() && t.label.trim() !== t.code ? `${t.code} ${t.label.trim()}` : t.code]))}
          resources={columns.map(t=>({id:t.id,label:t.code,groupLabel:t.join_group ? `結合 ${t.join_group}` : undefined,capacity:t.max_capacity,active:!!t.is_active}))}
          canWrite={canWrite} busy={busy} onOpen={onDetail}
          loadFreeTables={async(entry)=>{if(storeDevice){return computeStoreDeviceFreeTables(columns,live,{startsAt:entry.startsAt,endsAt:entry.endsAt,guestCount:entry.guestCount,excludeReservationId:entry.id}).map(t=>({id:t.id,code:t.code,label:t.label,minCapacity:t.min_capacity,maxCapacity:t.max_capacity,joinGroup:t.join_group}))}if(!selectedAccountId)throw new Error('アカウント未取得');const result=await restaurantTestApi.seatAvailability(selectedAccountId,{storeId:entry.scopeId,startsAt:entry.startsAt,endsAt:entry.endsAt,guestCount:entry.guestCount,excludeReservationId:entry.id});return result.data.tables}}
          onMove={async(id,move)=>{if(!selectedAccountId)throw new Error('アカウント未取得');try{await reservationBoardApi.move(selectedAccountId,id,move)}finally{onReload()}}}
          printContext={`${storeName??storeId} ／ ${source==='all'?'予約元：すべて':SOURCE_LABEL[source]??source} ／ 有効な予約・押さえ`} title={`${dayTitle(day)}の予約`}
          loadPrintEntries={selectedAccountId?()=>allBoardPages('seats',selectedAccountId,dayRange(day).from,dayRange(day).to,storeId).then(es=>es.filter(e=>!INACTIVE_STATUSES.includes(e.status)&&(source==='all'||reservationSourceKey(e)===source))):undefined}
        />
        </div>
        <div ref={sideRef} data-ledger-side="" className={styles.side}>
          {selectedTable ? (() => {
            const heading = formatSelectedTableHeading(selectedTable)
            const addLockedReason = !canWrite
              ? writeLockReason
              : newLock
                ? newLock
                : !selectedTable.is_active
                  ? '停止中の卓には予約を入れられません。'
                  : closed
                    ? 'お休みの日です。新しい予約は入れられません。'
                    : undefined
            const addDisabled = busy || (!canWrite && !writeLockReason)
            const stopLockedReason = !canManage
              ? manageLockReason
              : !selectedTable.is_active
                ? 'この卓はすでに停止中です。'
                : !snapshotReady
                  ? '卓の情報を確認しています。'
                  : undefined
            const stopDisabled = busy || (!canManage && !manageLockReason) || !onStopTable
            return (
              <Card layout="vertical" contentPadding="var(--space-20)" gap="var(--polish-space-field)" aria-labelledby="rs-selected-table-title">
                <div className={styles.sideHeader}>
                  <h3 id="rs-selected-table-title" className={styles.seatSideTitle} title={heading}>{heading}</h3>
                  {!selectedTable.is_active ? <StatusBadge tone="neutral">停止中</StatusBadge> : null}
                </div>
                <p className={styles.seatSideLabel}>{isToday ? '今日の予約' : `${dayShort(day)}の予約`}</p>
                {selectedTableBookings.length > 0 ? (
                  <ul className={styles.seatBookingList} aria-label={`${heading}の予約`}>
                    {selectedTableBookings.map((item) => {
                      const customer = tableBookingCustomerLabel(item)
                      const stay = formatStayDuration(item.starts_at, item.ends_at)
                      const courseSuffix = storeDevice && item.course_name?.trim() ? `・${item.course_name.trim()}` : ''
                      const meta = `${item.guest_count}名${stay ? `・${stay}` : ''}${courseSuffix}`
                      const bookingStatus = resolveTableBookingStatus(item)
                      const bookingAllergy = storeDevice ? resolveRowAllergyNotice(item, courses) : null
                      const seatAllergyText =
                        bookingAllergy?.kind === 'danger'
                          ? `アレルギー：${bookingAllergy.combinedValues.join('・')}`
                          : bookingAllergy?.kind === 'friend_caution'
                            ? bookingAllergy.friendCautionText
                            : bookingAllergy?.kind === 'unreadable'
                              ? bookingAllergy.unreadableText
                              : ''
                      return (
                        <li
                          key={item.id}
                          className={styles.seatBookingItem}
                          onClick={() => onDetail(item.id)}
                        >
                          <span className={styles.seatBookingTime}>{hm(item.starts_at)}</span>
                          <div className={styles.seatBookingBody}>
                            <RowNameButton
                              title={customer}
                              onClick={(event) => {
                                event.stopPropagation()
                                onDetail(item.id)
                              }}
                            >
                              {customer}
                            </RowNameButton>
                            <span className={styles.seatBookingMeta} title={meta}>{meta}</span>
                            {seatAllergyText ? (
                              <span data-seat-allergy={bookingAllergy?.kind === 'danger' ? 'danger' : 'caution'}>
                                {seatAllergyText}
                              </span>
                            ) : null}
                          </div>
                          <StatusBadge tone={bookingStatus.tone}>{bookingStatus.label}</StatusBadge>
                        </li>
                      )
                    })}
                  </ul>
                ) : (
                  <>
                    <p className={styles.sideText}>{isToday ? 'この卓の今日の予約はありません。' : 'この卓の予約はありません。'}</p>
                    <div className={styles.seatSideDivider} />
                  </>
                )}
                {!storeDevice || canWrite ? (
                  <div className={styles.seatSideActions}>
                    <Button
                      fullWidth
                      disabled={addDisabled}
                      lockedReason={addLockedReason}
                      onClick={() => {
                        if (!canWrite || busy || newLock || closed || !selectedTable.is_active) return
                        onAdd({ date: day, tableId: selectedTable.id })
                      }}
                    >
                      この卓に予約を入れる
                    </Button>
                    {!storeDevice ? (
                      <div className={styles.seatStopWrap}>
                        <Button
                          variant="text"
                          textTone="quiet"
                          disabled={stopDisabled}
                          lockedReason={stopLockedReason}
                          onClick={() => {
                            if (!canManage || busy || !selectedTable.is_active || !snapshotReady) return
                            onStopTable?.(selectedTable.id)
                          }}
                        >
                          この卓を止める
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </Card>
            )
          })() : (
          <Card className={sideRail ? rail.rail : undefined} data-today-rail={sideRail || undefined} layout="vertical" contentPadding="var(--polish-space-card)" gap="var(--polish-space-card)" aria-labelledby="rs-next-title">
            <div className={sideRail ? rail.head : styles.sideHeader}><h3 id="rs-next-title">今日の確認</h3>
              {sideFolded && !sideRail && next ? <StatusBadge tone="danger" size="micro" dot={false}>次の予約 1</StatusBadge> : null}
              {sideFolded && !sideRail && careCount > 0 ? <StatusBadge tone="danger" size="micro" dot={false}>{`注意 ${careCount}`}</StatusBadge> : null}
              {sideFolded && !sideRail && countedBookings.length > 0 ? <StatusBadge tone="danger" size="micro" dot={false}>{`予約 ${countedBookings.length}`}</StatusBadge> : null}
              {sideRail ? <>
                <IconButton aria-label="今日の確認を開く" aria-expanded={false} aria-controls={sideId} onClick={toggleSide}><ChevronLeft size={16} aria-hidden="true" /></IconButton>
                {careCount > 0 ? <span className={rail.count}><ErrorCountBadge count={careCount} name={`確認が要るもの ${careCount}件`} /></span> : null}
              </> : storeDevice ? (
                <IconButton variant="plain" aria-label="今日の確認を畳む" aria-expanded={!sideFolded} aria-controls={sideId} onClick={toggleSide}><ChevronRight size={18} aria-hidden="true" /></IconButton>
              ) : <DisclosureToggle open={!sideFolded} controls={sideId} onToggle={toggleSide} subject="今日の確認" />}
            </div>
            <div id={sideId} hidden={sideFolded}>
              <DisclosureItem title="次の予約" summary={nextSummary} empty={!next} open={sideOpen('next')} onOpenChange={value => setSideOpen('next', value)}>
                <p className={styles.sideText}>{nextOtherDay ? '次の日以降の予約' : isToday ? '今日これからの予約' : '選んだ日の次の予約'}</p>
                {next ? <><div className={styles.nextBox}>
                  <p className={styles.nextName}>{`${withHonorific(next.customer_name)}・${next.guest_count}名`}</p>
                  <p className={styles.nextMeta}>{`${nextOtherDay ? `${mdWeek(new Date(next.starts_at))} ` : ''}${hm(next.starts_at)}〜${hm(next.ends_at)}・${next.table_id ? tableById.get(next.table_id)?.code ?? next.table_label : '未配席'}・${shortCourse(next.course_name)}`}</p>
                </div><div className={styles.nextActions}><ReservationSource value={next.source} entryPoint={next.entry_point} note={next.note}/><Button presentation="restaurant" onClick={() => onDetail(next.id)}>詳細を見る</Button></div></> : <p className={styles.sideText}>{nextSummary}</p>}
              </DisclosureItem>
              <DisclosureItem title={isToday ? '今日 気をつけること' : '気をつけること'} summary={careSummary} empty={!careCount} tone={careCount ? 'warning' : undefined} open={sideOpen('care')} onOpenChange={value => setSideOpen('care', value)}>
                <p className={styles.sideText}>{pending.length > 0 ? `・承認待ちが ${formatNumber(pending.length)} 件（${pending.map((item) => `${withHonorific(pendingCustomerLabel(item.customer_name))}・${sourceName(item.source, item.entry_point)}`).join('、')}）` : '・承認待ちはありません'}</p>
                <ReservationAllergyTodayList
                  items={allergyNotices.map(({ item, notice }) => ({
                    id: item.id,
                    heading: `${hm(item.starts_at)} ${withHonorific(item.customer_name, 'さま')}・${formatNumber(item.guest_count)}名`,
                    notice,
                  }))}
                />
                {peak >= 0 ? <p className={styles.sideText}>{freeAtPeak.length === 0 ? `・${slotLabel(peak)} に空いている卓はありません` : freeTablesLine(slotLabel(peak), freeAtPeak)}</p> : null}
              </DisclosureItem>
              <DisclosureItem title={`${dayShort(day)}の内訳`} summary={breakdown} empty={!countedBookings.length && !holds.length} open={sideOpen('breakdown')} onOpenChange={value => setSideOpen('breakdown', value)}><p className={styles.sideText}>{breakdown}</p></DisclosureItem>
              {!storeDevice ? (
                <DisclosureItem title="つながる先" summary="関連する画面を開く" open={sideOpen('links')} onOpenChange={value => setSideOpen('links', value)}>
                  <div className={styles.sideLinks}><Link className={styles.sideLink} href="/restaurant-test/inventory">予約枠・在庫 → 時間帯ごとの空き</Link>
                  <Link className={styles.sideLink} href="/restaurant-test/tables">座席・卓管理 → 卓の結合・停止</Link>
                  <Link className={styles.sideLink} href="/restaurant-test/line-followup">LINE来店フォロー → 前日・当日のご案内</Link></div>
                </DisclosureItem>
              ) : null}
            </div>
          </Card>
          )}
        </div>
      </div>
    </>
  )
}

/** 承認待ち一覧の短い呼び名。「見本 鈴木」のように先頭が「見本」で後ろが苗字のときは「見本 鈴木」まで残す。 */
function pendingCustomerLabel(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length >= 2 && parts[0] === '見本' && !/^\d+$/.test(parts[1]!)) {
    return `${parts[0]} ${parts[1]}`
  }
  return parts[0] ?? name
}

/** 来店中・退店済み・終了の予約。 */
function hasArrivedOrLeft(item: RestaurantReservation) {
  return Boolean(item.arrived_at || item.departed_at) || ['visited', 'seated', 'completed', 'done'].includes(item.status)
}

/** 空いている卓の1行。多いときは数と先頭の6卓だけにして、ほかは数で書く。 */
export function freeTablesLine(time: string, free: { code: string; max_capacity: number }[]) {
  const shown = free.slice(0, 6).map((table) => `${table.code}（${table.max_capacity}名）`).join('・')
  if (free.length === 1) return `・${time} に空いているのは ${shown}だけ`
  if (free.length <= 6) return `・${time} に空いているのは ${shown}`
  return `・${time} に空いている卓は ${free.length}卓：${free.slice(0, 6).map((table) => table.code).join('・')} ほか${free.length - 6}卓`
}
