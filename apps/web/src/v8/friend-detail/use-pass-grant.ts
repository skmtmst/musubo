import { useEffect, useRef, useState } from 'react'
import type { BookingPassPlan } from '@line-crm/shared'
import { bookingPassPlansApi } from '@/lib/api/helpers/gap3'

/** ページをすべて読み、販売中の券だけを選択肢にする。 */
export function usePassGrant(open: boolean, accountId: string, friendId: string) {
  const [snapshot, setSnapshot] = useState<{ scope: string; items: BookingPassPlan[]; status: 'loading' | 'ready' | 'error' } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [mode, setMode] = useState('manual')
  const scope = `${accountId}:${friendId}:${open}:${attempt}`
  const current = useRef(scope)
  current.current = scope
  useEffect(() => {
    if (!open) return
    let active = true
    setSnapshot({ scope, items: [], status: 'loading' })
    setMode('manual')
    void (async () => {
      const items: BookingPassPlan[] = []
      for (let offset = 0; ; offset += 50) {
        const response = await bookingPassPlansApi.list(accountId, '', offset, 50)
        if (!active || current.current !== scope) return
        const page = response.data
        items.push(...page.items.filter(item => item.status === 'on_sale'))
        if (offset + page.items.length >= page.total || page.items.length === 0) break
      }
      setSnapshot({ scope, items, status: 'ready' })
      setMode(items[0]?.id ?? 'manual')
    })().catch(() => { if (active && current.current === scope) setSnapshot({ scope, items: [], status: 'error' }) })
    return () => { active = false }
  }, [open, accountId, friendId, scope])
  const visible = snapshot?.scope === scope ? snapshot : null
  return { items: visible?.items ?? [], status: visible?.status ?? 'loading', mode, setMode, retry: () => setAttempt(value => value + 1) }
}
