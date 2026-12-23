'use client'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CalendarClock, Check } from 'lucide-react'
import { withHonorific, type ReservationBoardEntry } from '@line-crm/shared'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { dayTitle } from '@/v8/restaurant/closures/public/format/index'
import { hm } from '@/v8/restaurant/reservations/public/format/index'

/** 来店にする予約。warning は API の attendanceWarning（店の暦で判定。今日・過去・来店済みは null）。 */
export type FutureVisitTarget = {
  customerName: string
  startsAt: string
  warning?: ReservationBoardEntry['attendanceWarning']
}

/*
 * 先の日付の予約を来店にする前の確かめ。予約台帳とダッシュボードで同じ窓・同じ言葉を使う。
 * confirm は窓を出して答えを待つ（確かめ情報が無ければすぐ true）。scope が変わったら開いている窓は「やめる」で閉じる。
 */
export function useFutureVisitConfirm(scope: unknown): { confirm: (target: FutureVisitTarget) => Promise<boolean>; dialog: ReactNode } {
  const [open, setOpen] = useState<{ target: FutureVisitTarget; scope: unknown } | null>(null)
  const resolveRef = useRef<((ok: boolean) => void) | null>(null)
  const settle = (ok: boolean) => {
    const resolve = resolveRef.current
    resolveRef.current = null
    setOpen(null)
    resolve?.(ok)
  }
  const confirm = (target: FutureVisitTarget) => {
    if (!target.warning) return Promise.resolve(true)
    resolveRef.current?.(false)
    return new Promise<boolean>((resolve) => {
      resolveRef.current = resolve
      setOpen({ target, scope })
    })
  }
  useEffect(() => () => {
    const resolve = resolveRef.current
    resolveRef.current = null
    resolve?.(false)
  }, [scope])
  const shown = open?.scope === scope ? open : null
  const warning = shown?.target.warning
  const dialog = shown && warning ? (
    <ConfirmDialog
      open
      title="先の日付の予約を来店にしますか？"
      headerIcon={<CalendarClock size={20} />}
      description={`${withHonorific(shown.target.customerName)}の予約は${dayTitle(warning.reservationDate)} ${hm(shown.target.startsAt)}からです。今日（${dayTitle(warning.today)}）の来店ではありません。日付を確かめてから来店にしてください。`}
      confirmLabel="来店にする"
      confirmIcon={<Check size={16} />}
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  ) : null
  return { confirm, dialog }
}
