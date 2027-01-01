'use client'

import { usePhoneVisitHint } from './use-phone-visit-hint'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { missingInputsReason } from '@/lib/required-input-reason'
import { normalizePhone, phoneProblem, type RestaurantReservationAllergy, type RestaurantOpeningDay } from '@line-crm/shared'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import DateField from '@/components/shared/date-field'
import { TimeField } from '@/components/shared/date-time-field'
import Dialog from '@/components/shared/dialog'
import { Field, FieldError } from '@/components/shared/form-controls'
import FriendMatchRow from '@/components/shared/friend-match-row'
import NumberField from '@/components/shared/number-field'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import SegmentedControl from '@/components/shared/segmented'
import EntitySelect, { type EntitySelectOption } from '@/components/shared/entity-select'
import { TextArea, TextField } from '@/components/shared/text-field'
import Toggle from '@/components/shared/toggle'
import ReservationAllergySelect from '@/components/shared/reservation-allergy-select'
import { getApiErrorCode } from '@/lib/api'
import { compareRestaurantTables } from '@/lib/restaurant-table-order'
import { restaurantTestApi, type RestaurantMenuItem, type RestaurantReservation, type RestaurantTable } from '@/lib/restaurant-test-api'
import { useFormErrors } from '@/lib/use-form-errors'
import CoursePeriodNotice from '../booking-kit/course-period-notice'
import { DialogNote } from '../booking-kit/parts'
import { phoneReservationFailure } from '../booking-kit/phone-error'
import { phoneReservationInputReason } from '../booking-kit/phone-required'
import { tableCapacityReason, type RestaurantTableDefinition } from '../booking-kit/table-definition'
import styles from './front-desk.module.css'
import { STAY_MINUTES, freeTables, openTimes, startOf, tableBusy, toYmd } from './slots'
import { WALK_IN_NOTE } from './walk-in'

/*
 * ★V8 飲食店の共通「予約を入れる」ダイアログ（幅 560）。
 * 予約台帳の主ボタン・時間×卓の空きマス・飲食店ダッシュボードから同じ窓を開き、
 * 経路（電話／来店（ウォークイン）／その他）・日時・人数・卓・名前・電話番号を1画面で入れて保存する。
 */

export type ReservationRoute = 'phone' | 'walk_in' | 'other'

export type ReservationCreatePreset = {
  date?: string
  time?: string
  tableId?: string
  route?: ReservationRoute
}

export type ReservationCreateSubmitInput = {
  storeId: string
  source: 'phone' | 'manual'
  entryPoint: 'other' | null
  customerName: string
  customerPhone: string | null
  lineUid: string | null
  guestCount: number
  startsAt: string
  endsAt: string
  tableId: string | null
  note: string | null
  staffMemo?: string
  notifyLine: boolean
  allergies?: RestaurantReservationAllergy[]
  courseId?: string | null
}

export type ReservationCreateResult = {
  lineFailed: boolean
}

type MatchedFriend = { name: string; phone: string; lineUid: string }

const MAX_GUESTS = 100
const ROUTE_OPTIONS: { value: ReservationRoute; label: string }[] = [
  { value: 'phone', label: '電話' },
  { value: 'walk_in', label: '来店（ウォークイン）' },
  { value: 'other', label: 'その他' },
]

function parseGuestCount(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  if (!Number.isInteger(value) || value < 1 || value > MAX_GUESTS) return null
  return value
}

function defaultGuestsForTable(tables: RestaurantTable[], selectedTableId?: string): string {
  if (!selectedTableId || selectedTableId === 'auto') return '2'
  const found = tables.find((t) => t.id === selectedTableId)
  if (!found) return '2'
  const min = Number.isFinite(found.min_capacity) && found.min_capacity > 0 ? Math.trunc(found.min_capacity) : 1
  const max = Number.isFinite(found.max_capacity) && found.max_capacity >= min ? Math.trunc(found.max_capacity) : MAX_GUESTS
  return String(Math.min(Math.max(2, min), max))
}

/** 卓の表示名（「コード・人数」の形。例：T2・2人卓）。 */
export function tableOptionLabel(table: Pick<RestaurantTable, 'code' | 'label' | 'max_capacity'>): string {
  const capacity = Number.isFinite(table.max_capacity) && table.max_capacity > 0 ? Math.trunc(table.max_capacity) : null
  if (capacity !== null) return `${table.code}・${capacity}人卓`
  const label = typeof table.label === 'string' ? table.label.trim() : ''
  return label && label !== table.code ? `${table.code}・${label}` : table.code
}

function tableFitsGuests(table: RestaurantTable, guests: number | null): boolean {
  if (guests === null) return true
  return Number.isFinite(table.min_capacity)
    && Number.isFinite(table.max_capacity)
    && table.min_capacity <= guests
    && table.max_capacity >= guests
}

function isTableOverlapError(caught: unknown): boolean {
  return getApiErrorCode(caught) === 'table_conflict'
}

export default function ReservationCreateDialog({
  open,
  accountId,
  allergyAccountId = null,
  storeId,
  storeName,
  staffRole,
  lockedReason,
  tableDefinition,
  tables,
  courses = [],
  preset,
  busy: externalBusy = false,
  onClose,
  onSaved,
  onSubmit,
}: {
  open: boolean
  accountId: string
  allergyAccountId?: string | null
  storeId: string
  storeName?: string
  staffRole?: string | null
  lockedReason?: string
  tableDefinition?: RestaurantTableDefinition
  tables: RestaurantTable[]
  courses?: RestaurantMenuItem[]
  preset?: ReservationCreatePreset | null
  busy?: boolean
  onClose: () => void
  onSaved?: (result: ReservationCreateResult) => void
  onSubmit?: (input: ReservationCreateSubmitInput) => Promise<ReservationCreateResult>
}) {
  const canConfigure = staffRole === 'owner' || staffRole === 'admin'
  const canWrite = (canConfigure || staffRole === 'staff') && !lockedReason
  const effectiveLock = lockedReason ?? (staffRole !== null && staffRole !== undefined && !(canConfigure || staffRole === 'staff') ? PERMISSION_LOCK_REASON.viewer : undefined)
  const hoursHref = '/restaurant-test/google?tab=hours'
  const saveErrors = useSaveFormErrors()

  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (!open) return
    const refresh = () => setNow(new Date())
    refresh()
    const timer = setInterval(refresh, 30_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [open])

  const [route, setRoute] = useState<ReservationRoute>('phone')
  const [date, setDate] = useState(() => preset?.date || toYmd(new Date()))
  const [time, setTime] = useState(() => preset?.time || '')
  const [timeTouched, setTimeTouched] = useState(() => Boolean(preset?.time))
  const [autoTime, setAutoTime] = useState('')
  const [guestsInput, setGuestsInput] = useState(() => defaultGuestsForTable(tables, preset?.tableId))
  const [tableId, setTableId] = useState(() => preset?.tableId || 'auto')
  const [courseId, setCourseId] = useState('')
  const activeCourses = courses.filter(course => course.store_id === storeId && course.kind === 'course' && course.status === 'active')
  const course = activeCourses.find(course => course.id === courseId)
  const durationMinutes = course?.duration_minutes && course.duration_minutes > 0 ? course.duration_minutes : STAY_MINUTES
  const [allergies, setAllergies] = useState<RestaurantReservationAllergy[]>([])
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [friends, setFriends] = useState<MatchedFriend[]>([])
  const [memo, setMemo] = useState('')
  const pastVisit = usePhoneVisitHint(open, accountId, storeId, phone)
  const [friend, setFriend] = useState<MatchedFriend | null>(null)
  const [notifyTarget, setNotifyTarget] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [serverConflict, setServerConflict] = useState<{ scopeKey: string; time: string; tableId: string } | null>(null)
  const busy = externalBusy || submitting

  const initialRef = useRef({
    route: 'phone' as ReservationRoute,
    date: '',
    time: '',
    guestsInput: '2',
    tableId: 'auto',
  })

  const submitSessionRef = useRef(0)
  useEffect(() => {
    submitSessionRef.current += 1
    /* 前の保存の終わりは世代が違うため印を消さない。開閉・店の切り替えのたびにここで戻す。 */
    setSubmitting(false)
    setNotifyTarget(null)
  }, [open, accountId, storeId])

  const notifyKey = JSON.stringify([accountId, storeId, route, friend?.lineUid])
  const canOfferLineNotice = Boolean(friend?.lineUid) && route !== 'walk_in'
  const notify = canOfferLineNotice && notifyTarget === notifyKey
  const setNotify = (next: boolean) => setNotifyTarget(next ? notifyKey : null)

  const [hoursAttempt, setHoursAttempt] = useState(0)
  const [dayAttempt, setDayAttempt] = useState(0)
  const [hoursFailure, setHoursFailure] = useState('')
  const [dayFailure, setDayFailure] = useState('')
  const scopeKey = JSON.stringify([accountId, storeId, date])
  const [hoursData, setHoursData] = useState<{ key: string; hours: RestaurantOpeningDay[] | null } | null>(null)
  const hoursReady = Boolean(open && accountId && storeId && date && hoursData?.key === scopeKey)
  const hours = hoursReady ? hoursData!.hours : null
  const [dayData, setDayData] = useState<{ key: string; rows: RestaurantReservation[] } | null>(null)
  const dayReady = Boolean(open && accountId && storeId && date && dayData?.key === scopeKey)
  const dayRows = useMemo(() => (dayReady && dayData ? dayData.rows : []), [dayReady, dayData])

  const parsedGuests = parseGuestCount(guestsInput)
  const rawNumericGuests = /^\d+$/.test(guestsInput.trim()) ? Number(guestsInput.trim()) : 0
  const capacityGuests = parsedGuests ?? (rawNumericGuests > 0 ? rawNumericGuests : 2)
  const capacityReason = tableCapacityReason(tableDefinition, accountId, storeId, tables, capacityGuests)

  const fields = useFormErrors()

  const presetKey = JSON.stringify([preset?.date ?? '', preset?.time ?? '', preset?.tableId ?? '', preset?.route ?? ''])
  useEffect(() => {
    if (!open) return
    const currentToday = toYmd(new Date())
    const nextRoute: ReservationRoute = preset?.route ?? 'phone'
    const nextDate = preset?.date || currentToday
    const nextTime = preset?.time || ''
    const nextTableId = preset?.tableId || 'auto'
    const nextGuests = defaultGuestsForTable(tables, preset?.tableId)
    fields.reset()
    saveErrors.reset()
    setNow(new Date())
    setRoute(nextRoute)
    setDate(nextDate)
    setTime(nextTime)
    setTimeTouched(Boolean(nextTime))
    setAutoTime('')
    setGuestsInput(nextGuests)
    setTableId(nextTableId)
    setCourseId('')
    setAllergies([])
    setName('')
    setPhone('')
    setMemo('')
    setFriends([])
    setFriend(null)
    setNotifyTarget(null)
    setError('')
    setServerConflict(null)
    initialRef.current = {
      route: nextRoute,
      date: nextDate,
      time: nextTime,
      guestsInput: nextGuests,
      tableId: nextTableId,
    }
  }, [open, accountId, storeId, allergyAccountId, presetKey]) // eslint-disable-line react-hooks/exhaustive-deps -- 開いた時点と店舗切替で初期化する

  useEffect(() => {
    let current = true
    setHoursData(null)
    setHoursFailure('')
    if (!open || !accountId || !storeId || !date) return
    void restaurantTestApi.openingHours(accountId, storeId, date)
      .then((res) => {
        if (!current) return
        if (res.data.hours === undefined) setHoursFailure(scopeKey)
        else setHoursData({ key: scopeKey, hours: res.data.hours })
      })
      .catch(() => {
        if (current) setHoursFailure(scopeKey)
      })
    return () => { current = false }
  }, [open, accountId, storeId, date, scopeKey, hoursAttempt])

  useEffect(() => {
    let current = true
    setDayData(null)
    setDayFailure('')
    if (!open || !accountId || !storeId || !date) return
    void restaurantTestApi.reservationsDay(accountId, storeId, date)
      .then((res) => {
        if (!current) return
        setDayData({ key: scopeKey, rows: Array.isArray(res.data?.reservations) ? res.data.reservations : [] })
      })
      .catch(() => {
        if (current) setDayFailure(scopeKey)
      })
    return () => { current = false }
  }, [open, accountId, storeId, date, scopeKey, dayAttempt])

  useEffect(() => {
    let current = true
    const digits = normalizePhone(phone)
    setFriends([])
    if (!open || !accountId || !storeId || digits.length < 4) return
    const timer = setTimeout(() => {
      void restaurantTestApi.customerSearch(accountId, storeId, digits)
        .then((res) => {
          if (!current) return
          setFriends(res.data.filter((c) => c.lineUid).map((c) => ({ name: c.name, phone: c.phone || '', lineUid: c.lineUid || '' })))
        })
        .catch(() => { /* 候補が取れないときは手入力のままにする */ })
    }, 250)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [open, accountId, storeId, phone])

  const availableSlots = useMemo(() => (date && hours ? openTimes(date, hours, now, durationMinutes) : []), [date, hours, now, durationMinutes])
  const [hoursYear, hoursMonth, hoursDay] = date.split('-').map(Number)
  const hoursWeekday = hoursYear && hoursMonth && hoursDay ? new Date(Date.UTC(hoursYear, hoursMonth - 1, hoursDay)).getUTCDay() : -1
  const closedDay = Boolean(hours && hoursWeekday >= 0 && !hours.find((d) => d.weekday === hoursWeekday)?.periods.length)

  /* 時刻が指定されていない状態で開いた時は、営業時間と予約が読めた時点で最初の空き枠を初期値に入れる。 */
  useEffect(() => {
    if (!open || timeTouched || !hours || !dayReady || availableSlots.length === 0) return
    const guestForPick = parsedGuests ?? 2
    const firstFree = availableSlots.find((slot) => freeTables(tables, guestForPick, startOf(date, slot), dayRows, now.getTime(), durationMinutes).length > 0) ?? availableSlots[0] ?? ''
    if (firstFree && firstFree !== time) {
      setTime(firstFree)
      setAutoTime(firstFree)
    }
  }, [open, timeTouched, hours, dayReady, availableSlots, parsedGuests, tables, date, dayRows, time, now, durationMinutes])

  const slotStart = useMemo(() => (date && time ? startOf(date, time) : Number.NaN), [date, time])
  const occupiedTableIds = useMemo(() => {
    const occupied = new Set<string>()
    if (dayReady && Number.isFinite(slotStart)) {
      const slotEnd = slotStart + durationMinutes * 60_000
      for (const item of tables) {
        if (tableBusy(item.id, slotStart, slotEnd, dayRows, now.getTime())) {
          occupied.add(item.id)
        }
      }
    }
    if (serverConflict && serverConflict.scopeKey === scopeKey && serverConflict.time === time) {
      occupied.add(serverConflict.tableId)
    }
    return occupied
  }, [dayReady, slotStart, tables, dayRows, now, serverConflict, scopeKey, time, durationMinutes])

  const candidates = useMemo(
    () => (time && date && parsedGuests
      ? freeTables(tables, parsedGuests, startOf(date, time), dayRows, now.getTime(), durationMinutes).filter((t) => !occupiedTableIds.has(t.id))
      : []),
    [tables, parsedGuests, time, date, dayRows, now, occupiedTableIds, durationMinutes],
  )

  const sortedCandidates = useMemo(() => [...candidates].sort(compareRestaurantTables), [candidates])
  const activeSortedTables = useMemo(() => tables.filter((t) => t.is_active).sort(compareRestaurantTables), [tables])
  const explicitTable = tableId !== 'auto' ? tables.find((t) => t.id === tableId) ?? null : null
  const explicitTableOccupied = Boolean(explicitTable && occupiedTableIds.has(explicitTable.id))
  const explicitTableValid = Boolean(explicitTable && !explicitTableOccupied && candidates.some((t) => t.id === explicitTable.id))
  const chosenTable = tableId === 'auto'
    ? candidates[0] ?? null
    : explicitTableValid
      ? explicitTable
      : null

  const tableOptions = useMemo<EntitySelectOption[]>(() => {
    const base: EntitySelectOption[] = [{ value: 'auto', label: '自動で入れる（空いている卓）' }]
    const seen = new Set<string>(['auto'])
    const list = [...activeSortedTables]
    if (tableId !== 'auto' && !list.some((t) => t.id === tableId)) {
      const extra = tables.find((t) => t.id === tableId)
      if (extra) list.push(extra)
    }
    for (const item of list) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      const label = tableOptionLabel(item)
      if (!item.is_active) {
        base.push({ value: item.id, label, disabled: true, hint: '停止中' })
      } else if (occupiedTableIds.has(item.id)) {
        base.push({ value: item.id, label, disabled: true, hint: 'この時間は別の予約があります' })
      } else if (dayReady && time && !tableFitsGuests(item, parsedGuests)) {
        const capNote = item.min_capacity === item.max_capacity
          ? `${item.max_capacity}名用`
          : `${item.min_capacity}〜${item.max_capacity}名用`
        base.push({ value: item.id, label, disabled: true, hint: capNote })
      } else {
        base.push({ value: item.id, label })
      }
    }
    if (tableId !== 'auto' && !seen.has(tableId)) {
      base.push({ value: tableId, label: tableId, disabled: true })
    }
    return base
  }, [activeSortedTables, tableId, tables, occupiedTableIds, dayReady, time, parsedGuests])

  const validTime = Boolean(date && time && hours && openTimes(date, hours, now, durationMinutes).includes(time))
  const tableConflictMessage = explicitTableOccupied
    ? `${explicitTable?.code ?? '選択した卓'} はこの時間に別の予約があります`
    : null

  fields.define('date', '日にち', () => (date ? null : '日にちを選んでください。'), { required: true })
  fields.define('time', '時間', () => {
    if (!date) return null
    if (!time) return '時間を選んでください。'
    if (hours && !validTime) return '営業時間内の時間を選んでください。'
    if (dayReady && parsedGuests && tableId === 'auto' && candidates.length === 0) {
      return 'この時間に人数が入る空いた卓がありません。時間か人数を変えてください。'
    }
    return null
  }, { required: true })
  fields.define('guests', '人数', () => {
    if (!guestsInput.trim()) return '人数を入れてください。'
    if (parsedGuests === null) return `1〜${MAX_GUESTS}名の整数で入れてください。`
    return null
  }, { required: true })
  fields.define('table', '卓', () => {
    if (tableId === 'auto' || !dayReady || !time) return null
    if (tableConflictMessage) return tableConflictMessage
    if (parsedGuests && !explicitTableValid) return '選んだ卓はこの時間・人数では使えません。別の卓か「自動で入れる」を選んでください。'
    return null
  })
  fields.define('name', 'お名前', () => (name.trim() ? null : 'お名前を入れてください。'), { required: true })
  fields.define('phone', '電話番号', () => phoneProblem(phone) || null)
  fields.define('course', 'コース', () => courseId && !course ? 'コースを選び直してください。' : null, { required: false })

  const describedBy = (key: string) => (fields.invalid(key) ? `rc-${key}-error` : undefined)

  const requiredInputs = [
    { label: '日にち', value: date },
    { label: '時間', value: time },
    { label: '人数', value: guestsInput },
    { label: 'お名前', value: name },
  ]
  const inputReason = phoneReservationInputReason(requiredInputs)
  /*
   * 押せる保存：必須が空でも［予約を入れる］を押せ、押すと入れずに足りない欄を赤くして移り、
   * 「保存できません。〜を入れてください。」を出す。営業時間・コース・休み・空き時間・卓・権限は今までどおり押せない形。
   */
  const confirmMissingInput = { reason: inputReason ? missingInputsReason(requiredInputs) : null, onPress: () => { fields.submit() } }

  const chooseFriend = (item: MatchedFriend | null) => {
    setNotifyTarget(null)
    setFriend(item)
    if (item) setName(item.name)
  }

  const effectiveInitialTime = initialRef.current.time || autoTime
  const dirty = route !== initialRef.current.route
    || date !== initialRef.current.date
    || time !== effectiveInitialTime
    || guestsInput !== initialRef.current.guestsInput
    || tableId !== initialRef.current.tableId
    || courseId !== ''
    || name !== ''
    || memo.trim() !== ''
    || phone !== ''
    || notify || allergies.length > 0

  const liveSlotRef = useRef({ scopeKey, time, guestsInput, tableId })
  liveSlotRef.current = { scopeKey, time, guestsInput, tableId }

  const save = async () => {
    setError('')
    saveErrors.reset()
    setServerConflict(null)
    if (!canWrite || busy) return
    if (fields.submit().length > 0) return
    const currentNow = new Date()
    if (toYmd(now) !== toYmd(currentNow) || date < toYmd(currentNow)) {
      setNow(currentNow)
      setError('日付が変わりました。予約日時を確認してください。')
      return
    }
    if (!dayReady || !hours || !date || !time || !parsedGuests || !openTimes(date, hours, currentNow, durationMinutes).includes(time) || !chosenTable) return

    const submittedSlot = { scopeKey, time, guestsInput, tableId }
    const submittedTableId = chosenTable.id
    const startsAt = new Date(startOf(date, time))
    const payload: ReservationCreateSubmitInput = {
      storeId,
      ...(courseId ? { courseId } : {}),
      source: route === 'phone' ? 'phone' : 'manual',
      entryPoint: route === 'other' ? 'other' : null,
      customerName: name.trim(),
      customerPhone: normalizePhone(phone) || null,
      lineUid: friend?.lineUid || null,
      guestCount: parsedGuests,
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + durationMinutes * 60_000).toISOString(),
      tableId: submittedTableId,
      note: route === 'walk_in' ? WALK_IN_NOTE : null,
      notifyLine: canOfferLineNotice && notify,
      ...(allergies.length ? { allergies } : {}),
      ...(memo.trim() ? { staffMemo: memo.trim() } : {}),
    }

    const session = submitSessionRef.current
    setSubmitting(true)
    try {
      const result = onSubmit
        ? await onSubmit(payload)
        : await restaurantTestApi.createReservation(accountId, payload).then((res) => ({
          lineFailed: payload.notifyLine && !res.data.lineNotice.sent,
        }))
      if (session !== submitSessionRef.current) return
      onSaved?.(result)
    } catch (caught) {
      if (session !== submitSessionRef.current) return
      const current = liveSlotRef.current
      const sameSlot = current.scopeKey === submittedSlot.scopeKey
        && current.time === submittedSlot.time
        && current.guestsInput === submittedSlot.guestsInput
        && current.tableId === submittedSlot.tableId
      if (sameSlot && isTableOverlapError(caught)) {
        if (submittedSlot.tableId === 'auto') setTableId(submittedTableId)
        setServerConflict({ scopeKey: submittedSlot.scopeKey, time: submittedSlot.time, tableId: submittedTableId })
        void restaurantTestApi.reservationsDay(accountId, storeId, date)
          .then((res) => {
            if (session !== submitSessionRef.current || liveSlotRef.current.scopeKey !== submittedSlot.scopeKey) return
            if (Array.isArray(res.data?.reservations)) {
              setDayData({ key: submittedSlot.scopeKey, rows: res.data.reservations })
            }
          })
          .catch(() => { /* 最新一覧の再取得に失敗しても重複表示は保つ */ })
        return
      }
      if (!isTableOverlapError(caught)) {
        const fieldFailure = saveErrors.capture(caught)
        if (!fieldFailure) {
          setError(phoneReservationFailure(caught, staffRole) || describeApiFailure(caught, '保存'))
        }
      }
    } finally {
      if (session === submitSessionRef.current) setSubmitting(false)
    }
  }

  const onFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void save()
  }

  /* 時間の困りごとは時間の欄の下だけに出す。保存ボタンの下や読み上げの説明で、同じ理由をくり返さない。 */
  const noFreeTable = validTime && dayReady && parsedGuests !== null && tableId === 'auto' && candidates.length === 0
  const timeMessage = fields.error('time')
    ?? (time && hours && !validTime ? '営業時間内の時間を選んでください。'
      : noFreeTable ? 'この時間に人数が入る空いた卓がありません。時間か人数を変えてください。' : undefined)
  const guestsInvalid = Boolean(guestsInput.trim()) && parsedGuests === null
  const guestsReason = guestsInvalid && !fields.error('guests')
    ? `人数は1〜${MAX_GUESTS}名の整数で入れてください。`
    : undefined
  const tableFieldHasMessage = Boolean(tableConflictMessage || fields.error('table'))
  const tableReason = tableFieldHasMessage
    ? undefined
    : tableId !== 'auto' && dayReady && time && parsedGuests && !explicitTableValid
      ? '選んだ卓はこの時間・人数では使えません。'
      : undefined

  const disabledReason = hoursFailure === scopeKey || (hoursReady && hours === null)
    ? '営業時間を確認してください。'
    : courseId && !course
      ? 'コースを選び直してください。'
    : closedDay
      ? 'この曜日は休みです。'
      : (!dayReady || !hours ? '営業時間と予約を確認しています。' : timeMessage ? undefined : guestsReason || tableReason)

  /* 営業時間の失敗・休み・選んだ日の読み込み中・営業時間外の時間・人数の形式範囲外・コース・卓は今までどおり押せない形。日付・時間・人数などが空なら不足として押せる。 */
  const confirmDisabled = canWrite && (
    hoursFailure === scopeKey
    || (hoursReady && hours === null)
    || closedDay
    || (Boolean(date) && (!dayReady || !hours))
    || (Boolean(time) && !validTime)
    || guestsInvalid
    || Boolean(courseId && !course)
    || (!inputReason && !guestsInvalid && !chosenTable)
  )

  return (
    <SaveErrorScope errors={saveErrors}>
      <Dialog
        open={open}
        designWidth={560}
        headerIcon={false}
        title="予約を入れる"
        dirty={dirty}
        busy={busy}
        error={error || undefined}
        cancelLabel="キャンセル"
        confirmLabel="予約を入れる"
        onCancel={onClose}
        onConfirm={save}
        confirmDisabled={confirmDisabled}
        confirmDisabledReason={disabledReason}
        confirmLockedReason={effectiveLock}
        confirmMissingInput={confirmMissingInput}
      >
        <form className={styles.form} onSubmit={onFormSubmit} noValidate>
          <div className={styles.field}>
            <span className={styles.label}>どこからの予約</span>
            <span className={styles.segment}>
              <SaveErrorField names={['source']}>
                <SegmentedControl<ReservationRoute>
                  aria-label="どこからの予約"
                  value={route}
                  onChange={(next) => {
                    setRoute(next)
                    setNotifyTarget(null)
                  }}
                  options={ROUTE_OPTIONS}
                />
              </SaveErrorField>
            </span>
          </div>

          <Field label="コース" requirement={fields.requirement('course')}>
            <SaveErrorField names={['courseId', 'course_id']}>
              <EntitySelect aria-label="コース" size="full" value={courseId} disabled={busy || !canWrite} onChange={setCourseId} options={[
                { value: '', label: '席のみ' },
                ...activeCourses.map(course => ({ value: course.id, label: typeof course.price === 'number' ? `${course.name} ${course.price.toLocaleString('ja-JP')}円` : course.name })),
              ]} />
            </SaveErrorField>
            <FieldError id="rc-course-error">{fields.error('course')}</FieldError>
          </Field>
          <CoursePeriodNotice accountId={accountId} storeId={storeId} course={course} date={date} time={time} hours={hours} />

          <div className={styles.dateTimeRow}>
            <div className={styles.field}>
              <Field label="日にち" htmlFor="rc-date" requirement={fields.requirement('date')}>
                <span {...fields.bind('date')}>
                  <SaveErrorField names={['date', 'startsAt', 'starts_at']}>
                    <DateField
                      id="rc-date"
                      aria-label="日にち"
                      value={date}
                      min={toYmd(now)}
                      displayFormat="day"
                      clearable={false}
                      invalid={fields.invalid('date')}
                      aria-describedby={describedBy('date')}
                      onChange={(next) => {
                        if (!next) return
                        setServerConflict(null)
                        setDate(next)
                        if (!timeTouched) {
                          setTime('')
                          setAutoTime('')
                        }
                      }}
                    />
                  </SaveErrorField>
                </span>
                <FieldError id="rc-date-error">{fields.error('date')}</FieldError>
              </Field>
            </div>

            <div className={styles.field}>
              <Field label="時間" htmlFor="rc-time" requirement={fields.requirement('time')}>
                <span {...fields.bind('time')}>
                  <SaveErrorField names={['time', 'startsAt', 'starts_at']}>
                    <TimeField
                      id="rc-time"
                      aria-label="時間"
                      size="field"
                      minuteStep={30}
                      value={time}
                      invalid={Boolean(timeMessage) || fields.invalid('time')}
                      aria-describedby={timeMessage ? 'rc-time-error' : describedBy('time')}
                      onChange={(next) => {
                        setServerConflict(null)
                        setTimeTouched(true)
                        setTime(next)
                      }}
                    />
                  </SaveErrorField>
                </span>
                <FieldError id="rc-time-error">{timeMessage}</FieldError>
              </Field>
            </div>

            <div className={styles.field}>
              <Field label="人数" htmlFor="rc-guests" requirement={fields.requirement('guests')}>
                <SaveErrorField names={['guestCount', 'guest_count']}>
                  <NumberField
                    {...fields.bind('guests')}
                    id="rc-guests"
                    aria-label="人数"
                    unit="名"
                    min={1}
                    max={MAX_GUESTS}
                    note=""
                    value={guestsInput}
                    invalid={fields.invalid('guests')}
                    aria-describedby={describedBy('guests')}
                    onChange={(event) => {
                      setServerConflict(null)
                      setGuestsInput(event.target.value)
                    }}
                  />
                </SaveErrorField>
                <FieldError id="rc-guests-error">{fields.error('guests')}</FieldError>
              </Field>
            </div>
          </div>

          {hoursFailure === scopeKey ? (
            <div className={styles.statusRow}>
              <p className={styles.hint}>営業時間を読み込めませんでした。</p>
              <Button onClick={() => { setHoursFailure(''); setHoursAttempt((n) => n + 1) }}>営業時間を再読み込み</Button>
            </div>
          ) : hoursReady && hours === null ? (
            <p className={styles.hint}>
              {`${storeName || 'この店舗'}の営業時間が未設定です。`}{' '}
              {canConfigure ? (
                <>営業時間を設定してください。 <Button variant="text" size="inline" href={hoursHref}>営業時間を設定する</Button></>
              ) : staffRole === 'staff' ? (
                '管理者に営業時間の設定を依頼してください。'
              ) : null}
            </p>
          ) : closedDay ? (
            <p className={styles.hint}>
              {`${storeName || 'この店舗'}はこの曜日が休みです。`}{' '}
              {canConfigure ? <Button variant="text" size="inline" href={hoursHref}>営業時間を確認する</Button> : staffRole === 'staff' ? '変更が必要なら管理者に依頼してください。' : null}
            </p>
          ) : null}

          {dayFailure === scopeKey ? (
            <div className={styles.statusRow}>
              <p className={styles.hint}>この日の予約を読み込めませんでした。</p>
              <Button onClick={() => { setDayFailure(''); setDayAttempt((n) => n + 1) }}>予約を再読み込み</Button>
            </div>
          ) : null}

          {capacityReason ? <DialogNote>{capacityReason}</DialogNote> : null}

          <div className={styles.field}>
            <Field label="卓" htmlFor="rc-table" optional>
              <span {...fields.bind('table')}>
                <SaveErrorField names={['tableId', 'table_id']}>
                  <EntitySelect
                    id="rc-table"
                    aria-label="卓"
                    size="full"
                    hideSelectedMeta
                    value={tableId}
                    invalid={Boolean(tableConflictMessage) || fields.invalid('table')}
                    options={tableOptions}
                    onChange={(next) => {
                      setServerConflict(null)
                      setTableId(next)
                    }}
                  />
                </SaveErrorField>
              </span>
              <FieldError id="rc-table-error">{tableConflictMessage ?? fields.error('table')}</FieldError>
              {tableConflictMessage && dayReady ? (
                <Field label="空いている卓" optional={false}>
                  {sortedCandidates.length > 0 ? (
                    <span className={styles.freeTableButtons}>
                      {sortedCandidates.map((candidate) => (
                        <Button
                          key={candidate.id}
                          type="button"
                          variant="secondary"
                          onClick={() => {
                            setServerConflict(null)
                            setTableId(candidate.id)
                          }}
                        >
                          {tableOptionLabel(candidate)}
                        </Button>
                      ))}
                    </span>
                  ) : (
                    'この時間に空いている卓はありません'
                  )}
                </Field>
              ) : null}
            </Field>
          </div>

          <div className={styles.contactRow}>
            <div className={styles.field}>
              <Field label="お名前" htmlFor="rc-name" requirement={fields.requirement('name')}>
                <SaveErrorField names={['name', 'customerName', 'customer_name']}>
                  <TextField
                    {...fields.bind('name')}
                    id="rc-name"
                    aria-label="お名前"
                    autoComplete="off"
                    placeholder="例：山田 太郎"
                    value={name}
                    invalid={fields.invalid('name')}
                    aria-describedby={describedBy('name')}
                    onChange={(event) => setName(event.target.value)}
                  />
                </SaveErrorField>
                <FieldError id="rc-name-error">{fields.error('name')}</FieldError>
              </Field>
            </div>

            <div className={styles.field}>
              <Field label="電話番号" htmlFor="rc-phone" optional>
                <SaveErrorField names={['phone', 'customerPhone', 'customer_phone']}>
                  <TextField
                    {...fields.bind('phone')}
                    id="rc-phone"
                    aria-label="電話番号"
                    type="tel"
                    inputMode="tel"
                    autoComplete="off"
                    placeholder="例：090-1234-5678"
                    value={phone}
                    invalid={fields.invalid('phone')}
                    aria-describedby={describedBy('phone')}
                    onChange={(event) => {
                      setPhone(event.target.value)
                      if (friend) chooseFriend(null)
                    }}
                  />
                </SaveErrorField>
                <FieldError id="rc-phone-error">{fields.error('phone')}</FieldError>
              </Field>
            </div>
          </div>

          {pastVisit ? <p className={styles.hint} role="status">{pastVisit}</p> : null}

          <ReservationAllergySelect accountId={allergyAccountId} role={staffRole} values={allergies} onChange={setAllergies} disabled={!canWrite || busy} />

          {friends.length > 0 ? (
            <div className={styles.friendBox} role="group" aria-label="LINE の友だちの候補">
              <p className={styles.friendTitle}>LINE の友だちが見つかりました</p>
              {friends.slice(0, 3).map((item) => {
                const selected = friend?.lineUid === item.lineUid
                return (
                  <FriendMatchRow
                    key={item.lineUid}
                    name={item.name}
                    selected={selected}
                    inset
                    onSelect={() => chooseFriend(selected ? null : item)}
                    description={item.phone ? `LINE の友だち・${item.phone}` : 'LINE の友だち'}
                  />
                )
              })}
            </div>
          ) : null}

          {canOfferLineNotice ? (
            <div className={styles.notifyRow}>
              <SaveErrorField names={['notify', 'notifyLine']}>
                <Toggle checked={notify} onChange={setNotify} label="LINE で確認を送る" />
              </SaveErrorField>
              <span className={styles.notifyText}>
                <span className={styles.notifyTitle}>LINE で確認を送る</span>
                <span className={styles.notifySub}>友だちのときだけ出ます</span>
              </span>
            </div>
          ) : null}

          <Field label="店内メモ" htmlFor="rc-memo" optional>
            <SaveErrorField names={['staffMemo']}>
              <TextArea id="rc-memo" aria-label="店内メモ" size="short" maxLength={500} value={memo} onChange={(event) => setMemo(event.target.value)} />
            </SaveErrorField>
          </Field>
        </form>
      </Dialog>
    </SaveErrorScope>
  )
}
