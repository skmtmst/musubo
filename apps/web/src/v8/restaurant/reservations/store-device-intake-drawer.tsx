'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Minus, Phone, Plus, UserRoundPlus } from 'lucide-react'
import {
  ALLERGY_TEXT_MAX,
  DEFAULT_ALLERGY_OPTIONS,
  allergyTextLength,
  classifyAllergy,
  normalizeAllergen,
  type RestaurantOpeningDay,
  type RestaurantReservationAllergy,
  type StoreDeviceFriendAllergyState,
} from '@line-crm/shared'
import Button from '@/components/shared/button'
import DateField from '@/components/shared/date-field'
import Drawer from '@/components/shared/drawer'
import Notice from '@/components/shared/notice'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import StatusBadge from '@/components/shared/status-badge'
import { TextField } from '@/components/shared/text-field'
import { describeApiFailure, isSaveConflict, japaneseDetailOf } from '@/components/shared/api-error-message'
import { isStoreDeviceNetworkError } from '@/lib/store-device-network'
import {
  restaurantTestApi,
  type RestaurantClosure,
  type RestaurantMenuItem,
  type RestaurantReservation,
  type RestaurantTable,
} from '@/lib/restaurant-test-api'
import {
  clearStoreDeviceOperator,
  getStoreDeviceOperator,
  isStoreDeviceOperatorError,
  requestStoreDeviceOperatorSelection,
  useStoreDeviceOperator,
} from '@/lib/store-device-operator-state'
import type { ReservationCreatePreset } from '@/v8/restaurant/front-desk/public/reservation-create-dialog/index'
import { addDays, hm, maskPhone, mdWeek, toYmd } from './format'
import { computeStoreDeviceSeatCandidates } from './store-device-detail-drawer'
import styles from './store-device-drawers.module.css'

const PRIMARY_ALLERGY_CHIPS = ['えび', 'かに', '卵', '乳', '小麦', 'そば'] as const
const DEFAULT_STAY_MINUTES = 120

type IntakeKind = 'phone' | 'walk_in'

type FriendCandidate = {
  name: string
  phone: string
  lineUid: string
  friendAllergyState?: StoreDeviceFriendAllergyState
  friendAllergyValues?: string[]
  visitCount?: number | null
}

export function formatFriendAllergyStatus(
  state: StoreDeviceFriendAllergyState | undefined,
  values: readonly string[] | undefined,
): { text: string; tone: 'danger' | 'caution' | 'normal' } {
  if (state === 'present') {
    const list = (values ?? []).map((item) => item.trim()).filter(Boolean)
    return list.length > 0
      ? { text: `友だち情報のアレルギー：${list.join('・')}`, tone: 'danger' }
      : { text: '友だち情報のアレルギーを確かめられません', tone: 'caution' }
  }
  if (state === 'none') {
    return { text: '友だち情報のアレルギー：なし', tone: 'normal' }
  }
  if (state === 'unanswered') {
    return { text: '友だち情報のアレルギー：未回答', tone: 'normal' }
  }
  if (state === 'not_registered') {
    return { text: '友だち情報のアレルギー：登録なし', tone: 'normal' }
  }
  return { text: '友だち情報のアレルギーを確かめられません', tone: 'caution' }
}

export function describeStoreDeviceIntakeConflict(error: unknown): string {
  if (!isSaveConflict(error)) return describeApiFailure(error, '予約の登録')
  if (error.code === 'closure_conflict' || error.message === 'closure_conflict') {
    return 'その時間帯は臨時休業・貸切に重なるため登録できません。最新の空き状況を読み直したので、別の時刻または卓を選んでください。'
  }
  const detail = japaneseDetailOf(error)
  if (detail) {
    return `${detail}（最新の空き状況を読み直しました）`
  }
  return 'タッチの差で席が埋まりました。最新の空き状況を読み直したので、別の時刻または卓を選んでください。'
}

function normalizePhoneDigits(raw: string): string {
  return raw.replace(/[^\d]/g, '')
}

function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0)
}

function formatMinutes(total: number): string {
  const h = Math.floor(total / 60)
  const m = total % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function buildSlotsForDate(
  ymd: string,
  hours: readonly RestaurantOpeningDay[] | null,
  stayMinutes: number,
  nowMs: number,
): string[] {
  const [y, mo, d] = ymd.split('-').map(Number)
  const weekday = y && mo && d ? new Date(Date.UTC(y, mo - 1, d)).getUTCDay() : -1
  const dayRule = hours?.find((item) => item.weekday === weekday)
  const periods =
    dayRule && dayRule.periods.length > 0
      ? dayRule.periods
      : hours
        ? []
        : [{ opensAt: '17:00', closesAt: '23:00' }]

  const todayYmd = toYmd(new Date(nowMs))
  const nowMinutes = ymd === todayYmd ? parseMinutes(hm(new Date(nowMs).toISOString())) : -1
  const slots: string[] = []
  for (const period of periods) {
    const startMin = parseMinutes(period.opensAt)
    let endMin = parseMinutes(period.closesAt)
    if (endMin <= startMin) endMin += 24 * 60
    for (let slot = startMin; slot + stayMinutes <= endMin && slot < 24 * 60; slot += 30) {
      if (nowMinutes >= 0 && slot < nowMinutes) continue
      const label = formatMinutes(slot)
      if (!slots.includes(label)) slots.push(label)
    }
  }
  return slots
}

export default function StoreDeviceIntakeDrawer({
  open,
  accountId,
  storeId,
  tables,
  courses,
  currentDayYmd,
  currentDayReservations,
  currentOpeningHours,
  preset,
  busy,
  writeLockedReason = null,
  verifyingLabel = null,
  onUncertainCreate,
  onClose,
  onCreated,
}: {
  open: boolean
  accountId: string
  storeId: string
  tables: RestaurantTable[]
  courses: RestaurantMenuItem[]
  currentDayYmd: string
  currentDayReservations: readonly RestaurantReservation[]
  currentOpeningHours: readonly RestaurantOpeningDay[] | null
  preset: ReservationCreatePreset | null
  busy: boolean
  writeLockedReason?: string | null
  verifyingLabel?: string | null
  onUncertainCreate?: (spec: {
    kind: IntakeKind
    dateYmd: string
    customerName: string
    guestCount: number
    startsAt: string
    tableId: string | null
    knownReservationIds: string[]
  }) => void
  onClose: () => void
  onCreated: (options: { lineWarning?: string }) => void
}) {
  const activeOperator = useStoreDeviceOperator(storeId)
  const operatorName = activeOperator?.name?.trim() || '未選択'

  const todayDate = useMemo(() => new Date(), [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const todayYmd = toYmd(todayDate)
  const tomorrowDate = addDays(todayDate, 1)
  const tomorrowYmd = toYmd(tomorrowDate)

  const [kind, setKind] = useState<IntakeKind>('phone')
  const [dateYmd, setDateYmd] = useState(todayYmd)
  const [showCustomDate, setShowCustomDate] = useState(false)
  const [guestCount, setGuestCount] = useState(2)
  const [showGuestStepper, setShowGuestStepper] = useState(false)
  const [selectedTime, setSelectedTime] = useState('')
  const [tableChoice, setTableChoice] = useState<string>('auto')
  const [phoneInput, setPhoneInput] = useState('')
  const [friends, setFriends] = useState<FriendCandidate[]>([])
  const [selectedFriend, setSelectedFriend] = useState<FriendCandidate | null>(null)
  const [selectedFriendVisits, setSelectedFriendVisits] = useState<number | null>(null)
  const [customerName, setCustomerName] = useState('')
  const [nameAutoFilledFromFriend, setNameAutoFilledFromFriend] = useState(false)
  const [courseId, setCourseId] = useState('')
  const [allergies, setAllergies] = useState<RestaurantReservationAllergy[]>([])
  const [showOtherAllergy, setShowOtherAllergy] = useState(false)
  const [otherAllergyInput, setOtherAllergyInput] = useState('')
  const [notifyLine, setNotifyLine] = useState(false)
  const [saving, setSaving] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [nameMissingError, setNameMissingError] = useState(false)
  const saveErrors = useSaveFormErrors()

  const [loadedDay, setLoadedDay] = useState<{
    ymd: string
    rows: RestaurantReservation[]
    closures: RestaurantClosure[]
    hours: RestaurantOpeningDay[] | null
  } | null>(null)
  const [dayLoading, setDayLoading] = useState(false)
  const [dayLoadError, setDayLoadError] = useState('')
  const [dayReloadSeq, setDayReloadSeq] = useState(0)

  const nameInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) return
    const initialYmd = preset?.date && /^\d{4}-\d{2}-\d{2}$/.test(preset.date) ? preset.date : currentDayYmd || todayYmd
    setKind(preset?.route === 'walk_in' ? 'walk_in' : 'phone')
    setDateYmd(initialYmd)
    setShowCustomDate(initialYmd !== todayYmd && initialYmd !== tomorrowYmd)
    setGuestCount(2)
    setShowGuestStepper(false)
    setSelectedTime(preset?.time ?? '')
    setTableChoice(preset?.tableId ? preset.tableId : 'auto')
    setPhoneInput('')
    setFriends([])
    setSelectedFriend(null)
    setSelectedFriendVisits(null)
    setCustomerName('')
    setNameAutoFilledFromFriend(false)
    setCourseId('')
    setAllergies([])
    setShowOtherAllergy(false)
    setOtherAllergyInput('')
    setNotifyLine(false)
    setSaving(false)
    setSubmitError('')
    setNameMissingError(false)
    setDayLoadError('')
    saveErrors.reset()
  }, [open, preset, currentDayYmd, todayYmd, tomorrowYmd, saveErrors])

  const reloadDayAvailability = useMemo(
    () => async (targetYmd: string) => {
      if (!accountId || !storeId || !targetYmd) return
      setDayLoadError('')
      const [dayRes, hoursRes] = await Promise.all([
        restaurantTestApi.reservationsDay(accountId, storeId, targetYmd),
        restaurantTestApi.openingHours(accountId, storeId, targetYmd),
      ])
      setLoadedDay({
        ymd: targetYmd,
        rows: dayRes.data.reservations,
        closures: dayRes.data.closures ?? [],
        hours: hoursRes.data.hours,
      })
    },
    [accountId, storeId],
  )

  useEffect(() => {
    if (!open || !accountId || !storeId || !dateYmd) return
    if (dateYmd === currentDayYmd) {
      setDayLoading(false)
      setDayLoadError('')
      setLoadedDay({
        ymd: currentDayYmd,
        rows: [...currentDayReservations],
        closures: [],
        hours: currentOpeningHours ? [...currentOpeningHours] : null,
      })
      return
    }
    let active = true
    setDayLoading(true)
    setDayLoadError('')
    setLoadedDay(null)
    Promise.all([
      restaurantTestApi.reservationsDay(accountId, storeId, dateYmd),
      restaurantTestApi.openingHours(accountId, storeId, dateYmd),
    ])
      .then(([dayRes, hoursRes]) => {
        if (!active) return
        setDayLoading(false)
        setDayLoadError('')
        setLoadedDay({
          ymd: dateYmd,
          rows: dayRes.data.reservations,
          closures: dayRes.data.closures ?? [],
          hours: hoursRes.data.hours,
        })
      })
      .catch((err) => {
        if (!active) return
        setDayLoading(false)
        setDayLoadError(describeApiFailure(err, '選んだ日の空き状況の読み込み'))
      })
    return () => {
      active = false
    }
  }, [open, accountId, storeId, dateYmd, currentDayYmd, currentDayReservations, currentOpeningHours, dayReloadSeq])

  useEffect(() => {
    let active = true
    const digits = normalizePhoneDigits(phoneInput)
    setFriends([])
    if (!open || !accountId || !storeId || digits.length < 4) return
    const timer = window.setTimeout(() => {
      void restaurantTestApi
        .customerSearch(accountId, storeId, digits)
        .then((res) => {
          if (!active) return
          const matched = res.data
            .filter((item) => Boolean(item.lineUid))
            .slice(0, 3)
            .map((item) => ({
              name: item.name,
              phone: item.phone ?? '',
              lineUid: item.lineUid ?? '',
              friendAllergyState: item.friendAllergyState,
              friendAllergyValues: item.friendAllergyValues,
              visitCount: typeof item.visitCount === 'number' ? item.visitCount : null,
            }))
          setFriends(matched)
        })
        .catch(() => {
          /* 候補取得に失敗した場合は手入力を継続する */
        })
    }, 250)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [open, accountId, storeId, phoneInput])

  useEffect(() => {
    if (!open || !selectedFriend) {
      setSelectedFriendVisits(null)
      return
    }
    setSelectedFriendVisits(
      typeof selectedFriend.visitCount === 'number' ? selectedFriend.visitCount : null,
    )
  }, [open, selectedFriend])

  const activeCourses = useMemo(
    () => courses.filter((course) => course.status === 'active' && course.kind === 'course'),
    [courses],
  )
  const selectedCourse = useMemo(
    () => activeCourses.find((course) => course.id === courseId) ?? null,
    [activeCourses, courseId],
  )
  const stayMinutes = selectedCourse?.duration_minutes && selectedCourse.duration_minutes > 0
    ? selectedCourse.duration_minutes
    : DEFAULT_STAY_MINUTES

  const dayRows = dateYmd === currentDayYmd
    ? currentDayReservations
    : loadedDay?.ymd === dateYmd
      ? loadedDay.rows
      : []
  const dayClosures = loadedDay?.ymd === dateYmd ? loadedDay.closures : []
  const dayHours = dateYmd === currentDayYmd
    ? currentOpeningHours
    : loadedDay?.ymd === dateYmd
      ? loadedDay.hours
      : null
  const nowMs = Date.now()
  const nowHm = hm(new Date(nowMs).toISOString())

  const timeSlots = useMemo(() => {
    const slots = buildSlotsForDate(dateYmd, dayHours, stayMinutes, nowMs)
    return slots.map((time) => {
      const startsAt = new Date(`${dateYmd}T${time}:00+09:00`).toISOString()
      const endsAt = new Date(Date.parse(startsAt) + stayMinutes * 60_000).toISOString()
      const candidates = computeStoreDeviceSeatCandidates(
        tables,
        dayRows,
        { startsAt, endsAt, guestCount, closures: dayClosures },
        nowMs,
      )
      return { time, available: candidates.length > 0 }
    })
  }, [dateYmd, dayHours, stayMinutes, nowMs, tables, dayRows, dayClosures, guestCount])

  useEffect(() => {
    if (!open || kind !== 'phone') return
    if (selectedTime && timeSlots.some((slot) => slot.time === selectedTime && slot.available)) return
    const firstFree = timeSlots.find((slot) => slot.available)?.time ?? ''
    if (firstFree !== selectedTime) setSelectedTime(firstFree)
  }, [open, kind, timeSlots, selectedTime])

  const effectiveStartsAt = useMemo(() => {
    if (kind === 'walk_in') return new Date(nowMs).toISOString()
    if (!dateYmd || !selectedTime) return ''
    return new Date(`${dateYmd}T${selectedTime}:00+09:00`).toISOString()
  }, [kind, nowMs, dateYmd, selectedTime])

  const effectiveEndsAt = useMemo(() => {
    if (!effectiveStartsAt) return ''
    return new Date(Date.parse(effectiveStartsAt) + stayMinutes * 60_000).toISOString()
  }, [effectiveStartsAt, stayMinutes])

  const seatCandidates = useMemo(() => {
    if (!effectiveStartsAt || !effectiveEndsAt) return []
    return computeStoreDeviceSeatCandidates(
      tables,
      dayRows,
      { startsAt: effectiveStartsAt, endsAt: effectiveEndsAt, guestCount, closures: dayClosures },
      nowMs,
    )
  }, [tables, dayRows, dayClosures, effectiveStartsAt, effectiveEndsAt, guestCount, nowMs])

  const recommendedCandidate = seatCandidates[0] ?? null

  useEffect(() => {
    if (tableChoice !== 'auto' && !seatCandidates.some((item) => item.tableId === tableChoice)) {
      setTableChoice('auto')
    }
  }, [seatCandidates, tableChoice])

  const isNoneSelected = allergies.some((item) => normalizeAllergen(item.value) === 'なし')
  const allergyBadgeText =
    allergies.length === 0
      ? '現在：未選択（未回答）'
      : isNoneSelected
        ? '現在：アレルギーなし（確認済み）'
        : `現在：${allergies.map((item) => item.value).join('・')}`

  const toggleAllergyOption = (optionValue: string) => {
    if (optionValue === 'なし') {
      setAllergies(isNoneSelected ? [] : [{ kind: 'option', value: 'なし' }])
      return
    }
    const normalized = normalizeAllergen(optionValue)
    const exists = allergies.some((item) => normalizeAllergen(item.value) === normalized)
    const withoutNone = allergies.filter((item) => normalizeAllergen(item.value) !== 'なし')
    if (exists) {
      setAllergies(withoutNone.filter((item) => normalizeAllergen(item.value) !== normalized))
    } else {
      setAllergies([...withoutNone, { kind: 'option', value: optionValue }])
    }
  }

  const addOtherAllergy = () => {
    const trimmed = otherAllergyInput.trim()
    if (!trimmed) return
    if (allergyTextLength(trimmed) > ALLERGY_TEXT_MAX) {
      setSubmitError(`アレルギーは${ALLERGY_TEXT_MAX}文字以内で入力してください。`)
      return
    }
    const classified = classifyAllergy(trimmed)
    if (classified.state === 'none') {
      setAllergies([{ kind: 'option', value: 'なし' }])
    } else {
      const value = DEFAULT_ALLERGY_OPTIONS.includes(trimmed as (typeof DEFAULT_ALLERGY_OPTIONS)[number])
        ? ({ kind: 'option', value: trimmed } as const)
        : ({ kind: 'other', value: trimmed } as const)
      const withoutNone = allergies.filter((item) => normalizeAllergen(item.value) !== 'なし')
      if (!withoutNone.some((item) => normalizeAllergen(item.value) === normalizeAllergen(trimmed))) {
        setAllergies([...withoutNone, value])
      }
    }
    setOtherAllergyInput('')
  }

  const extraAllergyOptions = DEFAULT_ALLERGY_OPTIONS.filter(
    (opt) => !PRIMARY_ALLERGY_CHIPS.includes(opt as (typeof PRIMARY_ALLERGY_CHIPS)[number]),
  )

  const canToggleLine = kind === 'phone' && Boolean(selectedFriend?.lineUid)
  const isDirty = Boolean(customerName.trim() || phoneInput.trim() || allergies.length > 0 || courseId)
  const submitRef = useRef<() => void>(() => undefined)

  const handleSubmit = async () => {
    if (saving || busy || writeLockedReason) return
    setSubmitError('')
    setNameMissingError(false)
    saveErrors.reset()

    const trimmedName = customerName.trim()
    if (kind === 'phone' && !trimmedName) {
      setNameMissingError(true)
      setSubmitError('保存できません。お名前を入力してください。')
      nameInputRef.current?.focus()
      return
    }
    if (kind === 'phone' && dayLoadError) {
      setSubmitError(dayLoadError)
      return
    }
    if (kind === 'phone' && dayLoading) {
      setSubmitError('選んだ日の空き状況を確認しています。完了してから確定してください。')
      return
    }
    if (kind === 'phone' && (!effectiveStartsAt || !selectedTime)) {
      setSubmitError('保存できません。開始時刻を選んでください。')
      return
    }

    const chosenTableId = tableChoice === 'auto' ? (recommendedCandidate?.tableId ?? null) : tableChoice
    if (kind === 'walk_in' && !chosenTableId) {
      setSubmitError('いま案内できる空席がありません。人数または空席を確認してください。')
      return
    }

    if (!getStoreDeviceOperator(storeId)) {
      requestStoreDeviceOperatorSelection({
        reason: '予約を登録する前に、操作する担当者を選んでください。',
        onSelected: () => submitRef.current(),
      })
      return
    }

    const knownReservationIds = (
      dateYmd === currentDayYmd
        ? currentDayReservations
        : loadedDay?.ymd === dateYmd
          ? loadedDay.rows
          : []
    ).map((r) => r.id)

    setSaving(true)
    try {
      if (kind === 'walk_in') {
        await restaurantTestApi.walkIn(accountId, {
          storeId,
          guestCount,
          tableId: chosenTableId!,
          customerName: trimmedName || 'ウォークイン',
          ...(phoneInput.trim() ? { customerPhone: phoneInput.trim() } : {}),
          ...(selectedFriend?.lineUid ? { lineUid: selectedFriend.lineUid } : {}),
          ...(allergies.length > 0 ? { allergies } : {}),
        })
        onCreated({})
      } else {
        const res = await restaurantTestApi.createReservation(accountId, {
          storeId,
          source: 'phone',
          entryPoint: null,
          customerName: trimmedName,
          customerPhone: phoneInput.trim() || null,
          lineUid: selectedFriend?.lineUid || null,
          guestCount,
          startsAt: effectiveStartsAt,
          endsAt: effectiveEndsAt,
          tableId: chosenTableId,
          courseId: courseId || null,
          notifyLine: canToggleLine ? notifyLine : false,
          ...(allergies.length > 0 ? { allergies } : {}),
        })
        const lineWarning =
          canToggleLine && notifyLine && !res.data.lineNotice?.sent
            ? '予約は保存しました。LINE の確認は送れていません。友だちの連携状態を確認してください。'
            : undefined
        onCreated({ lineWarning })
      }
    } catch (error) {
      if (isStoreDeviceOperatorError(error)) {
        clearStoreDeviceOperator()
        setSubmitError(describeApiFailure(error, '担当者の確認'))
        requestStoreDeviceOperatorSelection({
          reason: '担当者の確認が必要です。もう一度あなたの名前を選んでください。',
          onSelected: () => submitRef.current(),
        })
      } else if (isStoreDeviceNetworkError(error) && onUncertainCreate) {
        onUncertainCreate({
          kind,
          dateYmd,
          customerName: kind === 'walk_in' ? trimmedName || 'ウォークイン' : trimmedName,
          guestCount,
          startsAt: effectiveStartsAt,
          tableId: chosenTableId,
          knownReservationIds,
        })
      } else if (isSaveConflict(error)) {
        void reloadDayAvailability(dateYmd).catch(() => {})
        setSubmitError(describeStoreDeviceIntakeConflict(error))
      } else if (!saveErrors.capture(error)) {
        setSubmitError(describeApiFailure(error, '予約の登録'))
      }
    } finally {
      setSaving(false)
    }
  }
  submitRef.current = () => {
    void handleSubmit()
  }

  return (
    <SaveErrorScope errors={saveErrors}>
    <Drawer
      open={open}
      width="intake"
      headerIcon={false}
      heightMode="viewport"
      title="予約を入れる"
      description={`電話予約も飛び込み来店も、タップ中心で素早く台帳へ登録します（担当：${operatorName}）`}
      dirty={isDirty}
      showDirtyIndicator={false}
      busy={saving || busy}
      onClose={onClose}
      band={
        verifyingLabel ? (
          <Notice
            tone="warn"
            statusWord={false}
            role="status"
            message={`直前の操作（${verifyingLabel}）の結果を確かめています。通信が戻ると最新の予約表を読み込んでお知らせします（自動では送り直しません）。`}
          />
        ) : submitError ? (
          <Notice tone="danger" role="alert" message={submitError} />
        ) : undefined
      }
      footer={
        <div className={styles.footerBar}>
          <div className={styles.footerLeft}>
            <Button type="button" variant="secondary" disabled={saving || busy} onClick={onClose}>
              キャンセル
            </Button>
          </div>
          <div className={styles.footerRight}>
            <button
              type="button"
              role="switch"
              aria-checked={canToggleLine && notifyLine}
              disabled={!canToggleLine || saving || busy}
              className={styles.lineSwitch}
              title={
                !canToggleLine
                  ? '電話予約でLINE連携済みの友だちを選んだときだけ送れます'
                  : undefined
              }
              onClick={() => {
                if (canToggleLine) setNotifyLine((prev) => !prev)
              }}
            >
              <span className={styles.switchTrack} aria-hidden="true">
                <span className={styles.switchThumb} />
              </span>
              <span>LINEで確認を送る</span>
            </button>
            <Button
              type="button"
              presentation="restaurant"
              variant="primary"
              disabled={saving || busy}
              lockedReason={writeLockedReason ?? undefined}
              onClick={() => {
                if (writeLockedReason) return
                void handleSubmit()
              }}
            >
              <Check size={16} aria-hidden="true" />
              {kind === 'walk_in' ? '入店を確定する' : '予約を確定する'}
            </Button>
          </div>
        </div>
      }
    >
      <div className={styles.intakeGrid}>
        <div className={styles.intakeColumn}>
          <div className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>受付の種類</span>
            <div className={styles.choices}>
              <button
                type="button"
                className={`${styles.choice} ${styles.choiceGrow} ${kind === 'phone' ? styles.choicePicked : ''}`}
                onClick={() => {
                  setKind('phone')
                  setNotifyLine(false)
                }}
              >
                <Phone size={16} aria-hidden="true" />
                <span>電話予約</span>
              </button>
              <button
                type="button"
                className={`${styles.choice} ${styles.choiceGrow} ${kind === 'walk_in' ? styles.choicePicked : ''}`}
                onClick={() => {
                  setKind('walk_in')
                  setDateYmd(todayYmd)
                  setShowCustomDate(false)
                  setNotifyLine(false)
                }}
              >
                <UserRoundPlus size={16} aria-hidden="true" />
                <span>いま来店（飛び込み）</span>
              </button>
            </div>
          </div>

          <div className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>
              <span>日にち</span>
              <span className={styles.badgeRequired}>必須</span>
            </span>
            <div className={styles.choices}>
              <button
                type="button"
                className={`${styles.choice} ${dateYmd === todayYmd ? styles.choicePicked : ''}`}
                onClick={() => {
                  setDateYmd(todayYmd)
                  setShowCustomDate(false)
                }}
              >
                {`今日 ${mdWeek(todayDate)}`}
              </button>
              <button
                type="button"
                disabled={kind === 'walk_in'}
                className={`${styles.choice} ${dateYmd === tomorrowYmd ? styles.choicePicked : ''} ${kind === 'walk_in' ? styles.choiceFull : ''}`}
                onClick={() => {
                  setDateYmd(tomorrowYmd)
                  setShowCustomDate(false)
                }}
              >
                {`明日 ${mdWeek(tomorrowDate)}`}
              </button>
              <button
                type="button"
                disabled={kind === 'walk_in'}
                className={`${styles.choice} ${showCustomDate || (dateYmd !== todayYmd && dateYmd !== tomorrowYmd) ? styles.choicePicked : ''} ${kind === 'walk_in' ? styles.choiceFull : ''}`}
                onClick={() => setShowCustomDate((prev) => !prev)}
              >
                {dateYmd !== todayYmd && dateYmd !== tomorrowYmd
                  ? mdWeek(new Date(`${dateYmd}T00:00:00+09:00`))
                  : '別の日を選ぶ'}
              </button>
            </div>
            {showCustomDate && kind === 'phone' ? (
              <div className={styles.inlineDatePicker}>
                <DateField
                  aria-label="予約日を選ぶ"
                  value={dateYmd}
                  min={todayYmd}
                  displayFormat="day"
                  clearable={false}
                  onChange={(next) => {
                    if (next) setDateYmd(next)
                  }}
                />
              </div>
            ) : null}
          </div>

          <div className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>
              <span>人数</span>
              <span className={styles.badgeRequired}>必須</span>
            </span>
            <div className={styles.choices}>
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`${styles.choice} ${guestCount === n && !showGuestStepper ? styles.choicePicked : ''}`}
                  onClick={() => {
                    setGuestCount(n)
                    setShowGuestStepper(false)
                  }}
                >
                  {`${n}名`}
                </button>
              ))}
              <button
                type="button"
                className={`${styles.choice} ${guestCount >= 6 || showGuestStepper ? styles.choicePicked : ''}`}
                onClick={() => {
                  if (guestCount < 6) setGuestCount(6)
                  setShowGuestStepper(true)
                }}
              >
                {guestCount >= 6 ? `${guestCount}名` : '6名〜'}
              </button>
              {showGuestStepper || guestCount >= 6 ? (
                <span className={styles.stepperRow}>
                  <button
                    type="button"
                    className={styles.choice}
                    aria-label="人数を1名減らす"
                    onClick={() => setGuestCount((prev) => Math.max(1, prev - 1))}
                  >
                    <Minus size={16} aria-hidden="true" />
                  </button>
                  <span className={styles.stepperCount}>{`${guestCount}名`}</span>
                  <button
                    type="button"
                    className={styles.choice}
                    aria-label="人数を1名増やす"
                    onClick={() => setGuestCount((prev) => Math.min(100, prev + 1))}
                  >
                    <Plus size={16} aria-hidden="true" />
                  </button>
                </span>
              ) : null}
            </div>
          </div>

          <div className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>
              <span>{kind === 'walk_in' ? '開始時刻' : '開始時刻（2時間空いている枠）'}</span>
              <span className={styles.badgeRequired}>必須</span>
            </span>
            <div className={styles.choices}>
              {kind === 'walk_in' ? (
                <button type="button" className={`${styles.choice} ${styles.choicePicked}`}>
                  {`いま ${nowHm}（すぐ案内）`}
                </button>
              ) : dayLoadError ? (
                <Notice
                  tone="danger"
                  role="alert"
                  message={dayLoadError}
                  action={
                    <Button
                      type="button"
                      variant="secondary"
                      size="compact"
                      onClick={() => setDayReloadSeq((prev) => prev + 1)}
                    >
                      もう一度読み込む
                    </Button>
                  }
                />
              ) : dayLoading ? (
                <span className={styles.badgeOptional}>選んだ日の空き状況を読み込んでいます…</span>
              ) : timeSlots.length === 0 ? (
                <span className={styles.badgeOptional}>この日に受付できる時間枠がありません</span>
              ) : (
                timeSlots.map((slot) => (
                  <button
                    key={slot.time}
                    type="button"
                    aria-disabled={!slot.available || undefined}
                    className={`${styles.choice} ${!slot.available ? styles.choiceFull : selectedTime === slot.time ? styles.choicePicked : ''}`}
                    onClick={() => {
                      if (slot.available) setSelectedTime(slot.time)
                    }}
                  >
                    {slot.available ? slot.time : `${slot.time} 満席`}
                  </button>
                ))
              )}
            </div>
          </div>

          <div className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>
              <span>卓の割り当て</span>
              <span className={styles.badgeOptional}>{kind === 'walk_in' ? '自動または空席を選択' : '任意'}</span>
            </span>
            <div className={styles.choices}>
              <button
                type="button"
                className={`${styles.choice} ${tableChoice === 'auto' ? styles.choicePicked : ''}`}
                onClick={() => setTableChoice('auto')}
              >
                {recommendedCandidate ? recommendedCandidate.autoLabel : '自動で選ぶ'}
              </button>
              {seatCandidates.slice(0, 6).map((candidate) => (
                <button
                  key={candidate.key}
                  type="button"
                  className={`${styles.choice} ${tableChoice === candidate.tableId ? styles.choicePicked : ''}`}
                  onClick={() => setTableChoice(candidate.tableId)}
                >
                  {candidate.chipLabel}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className={styles.intakeColumn}>
          <div className={styles.fieldGroup}>
            <label className={styles.fieldLabel} htmlFor="store-device-intake-phone">
              <span>電話番号でLINE友だちを探す</span>
              <span className={styles.badgeOptional}>任意・下4桁でも検索</span>
            </label>
            <SaveErrorField names={['customerPhone', 'customer_phone']}>
              <TextField
                id="store-device-intake-phone"
                type="tel"
                className={styles.textInput}
                placeholder="例：090-0000-1234 または 下4桁"
                value={phoneInput}
                onChange={(event) => {
                  setPhoneInput(event.target.value)
                  if (selectedFriend) {
                    setSelectedFriend(null)
                    setSelectedFriendVisits(null)
                    setNotifyLine(false)
                    if (nameAutoFilledFromFriend) {
                      setCustomerName('')
                      setNameAutoFilledFromFriend(false)
                    }
                  }
                }}
              />
            </SaveErrorField>
            {friends.length > 0 ? (
              <div className={styles.friendList}>
                {friends.map((friend) => {
                  const picked = selectedFriend?.lineUid === friend.lineUid
                  const allergyInfo = formatFriendAllergyStatus(
                    friend.friendAllergyState,
                    friend.friendAllergyValues,
                  )
                  return (
                    <button
                      key={friend.lineUid}
                      type="button"
                      className={`${styles.friendCard} ${picked ? styles.friendCardPicked : ''}`}
                      onClick={() => {
                        if (picked) {
                          setSelectedFriend(null)
                          setSelectedFriendVisits(null)
                          setNotifyLine(false)
                          if (nameAutoFilledFromFriend) {
                            setCustomerName('')
                            setNameAutoFilledFromFriend(false)
                          }
                        } else {
                          setSelectedFriend(friend)
                          setNotifyLine(false)
                          if (!customerName.trim() || nameAutoFilledFromFriend) {
                            setCustomerName(friend.name)
                            setNameAutoFilledFromFriend(true)
                          }
                        }
                      }}
                    >
                      <div>
                        <div className={styles.friendCardTitle}>
                          {picked ? <Check size={15} aria-hidden="true" /> : null}
                          <span>
                            {`${friend.name} さま（LINE連携${picked && selectedFriendVisits !== null ? `・来店${selectedFriendVisits}回` : ''}）`}
                          </span>
                        </div>
                        <div className={styles.friendCardMeta}>
                          <span
                            className={
                              allergyInfo.tone === 'danger'
                                ? styles.friendAllergyDanger
                                : allergyInfo.tone === 'caution'
                                  ? styles.friendAllergyCaution
                                  : undefined
                            }
                          >
                            {allergyInfo.text}
                          </span>
                          <span>{' ／ '}</span>
                          <span className={styles.friendPhone}>
                            {maskPhone(friend.phone) || 'LINE連携済み'}
                          </span>
                        </div>
                      </div>
                      {picked ? <StatusBadge tone="success">選択中</StatusBadge> : null}
                    </button>
                  )
                })}
              </div>
            ) : null}
          </div>

          <div className={styles.fieldGroup}>
            <label className={styles.fieldLabel} htmlFor="store-device-intake-name">
              <span>お名前</span>
              {kind === 'phone' ? (
                <span className={styles.badgeRequired}>必須</span>
              ) : (
                <span className={styles.badgeOptional}>任意（空欄時はウォークイン）</span>
              )}
            </label>
            <SaveErrorField names={['customerName', 'customer_name']}>
              <TextField
                ref={nameInputRef}
                id="store-device-intake-name"
                type="text"
                invalid={nameMissingError}
                className={`${styles.textInput} ${nameMissingError ? styles.textInputInvalid : ''}`}
                aria-invalid={nameMissingError || undefined}
                placeholder={kind === 'walk_in' ? 'お名前（省略時はウォークイン）' : 'お名前を入力'}
                value={customerName}
                onChange={(event) => {
                  setCustomerName(event.target.value)
                  setNameAutoFilledFromFriend(false)
                  if (nameMissingError && event.target.value.trim()) setNameMissingError(false)
                }}
              />
            </SaveErrorField>
            {nameMissingError ? (
              <p className={styles.fieldErrorText}>お名前を入力してください。</p>
            ) : null}
          </div>

          {kind === 'phone' ? (
            <div className={styles.fieldGroup}>
              <span className={styles.fieldLabel}>
                <span>コース</span>
                <span className={styles.badgeOptional}>任意</span>
              </span>
              <div className={styles.choices}>
                <button
                  type="button"
                  className={`${styles.choice} ${courseId === '' ? styles.choicePicked : ''}`}
                  onClick={() => setCourseId('')}
                >
                  席のみ
                </button>
                {activeCourses.map((course) => (
                  <button
                    key={course.id}
                    type="button"
                    className={`${styles.choice} ${courseId === course.id ? styles.choicePicked : ''}`}
                    onClick={() => setCourseId(course.id)}
                  >
                    {course.name}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>
              <span>アレルギーの確認</span>
              <StatusBadge tone={allergies.length === 0 ? 'neutral' : isNoneSelected ? 'success' : 'warning'}>
                {allergyBadgeText}
              </StatusBadge>
            </span>
            <div className={styles.choices}>
              <button
                type="button"
                className={`${styles.choice} ${isNoneSelected ? styles.choicePicked : ''}`}
                onClick={() => toggleAllergyOption('なし')}
              >
                アレルギーなし（確認済み）
              </button>
              {PRIMARY_ALLERGY_CHIPS.map((item) => {
                const picked = allergies.some((entry) => normalizeAllergen(entry.value) === normalizeAllergen(item))
                return (
                  <button
                    key={item}
                    type="button"
                    className={`${styles.choice} ${picked ? styles.choicePicked : ''}`}
                    onClick={() => toggleAllergyOption(item)}
                  >
                    {item}
                  </button>
                )
              })}
              <button
                type="button"
                className={`${styles.choice} ${showOtherAllergy ? styles.choicePicked : ''}`}
                onClick={() => setShowOtherAllergy((prev) => !prev)}
              >
                <Plus size={15} aria-hidden="true" />
                <span>その他</span>
              </button>
            </div>
            {showOtherAllergy ? (
              <>
                <div className={styles.choices}>
                  {extraAllergyOptions.slice(0, 12).map((item) => {
                    const picked = allergies.some(
                      (entry) => normalizeAllergen(entry.value) === normalizeAllergen(item),
                    )
                    return (
                      <button
                        key={item}
                        type="button"
                        className={`${styles.choice} ${picked ? styles.choicePicked : ''}`}
                        onClick={() => toggleAllergyOption(item)}
                      >
                        {item}
                      </button>
                    )
                  })}
                </div>
                <div className={styles.otherRow}>
                  <SaveErrorField names={['allergies']}>
                    <TextField
                      type="text"
                      className={styles.textInput}
                      aria-label="その他のアレルギー品目"
                      placeholder="その他の品目を入力"
                      value={otherAllergyInput}
                      onChange={(event) => setOtherAllergyInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          addOtherAllergy()
                        }
                      }}
                    />
                  </SaveErrorField>
                  <Button type="button" variant="secondary" onClick={addOtherAllergy}>
                    追加
                  </Button>
                </div>
              </>
            ) : null}
            <p className={styles.allergyHintBox}>
              友だち情報が「なし」でも自動選択しません。聞けずにこのまま確定すると
              <strong>「未回答」</strong>
              で登録されます。
            </p>
          </div>
        </div>
      </div>
    </Drawer>
    </SaveErrorScope>
  )
}
