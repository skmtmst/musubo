import type { StatusBadgeTone } from '@/components/shared/status-badge'
import { formatDate, formatYmd } from '@/lib/format'
import type { SeatWaitlistEntry } from '@/lib/restaurant-test-api'

/*
 * 席のキャンセル待ちの言葉・並べ方・数え方（画面に依らない関数）。
 * 状態は口の値をそのまま読む：待っている＝waiting、知らせた＝invited（返事の期限つき）、
 * 予約になった＝converted、期限切れ＝finished（返事の期限切れと受付の締め切りの両方）。取り消し済みの待ちは一覧に出さない。
 */

export type SeatWaitlistStatus = SeatWaitlistEntry['status']

/** 一覧で読む状態（取り消し済みの待ちは読まない）。 */
/**
 * ［空きを知らせる］を押せない理由。手で1人に知らせる口はまだ無く（送り方・返事の期限は別のカードで決める）、
 * 取り消しで空きが出た時の案内は口が自動で先頭の方へ送る。準備中の窓は出さず、押せない形でこの理由を出す。
 */
export const SEAT_WAITLIST_NOTIFY_UNAVAILABLE = '空きが出ると、登録の早い順に自動でLINEの案内を送ります。個別の手動送信はできません。自動の案内をお待ちください。'
export const LISTED_STATUSES: readonly SeatWaitlistStatus[] = ['waiting', 'invited', 'converted', 'finished']
/** まだ終わっていない待ち。ダッシュボードの「今日の確認」はこれだけを読む。 */
export const ACTIVE_STATUSES: readonly SeatWaitlistStatus[] = ['waiting', 'invited']

export const SEAT_WAITLIST_VIEWS = ['all', 'waiting', 'invited', 'converted', 'finished'] as const
export type SeatWaitlistView = (typeof SEAT_WAITLIST_VIEWS)[number]
export const VIEW_LABEL: Record<SeatWaitlistView, string> = {
  all: 'すべて', waiting: '待っています', invited: '知らせた', converted: '予約になった', finished: '期限切れ',
}

export function isSeatWaitlistView(value: string): value is SeatWaitlistView {
  return (SEAT_WAITLIST_VIEWS as readonly string[]).includes(value)
}

export function isActiveEntry(entry: Pick<SeatWaitlistEntry, 'status'>): boolean {
  return entry.status === 'waiting' || entry.status === 'invited'
}

/** 状態の札。知らせた待ちは返事の期限（仮押さえの終わり）を添える。期限が読めない時は期限を書かない。 */
export function describeSeatWaitlistStatus(entry: Pick<SeatWaitlistEntry, 'status' | 'hold_expires_at'>): { label: string; tone: StatusBadgeTone } {
  switch (entry.status) {
    case 'waiting': return { label: '待っています', tone: 'neutral' }
    case 'invited': {
      const until = formatDate(entry.hold_expires_at, { style: 'time', fallback: '' })
      return { label: until ? `知らせた（${until}まで）` : '知らせた', tone: 'info' }
    }
    case 'converted': return { label: '予約になった', tone: 'success' }
    case 'finished': return { label: '期限切れ', tone: 'warning' }
    default: return { label: '取り消し済み', tone: 'neutral' }
  }
}

/**
 * ダッシュボードの行の希望の時間（「19:00〜」）。今日の待ちは時刻だけ、ほかの日は月日を付ける。
 * 日時が読めない時は「—」だけにする（「—〜」にしない）。一覧の列は共通の ListDateTime で出す。
 */
export function desiredTimeText(startsAt: string, now: Date = new Date()): string {
  const text = formatDate(startsAt, { style: formatYmd(startsAt) === formatYmd(now) ? 'time' : 'list-time', now, fallback: '' })
  return text ? `${text}〜` : '—'
}

/** 終わっていない待ちを希望の早い順（同じ時間は登録の早い順）に先へ、終わった待ちは新しい順で後ろへ。 */
export function sortSeatWaitlist(entries: readonly SeatWaitlistEntry[]): SeatWaitlistEntry[] {
  return [...entries].sort((a, b) => {
    const activeA = isActiveEntry(a)
    if (activeA !== isActiveEntry(b)) return activeA ? -1 : 1
    const diff = Date.parse(a.starts_at) - Date.parse(b.starts_at)
    if (diff) return activeA ? diff : -diff
    return a.created_at.localeCompare(b.created_at)
  })
}

/** 全角・半角と空白の違いで見落とさないよう、比べる前にそろえる。 */
const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
const digitsOf = (value: string) => value.normalize('NFKC').replace(/\D/g, '')

/** 名前・電話番号で探す。電話番号は数字だけで比べる（ハイフンの有無を問わない）。 */
export function matchesSeatWaitlistSearch(entry: Pick<SeatWaitlistEntry, 'customer_name' | 'customer_phone'>, query: string): boolean {
  const q = normalize(query)
  if (!q) return true
  if (normalize(entry.customer_name).includes(q)) return true
  const digits = digitsOf(query)
  return digits.length >= 2 && digitsOf(entry.customer_phone ?? '').includes(digits)
}

export function filterSeatWaitlist(entries: readonly SeatWaitlistEntry[], view: SeatWaitlistView, query: string): SeatWaitlistEntry[] {
  return entries.filter((entry) => (view === 'all' ? LISTED_STATUSES.includes(entry.status) : entry.status === view) && matchesSeatWaitlistSearch(entry, query))
}

export type SeatWaitlistCounts = { waiting: number; invited: number; converted: number; finished: number }

/** 数の帯。待っている・知らせたは今の人数、予約になった・期限切れは希望の日時が今月（日本時間）の待ちを数える。 */
export function countSeatWaitlist(entries: readonly SeatWaitlistEntry[], now: Date = new Date()): SeatWaitlistCounts {
  const month = formatYmd(now).slice(0, 7)
  const thisMonth = (entry: SeatWaitlistEntry) => formatYmd(entry.starts_at).slice(0, 7) === month
  return {
    waiting: entries.filter((entry) => entry.status === 'waiting').length,
    invited: entries.filter((entry) => entry.status === 'invited').length,
    converted: entries.filter((entry) => entry.status === 'converted' && thisMonth(entry)).length,
    finished: entries.filter((entry) => entry.status === 'finished' && thisMonth(entry)).length,
  }
}

/** 予約台帳のその日と店舗。日時が読めない時は台帳の既定の日（店舗は保持）。 */
export function ledgerDayHref(startsAt: string, storeId?: string): string {
  const day = formatYmd(startsAt)
  const params = new URLSearchParams()
  if (day) params.set('date', day)
  if (storeId) params.set('store', storeId)
  const query = params.toString()
  return `/restaurant-test/reservations${query ? `?${query}` : ''}`
}

/** キャンセル待ちの一覧の URL。店を指定すると同じ店を開く。 */
export function seatWaitlistHref(storeId?: string | null): string {
  return storeId ? `/restaurant-test/reservations/waitlist?store=${encodeURIComponent(storeId)}` : '/restaurant-test/reservations/waitlist'
}
