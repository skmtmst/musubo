import { formatNumber } from '@/lib/format'
import type { SeatWaitlistToday } from '@/v8/restaurant/seat-waitlist/public/today/index'
import type { StyleSideCard } from './model'

/**
 * 「今日の確認」の席のキャンセル待ちへ、キャンセル待ちの口から読んだ人数の札・閉じた時の要約・同じ店の一覧への行き先を重ねる。
 * 読まない間（閲覧のみ・役割の確認中・店が決まらない）は、項目を「—」のまま残す。
 */
export function withSeatWaitlist(cards: StyleSideCard[], waitlist: Pick<SeatWaitlistToday, 'active' | 'count' | 'summary' | 'href'>): StyleSideCard[] {
  if (!waitlist.active) return cards
  return cards.map((card) => (card.id !== 'waitlist' ? card : {
    ...card,
    count: waitlist.count ?? undefined,
    summary: waitlist.summary,
    badge: waitlist.count ? { label: `${formatNumber(waitlist.count)}人`, tone: 'warning' } : undefined,
    link: { label: 'すべて見る', href: waitlist.href },
  }))
}
