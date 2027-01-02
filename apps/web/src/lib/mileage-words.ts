import type { MileageHistoryItem } from '@/lib/api'
import { formatNumber } from '@/lib/format'

const ENTRY_TYPE_LABELS: Record<MileageHistoryItem['entryType'], string> = {
  grant: '付与',
  reversal: '取消',
  spend: '使用',
  expiration: '失効',
  adjustment: '手動調整',
}

const STATUS_LABELS: Record<MileageHistoryItem['status'], string> = {
  pending: '確定待ち',
  available: '利用可能',
  void: '取消済み',
}

export function mileageEntryTypeLabel(value: MileageHistoryItem['entryType']): string {
  return ENTRY_TYPE_LABELS[value]
}

export function mileageStatusLabel(value: MileageHistoryItem['status']): string {
  return STATUS_LABELS[value]
}

export function formatMileageChange(value: number): string {
  const number = formatNumber(Math.abs(value))
  if (value > 0) return `+${number}`
  if (value < 0) return `−${number}`
  return '0'
}
