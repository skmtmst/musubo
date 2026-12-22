'use client'

import { useEffect, useState } from 'react'
import { formatDate, formatNumber } from '@/lib/format'
import { classifyAllergy, normalizePhone } from '@line-crm/shared'
import { restaurantTestApi } from '@/lib/restaurant-test-api'

/** 番号が最後まで入ってから調べる（携帯・IP 電話 11 桁、固定 10 桁）。 */
const complete = (digits: string) => digits.length >= (/^0[5789]0/.test(digits) ? 11 : 10)

/** 入れた電話番号の来店歴。同じ番号でも別の人のことがあるので、参考の文だけを返し、欄には入れない。 */
export function usePhoneVisitHint(open: boolean, accountId: string, storeId: string, phone: string): string {
  const digits = normalizePhone(phone)
  const [hint, setHint] = useState('')
  useEffect(() => {
    setHint('')
    if (!open || !accountId || !storeId || !complete(digits)) return
    let current = true
    const timer = setTimeout(() => {
      restaurantTestApi.customerHistory(accountId, storeId, { phone: digits }).then((res) => {
        const data = res?.data
        if (!current || !data?.visitCount) return
        const last = data.visits?.[0]
        const day = formatDate(last?.starts_at ?? null, { style: 'list-day', fallback: '' })
        const allergy = classifyAllergy(last?.allergy_note)
        setHint([`同じ電話番号の来店 ${formatNumber(data.visitCount)}回`, day ? `前回 ${day}` : '', allergy.state === 'present' ? `前回のアレルギー ${allergy.values.join('、')}` : ''].filter(Boolean).join('・'))
      }).catch(() => { /* 参考の情報なので、読めない時は何も出さない */ })
    }, 300)
    return () => { current = false; clearTimeout(timer) }
  }, [open, accountId, storeId, digits])
  return hint
}
