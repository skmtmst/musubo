import { useEffect, useRef, useState } from 'react'
import type { BookingPassPlan } from '@line-crm/shared'
import { bookingPassPlansApi } from '@/lib/api/helpers/gap3'

const NO_PLANS: BookingPassPlan[] = []

/** 一覧は読み終えた時だけ持つ。失敗と0件を取り違えない。 */
type PlanSnapshot = { scope: string; status: 'loading' | 'error' } | { scope: string; status: 'ready'; items: BookingPassPlan[] }

/** ページをすべて読み、販売中の券だけを選択肢にする。 */
export function usePassGrant(open: boolean, accountId: string, friendId: string) {
  const [snapshot, setSnapshot] = useState<PlanSnapshot | null>(null)
  const [attempt, setAttempt] = useState(0)
  // 開くたびに番号を進め、読み込んだ一覧をその窓だけで使う。
  const visit = useRef({ open, count: 0 })
  if (visit.current.open !== open) visit.current = { open, count: visit.current.count + 1 }
  const scope = `${accountId}:${friendId}:${open}:${visit.current.count}:${attempt}`
  const current = useRef(scope)
  current.current = scope
  useEffect(() => {
    if (!open) return
    let active = true
    setSnapshot({ scope, status: 'loading' })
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
    })().catch(() => { if (active && current.current === scope) setSnapshot({ scope, status: 'error' }) })
    return () => { active = false }
  }, [open, accountId, friendId, scope])
  const visible = snapshot?.scope === scope ? snapshot : null
  return { items: visible?.status === 'ready' ? visible.items : NO_PLANS, status: visible?.status ?? 'loading' as const, retry: () => setAttempt(value => value + 1) }
}
