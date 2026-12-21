import { CalendarCheck } from 'lucide-react'
import type { ActionMenuItem } from '@/components/shared/action-menu'
import type { SeatWaitlistEntry } from '@/lib/restaurant-test-api'
import { isActiveEntry, ledgerDayHref } from './model'

/**
 * 行の右端「…」の中身（ダッシュボードと一覧で同じ）。
 * どの行も、その日の予約台帳を開ける。終わっていない待ちには［予約にする］［取り消す］（赤・最後）を足す。
 * 書けない人は押せない形＋理由にする（隠さない）。
 */
export function seatWaitlistMenuItems(entry: SeatWaitlistEntry, { lockedReason, onConvert, onCancel }: {
  /** 書けない理由。未確認・書ける人は undefined。 */
  lockedReason?: string
  onConvert: (entry: SeatWaitlistEntry) => void
  onCancel: (entry: SeatWaitlistEntry) => void
}): ActionMenuItem[] {
  const items: ActionMenuItem[] = [{ id: 'ledger', label: '予約台帳でこの日を見る', href: ledgerDayHref(entry.starts_at, entry.store_id) }]
  if (!isActiveEntry(entry)) return items
  return [
    ...items,
    { id: 'convert', label: '予約にする', icon: <CalendarCheck size={16} aria-hidden="true" />, lockedReason, onSelect: () => onConvert(entry) },
    { id: 'cancel', label: '取り消す', tone: 'danger', lockedReason, onSelect: () => onCancel(entry) },
  ]
}
