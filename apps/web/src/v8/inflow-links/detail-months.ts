import { jstCalendar } from '@/lib/jst-datetime'

/** 月の区切りは日本時間。ブラウザの時計の地域に寄らない。 */
export function monthKeyOf(iso: string | null): string | null {
  if (!iso) return null
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : jstCalendar(date).toISOString().slice(0, 7)
}

export const thisMonthKey = (): string => jstCalendar().toISOString().slice(0, 7)

export function lastMonthKey(): string {
  const now = jstCalendar()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7)
}
