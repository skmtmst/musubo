import { useEffect, useState } from 'react'
import type { ReservationBoardEntry } from '@line-crm/shared'
import { allBoardPages } from '@/lib/api/helpers/reservation-board'

/** 月は既存の全ページ取得を使い、初回500件の制限や前の月の表示を引き継がない。 */
export function useMonthBoard({ enabled, accountId, storeId, from, to, revision = 0 }: {
  enabled: boolean
  accountId: string | null | undefined
  storeId: string
  from: string
  to: string
  revision?: number
}) {
  const [snapshot, setSnapshot] = useState<{ key: string; entries?: ReservationBoardEntry[]; error?: unknown } | null>(null)
  const [retry, setRetry] = useState(0)
  const key = `${accountId}:${storeId}:${from}:${to}:${revision}:${retry}`
  useEffect(() => {
    let current = true
    setSnapshot(null)
    if (enabled && accountId && storeId) {
      void allBoardPages('seats', accountId, from, to, storeId)
        .then(rows => { if (current) setSnapshot({ key, entries: rows }) })
        .catch(error => { if (current) setSnapshot({ key, error }) })
    }
    return () => { current = false }
  }, [enabled, accountId, storeId, from, to, key])
  const matched = enabled && snapshot?.key === key ? snapshot : null
  return {
    entries: matched?.entries ?? [],
    ready: Boolean(matched?.entries),
    error: matched?.error ?? null,
    reload: () => setRetry(value => value + 1),
  }
}
