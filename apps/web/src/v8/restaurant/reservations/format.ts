import { knownValue } from '@/lib/known-value'
import { jstCalendar as japanCalendar } from '@/lib/jst-datetime'
import { normalizePhone, seatBoardEntry } from '@line-crm/shared'
/*
 * 予約台帳（l9NlC0・Z3FoM・・xzCK6）の表示の形。今の画面
 * （app/restaurant-test/v8/reservations.tsx・reservation-phone.tsx）から写し、絵の書き方に合わせた。
 */
import { formatDate, formatYmd } from '@/lib/format'
import type { RestaurantReservation, RestaurantTable } from '@/lib/restaurant-test-api'

export type LedgerView = 'today' | 'week' | 'month' | 'list'

export const INACTIVE_STATUSES = ['cancelled', 'no_show']

export const SOURCE_LABEL: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, {
  restaurant_board: 'レストランボード', reszaiko: 'RESZAIKO', hotpepper: 'Hot Pepper',
  tabelog: '食べログ', gurunavi: 'ぐるなび', ikyu: '一休', retty: 'Retty',
  line: 'LINE', phone: '電話', manual: '手動', other: 'その他', google_business_profile: 'Google',
})

/** 予約の経路・入口を組み合わせた表示上の予約元キー。入口が「その他」の時は manual と区別する。 */
export function reservationSourceKey(item: { source: string; entry_point?: string | null; entryPoint?: string | null }): string {
  const entry = item.entry_point ?? item.entryPoint
  return entry === 'other' ? 'other' : item.source
}

/** 予約元の色の組。LINE・レストランボード＝緑、予約媒体＝赤、電話・手動・その他＝灰。 */
export function sourceKind(source: string, entryPoint?: string | null): 'line' | 'media' | 'phone' {
  if (source === 'line' || source === 'restaurant_board') return 'line'
  if (source === 'phone' || source === 'manual' || source === 'other' || entryPoint === 'other') return 'phone'
  return 'media'
}

export function sourceName(source: string, entryPoint?: string | null): string {
  if (entryPoint === 'other') return 'その他'
  return knownValue(SOURCE_LABEL, source, source)
}

/** 押さえ（期限付きの仮押さえ）か。 */
export function isHold(item: RestaurantReservation): boolean {
  return item.status === 'pending' && Boolean(item.hold_expires_at)
}

/** 「秋の鹿肉コース」→「秋の鹿肉」（箱と次の予約は短く）。 */
export function shortCourse(name: string | null): string {
  const trimmed = (name ?? '').trim()
  if (!trimmed) return '席のみ'
  return trimmed.replace(/コース$/, '') || trimmed
}

export function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function toYmd(day: Date): string {
  return formatYmd(day)
}

function parseReservationDate(value: string | Date): Date {
  if (value instanceof Date) return value
  if (typeof value !== 'string') return new Date(Number.NaN)
  const trimmed = value.trim()
  if (!trimmed) return new Date(Number.NaN)
  // SQLite のオフセットなし日時は UTC。端末の時間帯に左右されないよう補う。
  const normalized = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed) && !/Z$|[+-]\d{2}:?\d{2}$/i.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed
  return new Date(normalized)
}

export function hm(value: string | Date): string {
  const date = parseReservationDate(value)
  if (Number.isNaN(date.getTime())) return '—'
  return formatDate(date,{style:'time'})
}

const WEEKDAY = ['日', '月', '火', '水', '木', '金', '土']

/** 日本時間の暦日だけを計算する。端末の時間帯や夏時間を使わない。 */
function civilDay(day: Date): Date {
  return new Date(`${toYmd(day)}T00:00:00Z`)
}

export function addDays(day: Date, offset: number): Date {
  const date = civilDay(day)
  date.setUTCDate(date.getUTCDate() + offset)
  return new Date(`${date.toISOString().slice(0, 10)}T00:00:00+09:00`)
}

/** 「10月2日（金）」 */
export function dayTitle(day: Date): string {
  const date = civilDay(day)
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日（${WEEKDAY[date.getUTCDay()]}）`
}

/** 「10月2日」 */
export function dayShort(day: Date): string {
  const date = civilDay(day)
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日`
}

/** 年をまたぐ予約も区別できる、日本時間の日時。 */
export function mdhm(value: string): string {
  const date = parseReservationDate(value)
  if (Number.isNaN(date.getTime())) return '—'
  const civil = civilDay(date)
  return `${civil.getUTCFullYear()}/${pad2(civil.getUTCMonth() + 1)}/${pad2(civil.getUTCDate())} ${hm(date)}`
}

/** 予約台帳と詳細で同じ日付表記を使う。 */
export function mdWeek(day: Date): string {
  return dayTitle(day)
}

/** 電話番号は真ん中を伏せる（「090-****-1234」）。サーバー側で既に伏せ字済みの場合はそのまま保つ。 */
import { maskPhone as shared_maskPhone } from '@line-crm/shared'
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return ''
  if (phone.includes('*')) return phone.trim()
  return shared_maskPhone(phone)
}

export function dayRange(day: Date): { from: string; to: string } {
  return { from: new Date(`${toYmd(day)}T00:00:00+09:00`).toISOString(), to: addDays(day, 1).toISOString() }
}

export function monthRange(day: Date): { from: string; to: string } {
  const date = civilDay(day)
  const first = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1))
  const next = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1))
  const midnight = (date: Date) => new Date(`${date.toISOString().slice(0, 10)}T00:00:00+09:00`).toISOString()
  return { from: midnight(first), to: midnight(next) }
}

export function weekRange(day: Date): { from: string; to: string } {
  const start = addDays(day, -((civilDay(day).getUTCDay() + 6) % 7))
  return { from: start.toISOString(), to: addDays(start, 7).toISOString() }
}

export function sameDay(a: Date, b: Date): boolean {
  return toYmd(a) === toYmd(b)
}

type StoppedTable = Pick<RestaurantTable, 'id' | 'code' | 'label'>

/**
 * 停止中で盤・座席表に出していない卓の知らせ。卓番ではなく、座席・卓管理で付けた表示名で書く。
 * 表示名は「2」のように数字だけのこともあるので、卓を止める確認の窓と同じく「卓「2」」の形にする。
 * storeTables は同じ店の卓すべて。表示名がほかの卓の表示名または卓番と同じならどの卓か分かるよう卓番を添える。
 */
export function stoppedTablesText(
  stopped: ReadonlyArray<StoppedTable>,
  storeTables: ReadonlyArray<Pick<RestaurantTable, 'id' | 'code' | 'label'>> = stopped,
): string {
  return `卓${stopped.map((table) => `「${stoppedTableName(table, storeTables)}」`).join('')}は停止中のため出していません`
}

function stoppedTableName(
  table: StoppedTable,
  storeTables: ReadonlyArray<Pick<RestaurantTable, 'id' | 'code' | 'label'>>,
): string {
  const code = trimmedText(table.code)
  const label = trimmedText(table.label)
  const displayName = effectiveTableName(table)
  if (!label || label === code) return code
  if (!storeTables.some((other) => other.id !== table.id && (effectiveTableName(other) === displayName || trimmedText(other.code) === displayName))) return label
  // 「個室B」と「個室」のように卓番が表示名で始まるときは、卓番だけで同じ言葉を重ねない。
  // 数字だけの表示名（「2」と卓番「21」など）は卓番の一部と紛れるので、重ねても添える。
  return !/^\d+$/.test(label) && code.startsWith(label) ? code : `${code}・${label}`
}

function effectiveTableName(table: Pick<RestaurantTable, 'code' | 'label'>): string {
  return trimmedText(table.label) || trimmedText(table.code)
}

function trimmedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 卓の並び：座席・卓管理のフロアの並び（行→列）。 */
export function floorOrder(a: RestaurantTable, b: RestaurantTable): number {
  return a.floor_y - b.floor_y || a.floor_x - b.floor_x || a.code.localeCompare(b.code, 'ja', { numeric: true })
}

export function minutesOf(value: string): number {
  const date = parseReservationDate(value)
  if (Number.isNaN(date.getTime())) return Number.NaN
  const jst=japanCalendar(date)
  return jst.getUTCHours() * 60 + jst.getUTCMinutes()
}

export function slotLabel(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes < 0) return '—'
  const total = Math.floor(minutes)
  return `${Math.floor(total / 60)}:${pad2(total % 60)}`
}

export type LedgerStatusInfo = {
  tone: 'info' | 'warning' | 'success' | 'neutral' | 'danger'
  label: string
}

/** 一覧の経路表示。ウォークイン印のメモを持つ手動予約はウォークインと示す。 */
export function reservationSourceLabel(item: Pick<RestaurantReservation, 'source' | 'note' | 'entry_point'>): string {
  if (item.entry_point === 'other') return 'その他'
  if (item.source === 'manual' && item.note?.trim().startsWith('ウォークイン')) return 'ウォークイン'
  const label = sourceName(item.source, item.entry_point).trim()
  return label || '—'
}

/** 予約に割り当てられた卓の表示名（結合卓は「＋」連結）。未配席は「—」。 */
export function reservationTableSummary(
  item: RestaurantReservation,
  tableById: ReadonlyMap<string, RestaurantTable>,
): { label: string; assigned: boolean } {
  const entry = seatBoardEntry(item as unknown as Record<string, unknown>)
  const ids = entry.resourceIds
  if (ids.length === 0) return { label: '—', assigned: false }
  const names = ids
    .map((id) => {
      const table = tableById.get(id)
      if (table) return table.label?.trim() || table.code
      return ids.length === 1 ? item.table_label?.trim() || '' : ''
    })
    .filter(Boolean)
  if (names.length > 0) return { label: names.join('＋'), assigned: true }
  if (item.table_label?.trim()) return { label: item.table_label.trim(), assigned: true }
  return { label: ids.join('＋'), assigned: true }
}

/** 一覧・詳細ドロワーで共通に使う予約の状態バッジ。確定でも卓が未割当なら「未配席」で注意を示す。 */
export function ledgerReservationStatus(item: RestaurantReservation, hasAssignedTable: boolean): LedgerStatusInfo {
  if (item.status === 'cancelled') return { tone: 'neutral', label: 'キャンセル' }
  if (item.status === 'no_show') return { tone: 'danger', label: '無断キャンセル' }
  if (item.departed_at || item.status === 'completed') return { tone: 'neutral', label: '退店済み' }
  if (isHold(item)) return { tone: 'neutral', label: '仮押さえ' }
  if (item.status === 'pending') return { tone: 'warning', label: '承認待ち' }
  if (item.arrived_at || item.status === 'visited' || item.status === 'seated') return { tone: 'success', label: '来店中' }
  if (item.status === 'confirmed' && !hasAssignedTable) return { tone: 'warning', label: '未配席' }
  if (item.status === 'confirmed') return { tone: 'info', label: '確定' }
  return { tone: 'neutral', label: '状態を確認できません' }
}

/** 名前（空白有無・大文字小文字を吸収）または正規化済み電話番号の部分一致。 */
export function matchesReservationSearch(item: Pick<RestaurantReservation, 'customer_name' | 'customer_phone'>, query: string): boolean {
  const trimmed = query.trim()
  if (!trimmed) return true
  const lower = trimmed.toLowerCase()
  const compact = lower.replace(/[\s\u3000]+/g, '')
  const nameLower = (item.customer_name ?? '').toLowerCase()
  const nameCompact = nameLower.replace(/[\s\u3000]+/g, '')
  if (nameLower.includes(lower) || (compact.length > 0 && nameCompact.includes(compact))) return true
  const phoneDigits = normalizePhone(trimmed)
  if (!phoneDigits) return false
  const itemPhone = item.customer_phone ? normalizePhone(item.customer_phone) : ''
  return itemPhone.includes(phoneDigits)
}
