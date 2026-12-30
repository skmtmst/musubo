import { formatYen } from '@line-crm/shared'
import { formatNumber } from '@/lib/format'

export function formatBulkMoneyNote(
  targets: ReadonlyArray<{ rewardAmountYen?: number | null; conversionValueYen?: number | null }>,
  options?: { action?: 'approved' | 'rejected' },
): string {
  if (targets.length === 0) return ''
  const allRewardsKnown = targets.every((target) => typeof target.rewardAmountYen === 'number')
  if (allRewardsKnown) {
    const totalReward = targets.reduce((sum, target) => sum + (target.rewardAmountYen ?? 0), 0)
    return `報酬 ${formatYen(totalReward)}`
  }
  const valued = targets.filter((target) => typeof target.conversionValueYen === 'number')
  const missingCount = targets.length - valued.length
  const missingNote = missingCount > 0 ? `（金額なし ${formatNumber(missingCount)} 件を除く）` : ''
  const isReject = options?.action === 'rejected'
  if (valued.length > 0) {
    const totalValue = valued.reduce((sum, target) => sum + (target.conversionValueYen ?? 0), 0)
    return isReject
      ? `成果の金額 ${formatYen(totalValue)}${missingNote}`
      : `成果の金額 ${formatYen(totalValue)}${missingNote}・報酬は認めた時に決まります`
  }
  return isReject ? '金額未設定' : '報酬は認めた時に決まります'
}
