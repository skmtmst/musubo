'use client'

import { useEffect, useState } from 'react'
import { restaurantTestApi } from '@/lib/restaurant-test-api'
import { toYmd } from './format'

/**
 * 選んだ日が休みなら呼び名を返す。営業時間が分からない間・読めない時は null（予約の受付はサーバーが守る）。
 * Google の営業時間は特別休業も含むので「休業日」と呼ぶ。
 */
export function useRegularClosedDay(accountId: string, storeId: string, day: Date, enabled: boolean): '定休日' | '休業日' | null {
  const date = toYmd(day)
  const key = JSON.stringify([accountId, storeId, date])
  const [result, setResult] = useState<{ key: string; closed: '定休日' | '休業日' | null } | null>(null)
  useEffect(() => {
    if (!enabled || !accountId || !storeId) return
    let current = true
    restaurantTestApi.openingHours(accountId, storeId, date).then((res) => {
      if (!current || !Array.isArray(res?.data?.hours)) return
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay()
      setResult({ key, closed: res.data.hours.find((row) => row.weekday === weekday)?.periods.length ? null : res.data.googleStatus === 'connected' ? '休業日' : '定休日' })
    }).catch(() => { /* 営業時間が読めない日は、今までどおりの台帳を出す */ })
    return () => { current = false }
  }, [accountId, storeId, date, enabled, key])
  return enabled && result?.key === key ? result.closed : null
}
