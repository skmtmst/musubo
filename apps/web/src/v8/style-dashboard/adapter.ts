import { compareInstant } from '@/lib/instant-order'
import { checkoutAnalytics } from './analytics-checkout'
import { knownValue } from '@/lib/known-value'
import { reservationBookingState } from '@/components/shared/booking-state'
import { formatYen as yen } from '@line-crm/shared';
import { styleTerm, term } from '@/lib/terms'
import { paymentAnalytics, paymentAnalyticsSide } from './analytics-payments'
import { dailyAnalyticsSeries } from './analytics-daily'
import type { StyleAnalyticsData, StyleBooking, StyleCard, StyleMetric, StyleSchedule, StyleScheduleEntry, StyleSnapshot } from '@line-crm/shared'
import type {
  DashboardRange, IndustryStyle, StyleAnalytics, StyleBadge, StyleBoard, StyleKpi, StyleLayout, StyleMonth, StyleMonthDay, StyleRow, StyleSideBooking, StyleSideCard, StyleToday, StyleWeek,
} from './model'
import { formatCount, formatListTimestamp, formatNumber } from '@/lib/format'
import { withHonorific } from '@line-crm/shared'
import { sourceName as ledgerSourceName } from '@/v8/restaurant/reservations/public/format/index'

/*
 * 口（API 組4）の生の値 → 画面の形（API-CONTRACT-4 §10 の「共通のアダプター」）。
 * 数は summary、盤・一覧・日週月は schedule、分析は analytics、表示を変えるは style の cards から作る。
 * 決まり：null は「—」＋理由（標本不足・未設定）、0 は実測の 0。取れない物（支払いなど）は見本の値で埋めない。
 */

const WEEK = '日月火水木金土'
const STATUS_TEXT: Record<StyleMetric['status'], string> = { available: '', insufficient_sample: '数が少ないため出せません', unconfigured: '未設定です' }

function parts(iso: string, tz: string) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' })
  const p = Object.fromEntries(f.formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
  const date = `${p.year}-${p.month}-${p.day}`
  return { date, time: `${p.hour}:${p.minute}`, month: Number(p.month), day: Number(p.day), week: WEEK[new Date(`${date}T00:00:00Z`).getUTCDay()] }
}
export const hm = (iso: string, tz: string) => parts(iso, tz).time
const dayLabel = (date: string) => { const d = new Date(`${date}T00:00:00Z`); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${WEEK[d.getUTCDay()]}）` }

const isRate = (m?: StyleMetric) => Boolean(m && (m.unit === '' || m.unit === 'ratio' || m.unit === '%' || m.unit === '率' || m.unit === '割合') && m.denominator !== undefined)
const isYen = (m?: StyleMetric) => m?.unit === '円'

/** 数のマスの値・単位（率は 0〜1 を %、円は ¥）。 */
export function metricValue(m?: StyleMetric): { value: number | null; valueText?: string; unit: string; reason: string } {
  if (!m) return { value: null, unit: '', reason: '口から返っていません' }
  const reason = m.value === null ? knownValue(STATUS_TEXT, m.status, '取れませんでした') || '取れませんでした' : ''
  if (m.value === null) return { value: null, unit: isRate(m) ? '%' : isYen(m) ? '' : m.unit, reason }
  if (isRate(m)) {
    const rounded = Math.round(m.value * 1000) / 10
    if (m.value > 0 && rounded === 0) return { value: m.value * 100, valueText: '0.1%未満', unit: '%', reason }
    return { value: rounded, unit: '%', reason }
  }
  if (isYen(m)) return { value: m.value, valueText: yen(m.value), unit: '', reason }
  return { value: m.value, unit: m.unit || '件', reason }
}

/** 前の期間との比べ（良い向きは緑）。どちらかが取れなければ出さない。 */
export function metricDelta(now?: StyleMetric, prev?: StyleMetric, lowerIsBetter = false): StyleKpi['delta'] {
  if (!now || !prev || now.value === null || prev.value === null) return null
  const diff = now.value - prev.value
  if (diff === 0) return null
  const sign = diff > 0 ? '+' : '−'
  const abs = Math.abs(diff)
  const text = isRate(now) ? `${sign}${Math.round(abs * 1000) / 10}pt` : isYen(now) ? `${sign}${yen(abs)}` : `${sign}${abs}${now.unit && now.unit !== '件' ? now.unit : ''}`
  const good = lowerIsBetter ? diff < 0 : diff > 0
  return { text, tone: good ? 'up' : 'down' }
}

const RANGE_WORD: Record<DashboardRange, string> = { today: '今日', week: '今週', month: '今月' }

type KpiSpec = { id: string; key: string; title: string; unit?: string; lower?: boolean; detail: (s: StyleSnapshot) => string; link?: { label: string; href: string }; help: string }

function kpi(spec: KpiSpec, s: StyleSnapshot): StyleKpi {
  const m = s.metrics[spec.key]
  const v = metricValue(m)
  return {
    id: spec.id, metricId: spec.key, title: spec.title, value: v.value, valueText: v.valueText, unit: spec.unit ?? v.unit,
    delta: metricDelta(m, s.previous[spec.key], spec.lower),
    detail: v.reason || spec.detail(s), link: spec.link ?? null, help: m?.formula ? `${spec.help}（${m.formula}）` : spec.help,
  }
}

const NEW_HELP = '予約が入った日で数えます。来店日・面談日で数えるほかの数とは別です。'
const RESTAURANT_NEW_HELP = '店の時間帯で今日入った予約のうち、まだ誰も確認済みにしていない予約です。確認済みは店の全員で共有します。来店日で数えるほかの数とは別です。'
const num = (s: StyleSnapshot, k: string) => s.metrics[k]?.value

function newKpi(s: StyleSnapshot, href: string, range: DashboardRange): StyleKpi {
  return { id: 'new', metricId: 'newBookings', title: '新着予約', value: s.newBookings.length, unit: '件', delta: null, detail: `${RANGE_WORD[range]}入った予約`, link: { label: '一覧', href }, help: NEW_HELP }
}

/** 支払いの数は決済の口（API 組3）から。まだ無いので値を作らず、押すと準備中の窓（画面側で開く）。 */
function paymentKpi(range: DashboardRange): StyleKpi {
  return { id: 'income', metricId: 'paidAmount', title: `${RANGE_WORD[range]}の入金`, value: null, unit: '', delta: null, detail: `カードの請求は${term('S24')}`, link: { label: 'くわしく', href: '#preparing-payment' }, help: 'オンライン（Stripe）で受け取った額です。売上（料金×確定数）とは別の数です。' }
}

export function kpisFor(style: IndustryStyle, s: StyleSnapshot, range: DashboardRange): StyleKpi[] {
  const r = RANGE_WORD[range]
  if (style === 'restaurant') return [
    kpi({ id: 'today', key: 'bookings', title: `${r}の予約`, unit: `組・${num(s, 'guests') ?? '—'}人`, detail: () => `初めて ${num(s, 'firstTime') ?? '—'}・常連 ${num(s, 'regular') ?? '—'}`, link: { label: '一覧', href: '/restaurant-test/reservations' }, help: '取消・無断・押さえを除く予約です。来店日で数えます。' }, s),
    kpi({ id: 'waiting', key: 'attention', title: '対応待ち', detail: () => `未配席 ${num(s, 'unseated') ?? '—'}・枠閉じ ${num(s, 'mediaCloseTasks') ?? '—'}`, link: { label: '内訳', href: '/restaurant-test/reservations' }, help: '承認待ち・卓が決まっていない予約・ほかの予約サイトの空きを閉じるお知らせの数です。' }, s),
    kpi({ id: 'free', key: 'freeTables', title: '空席（いま）', unit: '卓', detail: (x) => { const total = x.metrics.freeTables?.totalTables; return total !== undefined && Number.isInteger(total) && total >= 0 ? `動いている${formatNumber(total)}卓中` : '卓の総数は未取得' }, link: { label: '座席表', href: '/restaurant-test/tables' }, help: '動いている卓のうち、いま予約が重なっていない卓の数です。' }, s),
    kpi({ id: 'noshow', key: 'noShowRate', title: '無断キャンセル率', lower: true, detail: () => '期間内', link: { label: '人を見る', href: '/friends' }, help: '無断キャンセルの割合です。' }, s),
    // 飲食の newBookings は今日の未確認だけなので、数の帯は口が数えた期間の件数を読む。未取得・欠測は「—」と理由のまま（行の数で埋めない）。
    kpi({ id: 'new', key: 'newBookings', title: '新着予約', unit: '件', detail: () => `${r}入った予約`, link: { label: '一覧', href: '/restaurant-test/reservations' }, help: NEW_HELP }, s),
  ]
  if (style === 'salon') return [
    kpi({ id: 'today', key: 'bookings', title: `${r}の予約`, detail: (x) => { const e = metricValue(x.metrics.estimatedRevenue); return e.valueText ? `見込み ${e.valueText}` : '見込み —' }, link: { label: '一覧', href: '/booking/bookings' }, help: '取消を除く予約です。来店日で数えます。' }, s),
    kpi({ id: 'waiting', key: 'attention', title: '対応待ち', detail: () => '承認待ち・来店未記録', link: { label: '内訳', href: '/booking/bookings' }, help: '承認待ち・来店の印が付いていない予約など、お店が何かする必要がある数です。' }, s),
    kpi({ id: 'rebook', key: 'nextBookingRate', title: '次回予約率', detail: () => '過去30日', link: { label: '人を見る', href: '/friends' }, help: '施術のあと24時間以内に次の予約を入れた人の割合です。' }, s),
    kpi({ id: 'recall', key: 'recall', title: '呼び戻し待ち', detail: () => '次の予約がない人', link: { label: '友だち一覧', href: '/friends' }, help: '来店間隔の目安を過ぎ、次の予約がない人の数です。' }, s),
    kpi({ id: 'noshow', key: 'noShowRate', title: '無断キャンセル率', lower: true, detail: () => '無断／対象の予約', link: { label: '友だち一覧', href: '/friends' }, help: '対象期間の予約に対する無断キャンセルの割合です。期間と除外条件は計算式で確認できます。' }, s),
  ]
  if (style === 'consult') return [
    kpi({ id: 'meetings', key: 'bookings', title: `${r}の面談`, detail: (x) => `実施 ${num(x, 'visits') ?? '—'}`, link: { label: '一覧', href: '/booking/bookings' }, help: '取消を除く面談です。面談日で数えます。' }, s),
    kpi({ id: 'results', key: 'resultPending', title: '結果待ち', detail: () => '結果を付ける面談', link: { label: '付ける', href: '/booking/bookings' }, help: '面談が終わって、結果（検討中・成約・見送り）をまだ付けていない数です。' }, s),
    kpi({ id: 'week', key: 'weekBookings', title: '今週の面談', detail: () => '月曜〜日曜・面談日', link: { label: '一覧', href: '/booking/bookings' }, help: '今週（月〜日）の面談です。面談日で数えます。' }, s),
    kpi({ id: 'noshow', key: 'noShowRate', title: styleTerm('consult', 'V21'), lower: true, detail: () => '期間の面談で数えます', link: { label: '人を見る', href: '/friends' }, help: `${styleTerm('consult', 'V17')}の割合です。` }, s),
    newKpi(s, '/booking/bookings', range),
  ]
  if (style === 'hotel') return [
    kpi({ id: 'today', key: 'bookings', title: `${r}の予約`, detail: (x) => `ご利用 ${num(x, 'visits') ?? '—'}`, link: { label: '一覧', href: '/booking/bookings' }, help: '取消を除く予約です。ご利用日で数えます。' }, s),
    kpi({ id: 'waiting', key: 'attention', title: '対応待ち', detail: () => '承認待ち・ご利用未記録', link: { label: '内訳', href: '/booking/bookings' }, help: '承認待ち・ご利用の印が付いていない予約など、フロントが確認する必要がある数です。' }, s),
    kpi({ id: 'week', key: 'weekBookings', title: '今週の予約', detail: () => '月曜〜日曜・ご利用日', link: { label: '一覧', href: '/booking/bookings' }, help: '今週（月〜日）の予約です。ご利用日で数えます。' }, s),
    kpi({ id: 'noshow', key: 'noShowRate', title: styleTerm('hotel', 'V21'), lower: true, detail: () => '無断／対象の予約', link: { label: '友だち一覧', href: '/friends' }, help: '対象期間の予約に対する無断キャンセルの割合です。' }, s),
    newKpi(s, '/booking/bookings', range),
  ]
  return [
    kpi({ id: 'classes', key: 'classes', title: `${r}のクラス`, unit: '回', detail: (x) => `定員 ${num(x, 'capacity') ?? '—'}・上限なし ${num(x, 'unlimitedClasses') ?? '—'}`, link: { label: '一覧', href: '/events' }, help: '期間に始まる有効な回の数です。' }, s),
    kpi({ id: 'attendance', key: 'attendancePending', title: '出欠待ち', unit: '回', detail: () => '出席の印がまだの回', link: { label: '名簿', href: '/events' }, help: '終わった回のうち、出席の印をまだ付けていない回の数です。' }, s),
    kpi({ id: 'fill', key: 'classroomOccupancy', title: `${r}の埋まり`, detail: (x) => { const o = metricValue(x.metrics.onlineOccupancy); return `オンラインは ${o.value === null ? '—' : o.valueText ?? `${o.value}%`}` }, link: { label: '一覧', href: '/events' }, help: '教室の予約 ÷ 定員です。教室とオンラインは別に数えます。' }, s),
    paymentKpi(range),
    newKpi(s, '/events', range),
  ]
}

const STATE: Record<string, StyleBadge> = {
  confirmed: { label: term('S11'), tone: 'info' }, booked: { label: term('S11'), tone: 'info' }, requested: { label: term('S10'), tone: 'warning' }, pending: { label: term('S10'), tone: 'warning' },
  seated: { label: '着席中', tone: 'success' }, visited: { label: '来店済み', tone: 'neutral' }, completed: { label: '済み', tone: 'neutral' }, attended: { label: '出席', tone: 'success' },
  cancelled: { label: term('S15'), tone: 'neutral' }, rejected: { label: term('S16'), tone: 'neutral' }, expired: { label: '期限切れ', tone: 'warning' }, no_show: { label: '無断', tone: 'danger' }, held: { label: '押さえ', tone: 'neutral' },
}
const ACTIVE: Record<IndustryStyle, string> = { restaurant: styleTerm('restaurant', 'V15'), salon: styleTerm('salon', 'V15'), consult: styleTerm('consult', 'V15'), lesson: styleTerm('lesson', 'V15'), hotel: styleTerm('hotel', 'V15') }
export function bookingStatus(b: StyleBooking, style: IndustryStyle = 'restaurant'): StyleBadge {
  if(style==='restaurant'&&b.departedAt)return {label:'退店済み',tone:'neutral'}
  if(style==='restaurant'&&b.visited)return {label:'来店中',tone:'success'}
  if (b.status === 'seated' || (b.attendance === 'visited' && !b.visited)) return { label: ACTIVE[style], tone: 'success' }
  if (b.status === 'no_show') return { label: styleTerm(style, 'V17'), tone: 'danger' }
  if (b.visited || b.status === 'completed' || b.status === 'attended') return { label: styleTerm(style, 'V16'), tone: b.status === 'attended' ? 'success' : 'neutral' }
  return knownValue(STATE, b.status, { label: '状態を確認できません', tone: 'neutral' })
}

const MEET: Record<string, StyleBadge> = { online: { label: 'オンライン', tone: 'info' }, in_person: { label: '対面', tone: 'neutral' }, customer_choice: { label: 'お客さまが選ぶ', tone: 'neutral' } }
const SOURCE: Record<string, string> = { line: 'LINE', liff: 'LINE', phone: '電話', manual: '電話', other: 'その他', walk_in: 'ウォークイン', web: 'Web', hotpepper: 'ホットペッパー', tabelog: '食べログ', restaurant_board: 'レストランボード', gurunavi: 'ぐるなび', ikyu: '一休', retty: 'Retty', reszaiko: 'レスザイコ', counter: '店頭', operator: 'スタッフ入力', import: '取り込み', '': '' }

/** 古い応答でも、顧客名や担当名をメニュー・卓の代わりにしない。 */
function entryMenuTitle(entry: StyleScheduleEntry): string {
  const booking = entry.booking
  if (!booking) return entry.title
  if (booking.menuName != null) return booking.menuName
  if (entry.title && entry.title !== booking.name) return entry.title
  return booking.kind === 'restaurant' && !booking.menuId ? '席のみ' : '—'
}

function rowOf(style: IndustryStyle, e: StyleScheduleEntry, sch: StyleSchedule, now: Date): StyleRow {
  const b = e.booking
  const tz = sch.timeZone
  const columnNames = e.columnIds.map((id) => sch.columns.find((c) => c.id === id)?.name).filter(Boolean).join('・')
  const base: StyleRow = { id: e.id, time: hm(e.startsAt, tz), endTime: `〜${hm(e.endsAt, tz)}`, name: b?.name ?? e.title, sub: b ? [b.designation === 'designated' ? '指名' : null, b.entryPoint === 'other' ? 'その他' : knownValue(SOURCE, b.source, '受付元を確認できません')].filter(Boolean).join('・') : columnNames }
  if (e.kind === 'class' || !b) {
    const slot = sch.availability.slots.find((x) => x.entryId === e.id)
    const remaining = slot ? slot.remaining : undefined
    return { ...base, reservationId: e.classId, remaining: remaining ?? undefined, name: e.title, sub: columnNames || base.sub, vacancy: remaining === undefined ? undefined : remaining === null ? '○' : remaining <= 0 ? '×' : remaining <= 2 ? '△' : '○', waiting: undefined }
  }
  const state = bookingStatus(b, style)
  const live = !['cancelled', 'rejected', 'expired', 'no_show'].includes(b.status)
  const past = Date.parse(b.startsAt) <= now.getTime()
  const extra = { past, live, booking: { id: b.id, friendId: b.friendId, storeId: b.storeId, kind: b.kind, version: b.version, confirmationRevision: b.confirmationRevision, updatedAt: b.updatedAt, price: b.price, partySize: b.partySize, startsAt: b.startsAt, meetingUrl: b.meetingUrl } }
  if (style === 'restaurant') return { ...base, ...extra, reservationId: b.id, people: b.partySize, seat: (e.tableNames ?? e.columnIds.map(id => sch.columns.find(column => column.id === id && column.kind === 'table')?.name).filter(Boolean)).join('・') || '—', course: entryMenuTitle(e), courseNote: b.price ? `1人 ${yen(b.price)}` : '—', state, pay:b.departedAt&&b.checkoutAmount!=null?{label:yen(b.checkoutAmount),tone:'neutral'}:undefined, action: !live||b.departedAt ? null : b.visited ? 'depart' : 'visit' }
  if (style === 'consult') return { ...base, ...extra, sub: entryMenuTitle(e), meet: b.meetingMode ? knownValue(MEET, b.meetingMode, { label: '面談方法を確認できません', tone: 'neutral' }) : undefined, staff: columnNames || '—', state: b.visited && !b.outcome ? { label: '結果待ち', tone: 'warning' } : state, action: b.visited ? (b.outcome ? 'done' : 'result') : !live ? null : b.meetingUrl ? 'meet' : b.location ? 'place' : null, actionHref: b.meetingUrl ?? (b.location ? `https://maps.google.com/?q=${encodeURIComponent(b.location)}` : undefined) }
  return { ...base, ...extra, course: entryMenuTitle(e), courseNote: b.price ? yen(b.price) : undefined, staff: columnNames || '—', state, action: b.visited ? 'done' : !live ? null : ['requested', 'pending'].includes(b.status) ? 'approve' : 'visit' }
}

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
const pad = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const TONES = ['green', 'purple', 'blue', 'amber'] as const

/** The API lists full slots too; only explicit null capacity means unlimited. */
function bookableScheduleSlots(sch: StyleSchedule) {
  return sch.availability.status === 'available'
    ? sch.availability.slots.filter(slot => slot.remaining === null || (Number.isFinite(slot.remaining) && slot.remaining > 0))
    : []
}

function boardOf(style: IndustryStyle, sch: StyleSchedule, now: Date): StyleBoard {
  const availableSlots = bookableScheduleSlots(sch)
  const tz = sch.timeZone
  const times = [...sch.entries.flatMap((e) => [hm(e.startsAt, tz), hm(e.endsAt, tz)]), ...sch.availability.slots.flatMap((s) => [hm(s.startsAt, tz), hm(s.endsAt, tz)])]
  // 予約が 0 件でも営業の時間帯が分かるよう、空きだけの日は 10:00〜20:00 を下限にする（b22bbd）。
  const hasEntries = sch.entries.length > 0
  const from = times.length ? Math.min(hasEntries ? Infinity : 600, Math.floor(Math.min(...times.map(toMin)) / 60) * 60) : 600
  const to = times.length ? Math.max(hasEntries ? 0 : 1200, from + 120, Math.ceil(Math.max(...times.map(toMin)) / 60) * 60) : 1200
  const today = parts(now.toISOString(), tz)
  const showsToday = sch.range === 'today' && sch.from.slice(0, 10) <= today.date && today.date < sch.to.slice(0, 10)
  const nowMin = toMin(today.time)
  const nextOf = (columnId: string) => availableSlots.filter((s) => s.columnId === columnId && (!showsToday || toMin(hm(s.startsAt, tz)) >= nowMin)).sort((a, b) => compareInstant(a.startsAt, b.startsAt))[0]
  const columns = sch.columns.map((c, i) => {
    const next = nextOf(c.id)
    const closed = sch.closures.find((x) => x.target !== 'store' && x.targetIds.includes(c.id))
    return { id: c.id, name: c.name, initial: c.name.slice(0, 1), tone: TONES[i % TONES.length], count: sch.entries.filter((e) => e.columnIds[0] === c.id).length, next: closed ? '休み' : next ? `次の空き ${hm(next.startsAt, tz)}` : '空きなし', off: Boolean(closed) }
  })
  const firstNext = columns.map((c) => ({ c, s: nextOf(c.id) })).filter((x) => x.s).sort((a, b) => compareInstant(a.s!.startsAt, b.s!.startsAt))[0]
  const entries: StyleBoard['entries'] = sch.entries.filter((e) => e.columnIds[0]).map((e) => {
    const b = e.booking
    const st = b ? bookingStatus(b, style) : { label: '', tone: 'info' as const }
    const state: StyleBoard['entries'][number]['state'] = !b ? 'booked' : b.status === 'no_show' ? 'no_show' : ['cancelled', 'rejected', 'expired'].includes(b.status) ? 'cancelled' : b.visited || b.status === 'completed' ? 'done' : b.status === 'seated' || b.attendance === 'visited' ? 'active' : ['requested', 'pending'].includes(b.status) ? 'pending' : 'booked'
    return { id: e.id, columnId: e.columnIds[0], start: hm(e.startsAt, tz), end: hm(e.endsAt, tz), name: b?.name ?? e.title, menu: b ? entryMenuTitle(e) : '', source: b?.source, state, stateLabel: st.label, nominated: b?.designation === 'designated' }
  })
  // 担当・卓の休み（closures）も盤に出す。人の custom_hours は残した営業時間なので休みの箱にしない。
  for (const c of sch.closures) {
    if (c.target === 'store' || c.kind === 'custom_hours' || c.kind === 'open') continue
    for (const id of c.targetIds) {
      if (!columns.some((x) => x.id === id)) continue
      for (const h of c.hours.length ? c.hours : [{ start: pad(from), end: pad(to) }]) entries.push({ id: `${c.id}:${id}:${h.start}`, columnId: id, start: h.start, end: h.end, name: `休み${c.reason ? `（${c.reason}）` : ''}`, menu: '予約は止めています', state: 'off', stateLabel: '', nominated: false })
    }
  }
  const seen = new Set<string>()
  const free = availableSlots.filter((s) => (!showsToday || toMin(hm(s.startsAt, tz)) >= nowMin) && !seen.has(s.columnId) && seen.add(s.columnId)).map((s) => ({ columnId: s.columnId, start: hm(s.startsAt, tz) }))
  return { from: pad(from), to: pad(to), now: showsToday && nowMin >= from && nowMin <= to ? today.time : undefined, next: firstNext ? `${hm(firstNext.s!.startsAt, tz)} ${firstNext.c.name}` : undefined, columns, entries, free }
}

function weekOf(sch: StyleSchedule, now: Date): StyleWeek {
  const tz = sch.timeZone
  const today = parts(now.toISOString(), tz).date
  const days = sch.days.map((d) => {
    const closed = sch.availability.closedDates.includes(d.date)
    return { date: d.date, label: dayLabel(d.date), sub: closed ? '定休日' : '満', closed, today: d.date === today }
  })
  const segments = (startsAt: string, endsAt: string) => {
    if (!Number.isFinite(Date.parse(startsAt)) || !Number.isFinite(Date.parse(endsAt)) || Date.parse(endsAt) <= Date.parse(startsAt)) return []
    const from = parts(startsAt, tz), to = parts(endsAt, tz)
    return days.flatMap(day => {
      if (day.date < from.date || day.date > to.date) return []
      const start = day.date === from.date ? from.time : '00:00', end = day.date === to.date ? to.time : '24:00'
      return start < end ? [{ day: day.date, start, end }] : []
    })
  }
  const entries = sch.entries.flatMap(e => segments(e.startsAt, e.endsAt).map(slot => ({ id: e.id, ...slot, title: entryMenuTitle(e), name: e.booking?.name ?? '', ...(e.booking ? { source: e.booking.source, state: e.booking.status === 'no_show' ? 'no_show' as const : e.booking.visited ? 'completed' as const : reservationBookingState({ status: e.booking.attendance === 'visited' ? 'visited' : e.booking.status, holdExpiresAt: null }) } : {}) })))
  const free = bookableScheduleSlots(sch).flatMap(s => {
    const original = parts(s.startsAt, tz)
    // A clipped continuation is not a new bookable start. Keep the API candidate's original action.
    return segments(s.startsAt, s.endsAt).map(slot => slot.day === original.date ? slot : { ...slot, bookingDay: original.date, bookingStart: original.time })
  })
  const classDays = new Set(sch.entries.filter(entry => entry.kind === 'class').flatMap(entry => segments(entry.startsAt, entry.endsAt).map(slot => slot.day)))
  const first = days[0]?.date ?? sch.from.slice(0, 10), last = days.at(-1)?.date ?? first
  const jp = (d: string) => { const x = new Date(`${d}T00:00:00Z`); return `${x.getUTCMonth() + 1}月${x.getUTCDate()}日（${WEEK[x.getUTCDay()]}）` }
  return { title: first === last ? jp(first) : `${jp(first)} 〜 ${jp(last)}`, from: first, to: last, days: days.map(day => ({ ...day, sub: day.closed ? '定休日' : free.some(slot => slot.day === day.date) ? `空き ${free.filter(slot => slot.day === day.date).length}` : sch.style === 'lesson' && !classDays.has(day.date) ? 'クラスなし' : '満' })), entries, free }
}

function monthOf(sch: StyleSchedule, selected: string, now: Date, rows: StyleRow[]): StyleMonth {
  const tz = sch.timeZone
  const today = parts(now.toISOString(), tz).date
  const start = new Date(`${parts(sch.from, tz).date}T00:00:00Z`)
  const month = start.getUTCMonth()
  const lead = (start.getUTCDay() + 6) % 7
  const cells: StyleMonthDay[] = []
  const cursor = new Date(start); cursor.setUTCDate(cursor.getUTCDate() - lead)
  do {
    for (let i = 0; i < 7; i += 1) {
      const date = cursor.toISOString().slice(0, 10)
      const inMonth = cursor.getUTCMonth() === month
      const d = sch.days.find((x) => x.date === date)
      const closed = sch.availability.closedDates.includes(date)
      cells.push({ date, day: cursor.getUTCDate() === 1 ? `${cursor.getUTCMonth() + 1}/1` : String(cursor.getUTCDate()), inMonth, ...(inMonth ? closed ? { closed } : d && d.bookings > 0 ? { groups: d.bookings, people: d.people } : d ? { empty: true } : {} : {}), today: date === today, selected: date === selected })
      cursor.setUTCDate(cursor.getUTCDate() + 1)
    }
  } while (cursor.getUTCMonth() === month)
  const sel = sch.days.find((d) => d.date === selected)
  const x = new Date(`${selected}T00:00:00Z`)
  const lesson = sch.style === 'lesson'
  return {
    title: `${start.getUTCFullYear()}年${month + 1}月`, days: cells,
    selected: {
      title: `${x.getUTCMonth() + 1}月${x.getUTCDate()}日（${WEEK[x.getUTCDay()]}）の${lesson ? 'クラス' : '予約'}`,
      total: lesson ? `${formatNumber(rows.length)}回・予約${formatNumber(sel?.bookings ?? 0)}件（${formatNumber(sel?.people ?? 0)}人）` : sel ? `${sel.bookings}組・${formatNumber(sel.people)}人` : '0組',
      moreLabel: `この日の一覧を開く（${lesson ? `${formatNumber(rows.length)}回` : `${sel?.bookings ?? 0}組`}）`,
      rows: rows.slice(0, 6).map((r) => ({ time: r.time, name: r.name, sub: r.people ? `${formatNumber(r.people)}名` : r.sub ?? '', state: r.state ?? { label: lesson ? 'クラス' : '予約', tone: 'info' } })),
    },
  }
}

/** 右の列に出す新着予約の行の数。総数は別に持つ（行の数で数えない）。 */
const SIDE_BOOKINGS = 3

/** 新着予約を予約が入った新しい順に並べる。口が来店の順で返しても「最新」を取り違えない。読めない日時は最後。 */
export function newestRequestedFirst(bookings: readonly StyleBooking[]): StyleBooking[] {
  const at = (b: StyleBooking) => { const t = Date.parse(b.requestedAt); return Number.isFinite(t) ? t : -Infinity }
  return bookings.slice().sort((a, b) => (at(b) - at(a)) || a.id.localeCompare(b.id))
}

const peopleText = (b: StyleSideBooking) => (b.people === null ? null : formatCount(b.people, '名'))

/*
 * 右の列の見出しの期間の言葉は、数えた元（口が返した期間と範囲）から決める。今を含む期間だけ「今日・今週・今月」と呼び、
 * 過去や先の日・週・月を選んだ時は「この日・この週・この月」にする（見出しと数えた期間を食い違わせない）。
 * 期間が読めない時も「今日」とは言い切らない。
 */
const SELECTED_WORD: Record<DashboardRange, string> = { today: 'この日', week: 'この週', month: 'この月' }
export function periodWord(window: { from: string; to: string; range?: string }, fallback: DashboardRange, now: Date): { word: string; current: boolean } {
  const range: DashboardRange = window.range === 'today' || window.range === 'week' || window.range === 'month' ? window.range : fallback
  const from = Date.parse(window.from), to = Date.parse(window.to), at = now.getTime()
  const current = Number.isFinite(from) && Number.isFinite(to) && from <= at && at < to
  return { word: (current ? RANGE_WORD : SELECTED_WORD)[range], current }
}

/** 新着予約の見出しの期間（「今日入った」「この日に入った」など）。 */
export function newBookingsPeriod(s: Pick<StyleSnapshot, 'from' | 'to' | 'range'>, range: DashboardRange, now: Date): string {
  const { word, current } = periodWord(s, range, now)
  return current ? `${word}入った` : `${word}に入った`
}

/** 経路の札の名前。飲食は予約台帳と同じ言葉（手入力の予約＝手動・その他・Google など）。台帳に無い値とほかの業種は共通の札の言葉に任せる。 */
export function sideSourceName(style: IndustryStyle, source: string, entryPoint?: string | null): string | undefined {
  if (style !== 'restaurant' || !source) return undefined
  if (entryPoint === 'other') return 'その他'
  const name = ledgerSourceName(source)
  return name === source ? undefined : name
}

/** 中身が無い（なし・—）要約。灰色で出し、閉じていても中身のある項目と見分けられるようにする。 */
const NONE_SUMMARY = { text: 'なし', empty: true } as const
const UNKNOWN_SUMMARY = { text: '—', empty: true } as const

/** 新着予約の代表の行・本当の件数・閉じた時の要約（件数と最新の1件。0件は「なし」）を、入った新しい順の予約から作る。 */
function newBookingsBody(list: readonly StyleSideBooking[], count: number): Pick<StyleSideCard, 'rows' | 'count' | 'bookings' | 'summary'> {
  const bookings = list.slice(0, SIDE_BOOKINGS)
  const latest = bookings[0]
  return {
    rows: bookings.length ? bookings.map((b) => ({ label: b.when, value: [b.name, peopleText(b)].filter(Boolean).join(' ') })) : [{ label: 'まだありません', value: '' }],
    count, bookings,
    summary: latest ? { text: `${formatCount(count, '件')}・最新 ${[latest.when, latest.name, peopleText(latest)].filter(Boolean).join(' ')}` } : count > 0 ? { text: formatCount(count, '件') } : NONE_SUMMARY,
  }
}

/**
 * 新着予約：本当の件数・入った新しい順の代表の行・閉じた時の要約。
 * 飲食は口が「店の時間帯で今日入った未確認の予約」だけを返す（選んだ日・期間に関係しない）ので、見出しは今日に固定し、
 * 件数は口が数えた未確認の総数を使う。確認済みにする対象として、未確認の全部を店舗つきで持つ。
 */
function freshSide(style: IndustryStyle, s: StyleSnapshot, href: string, range: DashboardRange, now: Date): StyleSideCard {
  const restaurant = style === 'restaurant'
  const sorted = newestRequestedFirst(s.newBookings)
  const list: StyleSideBooking[] = (restaurant ? sorted : sorted.slice(0, SIDE_BOOKINGS)).map((b) => ({
    id: b.id, when: formatListTimestamp(b.startsAt, { timeZone: s.timeZone, now }), name: withHonorific(b.name, 'さま'),
    people: restaurant ? b.partySize : null, source: b.source, sourceName: sideSourceName(style, b.source, b.entryPoint),
    ...(restaurant ? { storeId: b.storeId } : {}),
  }))
  const count = restaurant ? (s.unconfirmedNewBookingsCount ?? sorted.length) : sorted.length
  return {
    id: 'new', title: `新着予約（${restaurant ? `${RANGE_WORD.today}入った` : newBookingsPeriod(s, range, now)}）`, help: restaurant ? RESTAURANT_NEW_HELP : NEW_HELP, link: { label: '一覧', href },
    ...newBookingsBody(list, count),
    ...(restaurant ? { unconfirmed: list } : {}),
  }
}

/** 飲食の新着予約から、画面で確認済みにした（送っている途中を含む）予約を外して、行・件数・要約を数え直す。 */
export function withoutAcknowledged(card: StyleSideCard, hidden: ReadonlySet<string>): StyleSideCard {
  if (!card.unconfirmed || !hidden.size) return card
  const rest = card.unconfirmed.filter((b) => !hidden.has(b.id))
  const removed = card.unconfirmed.length - rest.length
  if (!removed) return card
  return { ...card, ...newBookingsBody(rest, Math.max(0, (card.count ?? card.unconfirmed.length) - removed)), unconfirmed: rest }
}

function sideFor(style: IndustryStyle, s: StyleSnapshot, sch: StyleSchedule, href: string, range: DashboardRange, now: Date): StyleSideCard[] {
  const tz = s.timeZone
  const fresh = freshSide(style, s, href, range, now)
  const pay: StyleSideCard = { id: 'pay', title: 'お支払い（今日）', help: '今日の入金はオンライン（Stripe）で受け取った額です。売上（料金×確定数）とは別の数です。', rows: [{ label: '今日の入金・未払い・返金', value: '—' }], ...(style === 'restaurant' ? {} : { action: { label: 'お支払いを見る', icon: 'send' as const } }), summary: UNKNOWN_SUMMARY }
  // ↑ 飲食店のお支払いの画面はまだ無いので、押しても進めないボタンは出さない（12/21 Masato：今は隠して、あとで作る）。
  const cards = [fresh, pay]
  // 口（summary・schedule）から返らないカードは消さずに置き、値は「—」。押すと準備中の窓（口が要る）。
  const waiting = (id: string, title: string, rows: string[], action: string): StyleSideCard => ({ id, title, rows: rows.map((label) => ({ label, value: '—' })), action: { label: action, icon: 'send' }, summary: UNKNOWN_SUMMARY })
  // 席のキャンセル待ちは予約の口とは別の口（キャンセル待ちの一覧）から画面が読む。ここは読めるまでの形（「—」と一覧への行き先）。
  const seatWaitlist: StyleSideCard = { id: 'waitlist', title: '席のキャンセル待ち', rows: [{ label: '待っている人', value: '—' }], link: { label: 'すべて見る', href: '/restaurant-test/reservations/waitlist' }, summary: UNKNOWN_SUMMARY }
  if (style === 'restaurant') {
    // 中身は今日の予約の口から画面が重ねる（today-care.tsx）。重ねる前も「なし」「—」にせず、確認できないことを出す。
    const care: StyleSideCard = { id: 'care', title: '今日気をつけること', rows: [{ label: 'アレルギー', value: '確認できません' }], summary: { text: 'アレルギーを確認できません', tone: 'warning' }, unreadable: true }
    cards.push(care, seatWaitlist)
  }
  if (style === 'salon') cards.push(waiting('rebook', '次回予約がまだ', ['今日来た人のうち次の予約がまだ'], 'LINE で次回を案内する'))
  if (style === 'consult' || style === 'hotel') {
    const availableSlots = bookableScheduleSlots(sch)
    const byCol = sch.columns.map((c) => { const slots = availableSlots.filter((x) => x.columnId === c.id).sort((a, b) => compareInstant(a.startsAt, b.startsAt)); return slots.length ? { label: c.name, value: `${hm(slots[0].startsAt, tz)}〜${hm(slots.at(-1)!.endsAt, tz)}` } : null }).filter((x): x is { label: string; value: string } => Boolean(x))
    // 開いた中身は理由の文、閉じた要約は空の値の言葉（空き0は「なし」、出せない時は「—」）。見出しの期間は予定表の期間から。
    const known = sch.availability.status === 'available'
    cards.push({ id: 'free', title: `${periodWord(sch, range, now).word}の空き`, rows: byCol.length ? byCol : [{ label: known ? '空きはありません' : '空きを出せません', value: '' }], summary: byCol.length ? { text: byCol.map((x) => `${x.label} ${x.value}`).join('・') } : known ? NONE_SUMMARY : UNKNOWN_SUMMARY })
  }
  return cards
}

const LINKS: Record<IndustryStyle, string> = { restaurant: '/restaurant-test/reservations', salon: '/booking/bookings', consult: '/booking/bookings', lesson: '/events', hotel: '/booking/bookings' }

export function toToday(style: IndustryStyle, s: StyleSnapshot, sch: StyleSchedule, selected: string, range: DashboardRange, now = new Date()): StyleToday {
  // 教室の管理は開催回を並べ、参加者ごとの予約は回の名簿で確認する。
  if (style === 'lesson') sch = { ...sch, entries: sch.entries.filter(entry => entry.kind === 'class') }
  const sorted = sch.entries.slice().sort((a, b) => compareInstant(a.startsAt, b.startsAt))
  const rows = sorted.map((e) => rowOf(style, e, sch, now))
  const dayRows = rows.filter((_, i) => parts(sorted[i].startsAt, sch.timeZone).date === selected)
  return {
    style, asOf: s.asOf, hoursLabel: null,
    staff: sch.columns.filter((c) => c.kind !== 'unassigned').map((c) => ({ id: c.id, name: c.name })),
    kpis: kpisFor(style, s, range),
    alert: null,
    rows, rowsNote: `${formatNumber(rows.length)}件中 1〜${formatNumber(rows.length)}件`,
    bookingCount: s.metrics.bookings?.status === 'available' ? s.metrics.bookings.value : null,
    board: boardOf(style, sch, now),
    week: sch.calendarView === 'week' || range === 'week' || (sch.display === 'calendar' && sch.calendarView === 'day') ? weekOf(sch, now) : null,
    month: range === 'month' ? monthOf(sch, selected, now, dayRows) : null,
    roster: null,
    side: sideFor(style, s, sch, LINKS[style], range, now),
  }
}

/* ── 分析 ── */
type Menu = { menuId: string; bookings: number; visits: number; cancellations: number; estimatedRevenue: number | null; noShowRate?: StyleMetric }
type Staff = { staffId: string; bookings: number; utilization?: StyleMetric; designationRate?: StyleMetric; nextBookingRate?: StyleMetric; returnRate?: StyleMetric }
type Funnel = { route: string; friends?: number; bookings: number; performed: number; won: number }

const TABS: Record<IndustryStyle, [string, string][]> = {
  // 来店と席・取りこぼし・お客さま・LINE の効果は中身がまだ無いので出さない（12/21 Masato：今は隠して、あとで作る）。
  restaurant: [['reservations', '予約'], ['payments', 'お支払い'], ['checkout','お会計']],
  salon: [['overview', '概要'], ['customers', 'お客さま'], ['staff', styleTerm('salon', 'V29')], ['menu', 'メニュー'], ['route', '経路と LINE'], ['cancel', 'キャンセル'], ['payments', 'お支払い']],
  consult: [['overview', '概要'], ['staff', '担当者'], ['kinds', '面談の種類'], ['funnel', '流入と成果'], ['time', '時間帯'], ['cancel', '取消と無断'], ['payments', 'お支払い']],
  lesson: [['overview', '概要'], ['classes', '出席とクラス'], ['retention', '継続と退会'], ['trial', '体験と入会'], ['teachers', '講師'], ['line', 'LINE の効果'], ['payments', 'お支払い']],
  hotel: [['overview', '概要'], ['customers', 'お客さま'], ['staff', styleTerm('hotel', 'V29')], ['menu', 'プラン'], ['route', '経路と LINE'], ['cancel', 'キャンセル'], ['payments', 'お支払い']],
}
/** 画面に出している分析の切り口（URL の ?sub= を確かめる）。 */
export const ANALYTICS_TAB_IDS: Record<IndustryStyle, string[]> = Object.fromEntries(Object.entries(TABS).map(([style, tabs]) => [style, tabs.map(([id]) => id)])) as Record<IndustryStyle, string[]>

const cell = (m?: StyleMetric | number | null) => {
  if (m === undefined || m === null) return { text: '—' }
  if (typeof m === 'number') return { text: m.toLocaleString('ja-JP') }
  const v = metricValue(m)
  return v.value === null ? { text: '—', note: !isRate(m) ? undefined : m.status === 'insufficient_sample' ? '出せない' : m.status === 'unconfigured' ? '未設定' : undefined } : { text: v.valueText ?? `${v.value}${v.unit === '%' ? '%' : ''}` }
}

/**
 * いまは無いコースは名前を出せず見分けられないので、1行に足し合わせる。無断率は割る前の件数どうしを足して出し直す。
 * 店の最低件数は画面に届かないので、件数不足で伏せた行が1つでもあれば、まとめた率も伏せる。
 */
function mergeUnnamedMenus(menus: Menu[], isUnnamed: (menuId: string) => boolean): Menu[] {
  const unnamed = menus.filter((menu) => isUnnamed(menu.menuId))
  if (unnamed.length < 2) return menus
  const sum = (key: 'bookings' | 'visits' | 'cancellations') => unnamed.reduce((total, menu) => total + menu[key], 0)
  const rates = unnamed.map((menu) => menu.noShowRate)
  const numerator = rates.reduce((total, rate) => total + (rate?.numerator ?? NaN), 0), denominator = rates.reduce((total, rate) => total + (rate?.denominator ?? NaN), 0)
  const hidden = rates.find((rate) => rate && rate.status !== 'available')
  const noShowRate = hidden ? { ...hidden, value: null, numerator, denominator }
    : rates[0] && denominator > 0 && Number.isFinite(numerator) ? { ...rates[0], numerator, denominator, value: numerator / denominator } : undefined
  const merged: Menu = { ...unnamed[0], bookings: sum('bookings'), visits: sum('visits'), cancellations: sum('cancellations'), noShowRate }
  return menus.flatMap((menu) => menu === unnamed[0] ? [merged] : unnamed.includes(menu) ? [] : [menu])
}

export function toAnalytics(style: IndustryStyle, s: StyleSnapshot & { analytics: StyleAnalyticsData }, tab: string, names: Record<string, string>): StyleAnalytics {
  const tabs = TABS[style].map(([id, label]) => ({ id, label }))
  if(style==='restaurant'&&tab==='checkout')return checkoutAnalytics(s.analytics.checkout,tabs)
  if (tab === 'payments') return paymentAnalytics(s, tabs)
  const a = s.analytics
  const pm = (a.periodMetrics as Record<string, StyleMetric> | undefined) ?? s.metrics
  const card = (id: string, key: string, title: string, lower = false) => {
    const v = metricValue(pm[key])
    return { id, title, valueText: v.value === null ? '—' : v.valueText ?? v.value.toLocaleString('ja-JP'), unit: v.valueText ? '' : v.unit, delta: metricDelta(pm[key], s.previous[key], lower) as { text: string; tone: 'up' | 'down' } | null, help: pm[key]?.formula || v.reason || title }
  }
  const cards = style === 'consult'
    ? [card('bookings', 'bookings', '予約'), card('visits', 'visits', '実施'), card('conversion', 'conversionRate', '成約率（90日）'), card('noshow', 'noShowRate', styleTerm(style, 'V21'), true), card('cancel', 'cancelRate', '取消率', true), card('return', 'returnRate', '再来率')]
    : style === 'lesson'
      ? [card('classes', 'classes', 'クラス'), card('visits', 'visits', '出席'), card('fill', 'classroomOccupancy', '教室の埋まり'), card('online', 'onlineOccupancy', 'オンラインの埋まり'), card('trial', 'trialConversion', '体験→入会'), card('noshow', 'noShowRate', styleTerm(style, 'V21'), true)]
      : [card('bookings', 'bookings', style === 'restaurant' ? '予約の件数' : '予約数'), card('visits', 'visits', style === 'restaurant' ? '来店した人数' : style === 'hotel' ? 'ご利用数' : '来店数'), style === 'salon' ? card('revenue', 'estimatedRevenue', '見込み売上') : card('guests', 'guests', style === 'restaurant' ? '予約の人数' : '人数'), card('rebook', 'nextBookingRate', '次回予約率'), card('return', 'returnRate', '再来率'), card('noshow', 'noShowRate', '無断キャンセル率', true)]
  const chart = dailyAnalyticsSeries(style, a.dailyComparison)
  let table: StyleAnalytics['table']
  if (style === 'consult') {
    const f = (a.funnel as Funnel[] | undefined) ?? []
    table = { title: '流入と成果（友だち→予約→実施→成約）', help: '流入経路ごとの数です。', link: { label: '人を見る', href: '/friends' }, columns: [{ label: '流入経路' }, { label: '友だち', align: 'right' }, { label: '予約', align: 'right' }, { label: '実施', align: 'right' }, { label: '成約', align: 'right' }], rows: f.map((r) => ({ id: r.route, name: r.route === 'unknown' ? '経路が分からない' : r.route, sub: '', cells: [cell(r.friends ?? null), cell(r.bookings), cell(r.performed), cell(r.won)] })) }
  } else if (style === 'salon' || style === 'lesson' || style === 'hotel') {
    const st = (a.staff as Staff[] | undefined) ?? []
    table = { title: styleTerm(style, 'V29'), help: `${styleTerm(style, 'V29')}ごとの数です。率は標本が少ないときは出しません（0% とは違います）。`, columns: [{ label: styleTerm(style, 'V29') }, { label: '予約', align: 'right' }, { label: '稼働率', align: 'right' }, { label: '指名率', align: 'right' }, { label: '次回予約率', align: 'right' }, { label: '再来率', align: 'right' }], rows: st.map((r) => ({ id: r.staffId, name: names[r.staffId] ?? r.staffId, sub: '', cells: [cell(r.bookings), cell(r.utilization), cell(r.designationRate), cell(r.nextBookingRate), cell(r.returnRate)] })) }
  } else {
    const knownMenu = (id: string) => names[id] ?? (id === 'null' || !id ? '席のみ' : id === 'unknown' ? 'コースが分からない' : null)
    const mn = mergeUnnamedMenus((a.menus as Menu[] | undefined) ?? [], (id) => knownMenu(id) === null)
    table = { title: 'コースごとの予約', help: 'コース（メニュー）ごとの数です。無断率は件数が少ないときは「—」です。', columns: [{ label: 'コース' }, { label: '予約', align: 'right' }, { label: '来店', align: 'right' }, { label: '取消', align: 'right' }, { label: '無断率', align: 'right' }], rows: mn.map((r) => ({ id: r.menuId, name: knownMenu(r.menuId) ?? 'いまは無いコース', sub: '', cells: [cell(r.bookings), cell(r.visits), cell(r.cancellations), { text: cell(r.noShowRate).text }] })) }
  }
  const side: StyleAnalytics['side'] = [
    paymentAnalyticsSide(s),
    { id: 'how', title: '数え方', rows: [], note: style === 'consult' ? '面談日で数えます。予約が入った日で数えるのは「新着予約」だけです。' : style === 'hotel' ? 'ご利用日で数えます。予約が入った日で数えるのは「新着予約」だけです。' : '来店日・開催日で数えます。予約が入った日で数えるのは「新着予約」だけです。' },
  ]
  return { tabs, tab: tabs.some((t) => t.id === tab) ? tab : tabs[0].id, cards, chart, table, side }
}

/* ── 表示を変える ── */
const CARD_LABEL: Record<string, string> = {
  'connection-alert': '接続の異常の帯', 'channel-close-alert': 'ほかの予約サイトの空きを閉じるお知らせ', 'today-seats': '席', reservations: '予約', customers: 'お客さま', analytics: '分析',
  ledger: '台帳', consultations: '面談', 'results-pending': '結果待ち', staff: '担当者', classes: 'クラス', members: '会員', trials: '体験',
  'getting-started': 'はじめにやること', inbox: '受信箱', deliveries: '配信',
}
const BASE: Record<IndustryStyle, string> = { restaurant: '飲食店', salon: 'サロン', consult: '面談・相談', lesson: '教室・レッスン', hotel: 'ホテル' }

export function toLayout(style: IndustryStyle, cards: StyleCard[], version: number, defaults?: StyleCard[], selection?: Pick<StyleLayout, 'metricIds' | 'metricsCustomized'>): StyleLayout {
  const changed = defaults ? cards.filter((c, i) => defaults[i]?.id !== c.id || defaults[i]?.visible !== c.visible).length : 0
  return { ...(selection ? { metricIds: selection.metricIds, metricsCustomized: selection.metricsCustomized } : {}), base: BASE[style], changed, version, cards: cards.map((c) => ({ id: c.id, label: CARD_LABEL[c.id] ?? c.id, on: c.visible, locked: c.id.endsWith('-alert') })) }
}

/** 分析の日数 → 口の from/to（to は含まない。選んだ日を最後の日にする）。 */
export function analyticsWindow(date: string, days: number): { from: string; to: string } {
  const end = new Date(`${date}T00:00:00Z`); end.setUTCDate(end.getUTCDate() + 1)
  const start = new Date(end); start.setUTCDate(start.getUTCDate() - days)
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) }
}
