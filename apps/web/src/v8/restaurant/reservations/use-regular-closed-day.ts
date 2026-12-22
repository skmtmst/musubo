'use client'

import { useEffect, useState } from 'react'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import { toYmd } from './format'

/** 選んだ日が定休日か。営業時間が分からない間・読めない時は false（予約の受付はサーバーが守る）。 */
export function useRegularClosedDay(accountId: string, storeId: string, day: Date, enabled: boolean): boolean {
  const date = toYmd(day)
  const key = JSON.stringify([accountId, storeId, date])
  const [result, setResult] = useState<{ key: string; closed: boolean } | null>(null)
  useEffect(() => {
    if (!enabled || !accountId || !storeId) return
    let current = true
    restaurantTestApi.openingHours(accountId, storeId, date).then((res) => {
      if (!current || !Array.isArray(res?.data?.hours)) return
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay()
      setResult({ key, closed: !res.data.hours.find((row) => row.weekday === weekday)?.periods.length })
    }).catch(() => { /* 営業時間が読めない日は、今までどおりの台帳を出す */ })
    return () => { current = false }
  }, [accountId, storeId, date, enabled, key])
  return enabled && result?.key === key && result.closed
}
