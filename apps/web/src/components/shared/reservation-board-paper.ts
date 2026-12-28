import type {
  ReservationBoardEntry,
  ReservationBoardResource,
  RestaurantClosure,
  RestaurantClosureKind,
  RestaurantHoursStatus,
  RestaurantOpeningDay,
  RestaurantOpeningHours,
} from '@line-crm/shared'
import { reservationOccupies } from '@line-crm/shared'
import { reservationBookingState, type BookingState } from './booking-state'

export type PaperOpeningPeriod = { opensAt: string; closesAt: string }
export type PaperOpeningDay = { weekday: number; periods: ReadonlyArray<PaperOpeningPeriod> }
export type PaperOpeningHoursInput =
  | ReadonlyArray<PaperOpeningDay>
  | {
      hours: ReadonlyArray<RestaurantOpeningDay | PaperOpeningDay> | null
      hoursStatus?: RestaurantHoursStatus
      googleStatus?: RestaurantOpeningHours['googleStatus']
    }
  | null
  | undefined

export type PaperStaffBreaks = Record<
  string,
  ReadonlyArray<{ weekday: number; start_time: string; end_time: string }>
>

export type PaperInterval = { from: number; to: number }

export type PaperSegment = {
  from: number
  to: number
  startPct: number
  widthPct: number
  endPct: number
}

export type PaperOmittedBand = {
  from: number
  to: number
  label: string
  leftPct: number
  widthPct: number
}

export type PaperGridLine = {
  key: string
  minute: number
  kind: 'hour' | 'half'
  leftPct: number
}

export type PaperAxisMark = {
  key: string
  minute: number
  label: string
  leftPct: number
  align: 'center' | 'before-cut' | 'after-cut' | 'start' | 'end'
}

export type PaperTimelinePlan = {
  from: number
  to: number
  segments: PaperSegment[]
  omitted: PaperOmittedBand[]
  omittedSummary: string | null
  gridLines: PaperGridLine[]
  axisMarks: PaperAxisMark[]
  positionPct: (minute: number) => number
}

export type PaperBoxItem = {
  id: string
  resourceId: string
  start: number
  end: number
  leftPct: number
  widthPct: number
  state: BookingState
  title: string
  guestLabel: string
  timeLabel: string
  statusLabel: string
  detailLabel: string
  warningLabel: string
}

const CUT_BAND_PCT = 4.5
const MAX_TOTAL_CUT_PCT = 30

const CLOSURE_TITLE: Record<RestaurantClosureKind, string> = {
  temporary_closed: '臨時休業',
  private_event: '貸切',
  maintenance: '設備点検',
  other: '休み',
}

/** 盤の日付（0:00 JST）から数えた分。 */
export function paperMinutesFrom(date: string, iso: string): number {
  return Math.round((Date.parse(iso) - Date.parse(`${date}T00:00:00+09:00`)) / 60000)
}

/** 紙の時刻軸ラベル。日をまたぐ時刻は「前日23:00」「翌1:00」。 */
export function paperHourLabel(minute: number): string {
  const hour = Math.floor(minute / 60)
  if (hour < 0) return `前日${hour + 24}:00`
  if (hour >= 24) return `翌${hour - 24}:00`
  return `${hour}:00`
}

/** 紙の箱の中に出す時刻。日をまたぐ時刻に「前日」「翌」を付ける。 */
export function paperClockLabel(minute: number): string {
  const whole = Math.round(minute)
  const dayOffset = Math.floor(whole / 1440)
  const within = ((whole % 1440) + 1440) % 1440
  const hour = Math.floor(within / 60)
  const min = String(within % 60).padStart(2, '0')
  if (dayOffset < 0) return `前日${hour}:${min}`
  if (dayOffset > 0) return `翌${hour}:${min}`
  return `${hour}:${min}`
}

function parseClockMinutes(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute < 0 || minute > 59) return null
  if (hour === 24 && minute === 0) return 1440
  if (hour < 0 || hour > 23) return null
  return hour * 60 + minute
}

function parseWeekday(date: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utc = new Date(Date.UTC(year, month - 1, day))
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) return null
  return utc.getUTCDay()
}

/**
 * その日の営業時間を分の区間として読む。
 * 未取得・設定なし・壊れた時刻は null を返し、呼び出し側で省略を行わない。
 */
export function resolveDayOpeningIntervals(date: string, input: PaperOpeningHoursInput): PaperInterval[] | null {
  if (!input) return null
  const weekday = parseWeekday(date)
  if (weekday === null) return null

  let days: ReadonlyArray<PaperOpeningDay> | null = null
  if (Array.isArray(input)) {
    days = input
  } else {
    const hoursField = (input as { hours?: ReadonlyArray<PaperOpeningDay> | null }).hours
    const statusField = (input as { hoursStatus?: RestaurantHoursStatus }).hoursStatus
    const googleField = (input as { googleStatus?: RestaurantOpeningHours['googleStatus'] }).googleStatus
    if (statusField === 'unavailable' || statusField === 'unconfigured') return null
    if (!statusField && googleField && googleField !== 'connected') return null
    days = hoursField ?? null
  }
  if (!days || days.length === 0) return null

  const day = days.find((row) => row.weekday === weekday)
  if (!day || !Array.isArray(day.periods)) return null

  const intervals: PaperInterval[] = []
  for (const period of day.periods) {
    const open = parseClockMinutes(period?.opensAt)
    const closeRaw = parseClockMinutes(period?.closesAt)
    if (open === null || closeRaw === null || open >= 1440) return null
    if (closeRaw === open && open !== 0) return null
    const close = closeRaw <= open ? closeRaw + 1440 : closeRaw
    intervals.push({ from: open, to: close })
  }
  return intervals
}

function snapToHourInterval(from: number, to: number): PaperInterval | null {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null
  const end = Math.max(from, to)
  const hourFrom = Math.floor(from / 60) * 60
  const hourTo = Math.max(hourFrom + 60, Math.ceil(end / 60) * 60)
  return { from: hourFrom, to: hourTo }
}

function mergeHourIntervals(intervals: ReadonlyArray<PaperInterval>): PaperInterval[] {
  if (intervals.length === 0) return []
  const sorted = [...intervals].sort((a, b) => a.from - b.from || a.to - b.to)
  const merged: PaperInterval[] = [{ ...sorted[0] }]
  for (let i = 1; i < sorted.length; i += 1) {
    const current = merged[merged.length - 1]
    const next = sorted[i]
    if (next.from <= current.to) {
      current.to = Math.max(current.to, next.to)
    } else {
      merged.push({ ...next })
    }
  }
  return merged
}

function collectTimedClosureIntervals(
  date: string,
  closures: ReadonlyArray<RestaurantClosure> | undefined,
  breaks: PaperStaffBreaks | undefined,
): PaperInterval[] {
  const result: PaperInterval[] = []
  for (const closure of closures ?? []) {
    if (closure.startDate > date || closure.endDate < date || closure.allDay) continue
    const start = parseClockMinutes(closure.startTime)
    const endRaw = parseClockMinutes(closure.endTime)
    if (start === null || endRaw === null || start >= 1440) continue
    const end = endRaw <= start ? endRaw + 1440 : endRaw
    if (end > start) result.push({ from: start, to: end })
  }
  const weekday = parseWeekday(date)
  if (weekday !== null && breaks) {
    for (const list of Object.values(breaks)) {
      for (const item of list ?? []) {
        if (item.weekday !== weekday) continue
        const start = parseClockMinutes(item.start_time)
        const endRaw = parseClockMinutes(item.end_time)
        if (start === null || endRaw === null || start >= 1440) continue
        const end = endRaw <= start ? endRaw + 1440 : endRaw
        if (end > start) result.push({ from: start, to: end })
      }
    }
  }
  return result
}

function buildPlanFromIntervals(rawSegments: ReadonlyArray<PaperInterval>): PaperTimelinePlan {
  const cutCount = Math.max(0, rawSegments.length - 1)
  const cutPct = cutCount > 0 ? Math.min(CUT_BAND_PCT, MAX_TOTAL_CUT_PCT / cutCount) : 0
  const usablePct = 100 - cutCount * cutPct
  const totalMinutes = rawSegments.reduce((sum, seg) => sum + Math.max(60, seg.to - seg.from), 0)

  const segments: PaperSegment[] = []
  const omitted: PaperOmittedBand[] = []
  let cursor = 0
  for (let i = 0; i < rawSegments.length; i += 1) {
    const seg = rawSegments[i]
    const widthPct = ((seg.to - seg.from) / totalMinutes) * usablePct
    const startPct = cursor
    const endPct = i === rawSegments.length - 1 ? 100 : startPct + widthPct
    segments.push({ from: seg.from, to: seg.to, startPct, widthPct: endPct - startPct, endPct })
    cursor = endPct
    if (i < rawSegments.length - 1) {
      const next = rawSegments[i + 1]
      omitted.push({
        from: seg.to,
        to: next.from,
        label: `${paperHourLabel(seg.to)}〜${paperHourLabel(next.from)}`,
        leftPct: cursor,
        widthPct: cutPct,
      })
      cursor += cutPct
    }
  }

  const from = segments[0].from
  const to = segments[segments.length - 1].to

  const positionPct = (minute: number): number => {
    if (minute <= segments[0].from) return 0
    const last = segments[segments.length - 1]
    if (minute >= last.to) return 100
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i]
      if (minute >= seg.from && minute <= seg.to) {
        return seg.startPct + ((minute - seg.from) / (seg.to - seg.from)) * seg.widthPct
      }
      if (i < segments.length - 1 && minute > seg.to && minute < segments[i + 1].from) {
        return seg.endPct
      }
    }
    return 100
  }

  const gridLines: PaperGridLine[] = []
  const axisMarks: PaperAxisMark[] = []

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]
    const hasCutBefore = i > 0
    const hasCutAfter = i < segments.length - 1
    const steps = Math.round((seg.to - seg.from) / 30)
    for (let step = 0; step <= steps; step += 1) {
      const minute = seg.from + step * 30
      const isHour = step % 2 === 0
      const atLeftCutEdge = hasCutBefore && step === 0
      const atRightCutEdge = hasCutAfter && step === steps
      const leftPct = step === 0 ? seg.startPct : step === steps ? seg.endPct : positionPct(minute)
      if (!atLeftCutEdge && !atRightCutEdge) {
        gridLines.push({
          key: `${i}:${minute}`,
          minute,
          kind: isHour ? 'hour' : 'half',
          leftPct,
        })
      }
      if (isHour) {
        const align: PaperAxisMark['align'] = atLeftCutEdge
          ? 'after-cut'
          : atRightCutEdge
            ? 'before-cut'
            : i === 0 && step === 0
              ? 'start'
              : i === segments.length - 1 && step === steps
                ? 'end'
                : 'center'
        axisMarks.push({
          key: `${i}:${minute}`,
          minute,
          label: paperHourLabel(minute),
          leftPct,
          align,
        })
      }
    }
  }

  return {
    from,
    to,
    segments,
    omitted,
    omittedSummary: omitted.length > 0 ? `${omitted.map((band) => band.label).join('・')} は予約がないため省略` : null,
    gridLines,
    axisMarks,
    positionPct,
  }
}

/**
 * 印刷用の盤（時間軸）で残す区間と省略する帯を計算する純粋な関数。
 * - 営業時間が読めない日は省略せず、既定範囲と全記録を1つの連続区間にする。
 * - 営業時間が読める日は、営業時間の中は予約が0件でも残し、営業時間の外でも有効な予約・押さえ・休みがある時間は残す。
 * - 取消だけの時間は予約ありと見なさず、営業時間の外なら省略する。
 */
export function computePaperTimelinePlan({
  date,
  entries,
  closures,
  breaks,
  openingHours,
  defaultFrom = 17 * 60,
  defaultTo = 23 * 60,
}: {
  date: string
  entries: ReadonlyArray<Pick<ReservationBoardEntry, 'startsAt' | 'endsAt' | 'status' | 'holdExpiresAt' | 'arrivedAt' | 'departedAt'>>
  closures?: ReadonlyArray<RestaurantClosure>
  breaks?: PaperStaffBreaks
  openingHours?: PaperOpeningHoursInput
  defaultFrom?: number
  defaultTo?: number
}): PaperTimelinePlan {
  const timedClosures = collectTimedClosureIntervals(date, closures, breaks)
  const openingIntervals = resolveDayOpeningIntervals(date, openingHours)

  if (openingIntervals === null) {
    let minFrom = defaultFrom
    let maxTo = defaultTo
    for (const entry of entries) {
      const snapped = snapToHourInterval(paperMinutesFrom(date, entry.startsAt), paperMinutesFrom(date, entry.endsAt))
      if (!snapped) continue
      minFrom = Math.min(minFrom, snapped.from)
      maxTo = Math.max(maxTo, snapped.to)
    }
    for (const rest of timedClosures) {
      const snapped = snapToHourInterval(rest.from, rest.to)
      if (!snapped) continue
      minFrom = Math.min(minFrom, snapped.from)
      maxTo = Math.max(maxTo, snapped.to)
    }
    return buildPlanFromIntervals([{ from: minFrom, to: Math.max(minFrom + 60, maxTo) }])
  }

  const kept: PaperInterval[] = []
  for (const period of openingIntervals) {
    const snapped = snapToHourInterval(period.from, period.to)
    if (snapped) kept.push(snapped)
  }
  for (const entry of entries) {
    if (reservationBookingState(entry) === 'cancelled') continue
    const snapped = snapToHourInterval(paperMinutesFrom(date, entry.startsAt), paperMinutesFrom(date, entry.endsAt))
    if (snapped) kept.push(snapped)
  }
  for (const rest of timedClosures) {
    const snapped = snapToHourInterval(rest.from, rest.to)
    if (snapped) kept.push(snapped)
  }

  if (kept.length === 0) {
    return buildPlanFromIntervals([{ from: defaultFrom, to: Math.max(defaultFrom + 60, defaultTo) }])
  }

  return buildPlanFromIntervals(mergeHourIntervals(kept))
}

/** 紙の上で同じ状態見本に対応する短い状態名。 */
export function paperBookingStatusText(entry: Pick<ReservationBoardEntry, 'status' | 'holdExpiresAt'>, state: BookingState): string {
  if (state === 'confirmed' || state === 'active') return ''
  if (state === 'hold' || entry.holdExpiresAt) return '押さえ'
  if (state === 'pending') return '承認待ち'
  if (state === 'cancelled') {
    if (entry.status === 'rejected') return '拒否'
    if (entry.status === 'expired') return '期限切れ'
    return '取消'
  }
  if (state === 'closed') return '休み'
  if (state === 'no_show') return '無断取消'
  if (state === 'attention') return entry.status === 'no_show' ? '無断取消' : '重なり'
  if (state === 'completed') return '退店済み'
  return '注意'
}

/** 同じ行で時間帯が重なる箱を縦の段に振り分け、文字や枠の重なりを防ぐ。 */
export function assignPaperLanes<T extends { start: number; end: number }>(
  items: ReadonlyArray<T>,
): { items: Array<T & { lane: number }>; laneCount: number } {
  if (items.length === 0) return { items: [], laneCount: 1 }
  const indexed = items.map((item, index) => ({ item, index }))
  indexed.sort((a, b) => a.item.start - b.item.start || b.item.end - a.item.end || a.index - b.index)

  const laneEnds: number[] = []
  const placed: Array<{ value: T & { lane: number }; index: number }> = []
  for (const { item, index } of indexed) {
    let lane = laneEnds.findIndex((end) => end <= item.start)
    if (lane < 0) {
      lane = laneEnds.length
      laneEnds.push(item.end)
    } else {
      laneEnds[lane] = item.end
    }
    placed.push({ value: { ...item, lane }, index })
  }
  placed.sort((a, b) => a.index - b.index)
  return { items: placed.map((entry) => entry.value), laneCount: Math.max(1, laneEnds.length) }
}

/** 休みの設定と予約の記録から、指定の卓・担当の行に描く箱を作る。 */
export function collectResourcePaperBoxes({
  date,
  kind,
  resource,
  allResourceIds,
  rows,
  closures,
  breaks,
  plan,
  nowMs,
  warningOf,
}: {
  date: string
  kind: 'people' | 'seats'
  resource: ReservationBoardResource
  allResourceIds: ReadonlyArray<string>
  rows: ReadonlyArray<ReservationBoardEntry>
  closures?: ReadonlyArray<RestaurantClosure>
  breaks?: PaperStaffBreaks
  plan: PaperTimelinePlan
  nowMs: number
  warningOf: (entry: ReservationBoardEntry) => string
}): { items: Array<PaperBoxItem & { lane: number }>; laneCount: number } {
  const boxes: PaperBoxItem[] = []

  const isOverBooked = (entry: ReservationBoardEntry): boolean => {
    if (entry.status === 'closed') return false
    if (!reservationOccupies(entry.status, entry.holdExpiresAt, nowMs, entry.departedAt ?? null)) return false
    const overlapping = rows.filter(
      (other) =>
        other.id !== entry.id &&
        other.status !== 'closed' &&
        other.resourceIds.includes(resource.id) &&
        reservationOccupies(other.status, other.holdExpiresAt, nowMs, other.departedAt ?? null) &&
        Date.parse(other.startsAt) < Date.parse(entry.endsAt) &&
        Date.parse(other.endsAt) > Date.parse(entry.startsAt),
    )
    return overlapping.length >= (kind === 'seats' ? 1 : Math.max(1, resource.capacity))
  }

  for (const entry of rows) {
    if (!entry.resourceIds.includes(resource.id)) continue
    const rawStart = paperMinutesFrom(date, entry.startsAt)
    const rawEnd = Math.max(rawStart + 1, paperMinutesFrom(date, entry.endsAt))
    const baseState = reservationBookingState(entry)
    const state: BookingState = isOverBooked(entry) ? 'attention' : baseState
    const statusLabel = paperBookingStatusText(entry, state)
    const timeLabel =
      kind === 'seats'
        ? `${paperClockLabel(rawStart)}〜${paperClockLabel(rawEnd)}`
        : `${paperClockLabel(((rawStart % 1440) + 1440) % 1440)}〜${paperClockLabel(((rawEnd % 1440) + 1440) % 1440)}`
    const detailLabel = entry.courseName ?? (kind === 'seats' ? '席のみ' : '予約')
    const warningLabel = warningOf(entry)
    const guestLabel = entry.status === 'closed' && entry.guestCount <= 0 ? '' : `${entry.guestCount}名`

    for (const seg of plan.segments) {
      const start = Math.max(seg.from, rawStart)
      const end = Math.min(seg.to, rawEnd)
      if (end <= start) continue
      const leftPct = plan.positionPct(start)
      const rightPct = plan.positionPct(end)
      boxes.push({
        id: plan.segments.length > 1 ? `${entry.id}:${seg.from}` : entry.id,
        resourceId: resource.id,
        start,
        end,
        leftPct,
        widthPct: Math.max(0.5, rightPct - leftPct),
        state,
        title: entry.customerName,
        guestLabel,
        timeLabel,
        statusLabel,
        detailLabel,
        warningLabel,
      })
    }
  }

  for (const closure of closures ?? []) {
    if (closure.startDate > date || closure.endDate < date) continue
    const targets = closure.tableIds.length > 0 ? closure.tableIds : allResourceIds
    if (!targets.includes(resource.id)) continue
    const title = CLOSURE_TITLE[closure.kind] ?? '休み'
    const detailLabel = closure.memo?.trim() || '予約受付停止'
    if (closure.allDay) {
      for (const seg of plan.segments) {
        const leftPct = plan.positionPct(seg.from)
        const rightPct = plan.positionPct(seg.to)
        boxes.push({
          id: `closure:${closure.id}:${seg.from}`,
          resourceId: resource.id,
          start: seg.from,
          end: seg.to,
          leftPct,
          widthPct: Math.max(0.5, rightPct - leftPct),
          state: 'closed',
          title,
          guestLabel: '',
          timeLabel: '終日',
          statusLabel: '休み',
          detailLabel,
          warningLabel: '',
        })
      }
    } else {
      const startRaw = parseClockMinutes(closure.startTime)
      const endRaw = parseClockMinutes(closure.endTime)
      if (startRaw === null || endRaw === null || startRaw >= 1440) continue
      const closeEnd = endRaw <= startRaw ? endRaw + 1440 : endRaw
      for (const seg of plan.segments) {
        const start = Math.max(seg.from, startRaw)
        const end = Math.min(seg.to, closeEnd)
        if (end <= start) continue
        const leftPct = plan.positionPct(start)
        const rightPct = plan.positionPct(end)
        boxes.push({
          id: `closure:${closure.id}:${seg.from}`,
          resourceId: resource.id,
          start,
          end,
          leftPct,
          widthPct: Math.max(0.5, rightPct - leftPct),
          state: 'closed',
          title,
          guestLabel: '',
          timeLabel: `${paperClockLabel(startRaw)}〜${paperClockLabel(closeEnd)}`,
          statusLabel: '休み',
          detailLabel,
          warningLabel: '',
        })
      }
    }
  }

  const weekday = parseWeekday(date)
  if (weekday !== null && breaks?.[resource.id]) {
    for (const item of breaks[resource.id]) {
      if (item.weekday !== weekday) continue
      const startRaw = parseClockMinutes(item.start_time)
      const endRaw = parseClockMinutes(item.end_time)
      if (startRaw === null || endRaw === null || startRaw >= 1440) continue
      const breakEnd = endRaw <= startRaw ? endRaw + 1440 : endRaw
      for (const seg of plan.segments) {
        const start = Math.max(seg.from, startRaw)
        const end = Math.min(seg.to, breakEnd)
        if (end <= start) continue
        const leftPct = plan.positionPct(start)
        const rightPct = plan.positionPct(end)
        boxes.push({
          id: `break:${resource.id}:${item.start_time}:${seg.from}`,
          resourceId: resource.id,
          start,
          end,
          leftPct,
          widthPct: Math.max(0.5, rightPct - leftPct),
          state: 'closed',
          title: '休憩',
          guestLabel: '',
          timeLabel: `${paperClockLabel(startRaw)}〜${paperClockLabel(breakEnd)}`,
          statusLabel: '休み',
          detailLabel: '',
          warningLabel: '',
        })
      }
    }
  }

  return assignPaperLanes(boxes)
}
