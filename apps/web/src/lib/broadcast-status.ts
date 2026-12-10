import type { ApiBroadcast } from '@/lib/api'

type BroadcastDeleteState = Pick<ApiBroadcast, 'status' | 'approvalStatus' | 'displayStatus'> & { fromHeadquarters?: boolean }

/** 承認待ち・期限切れ・統括配信を除き、下書きと予約中だけに削除を出す。 */
export function canDeleteBroadcastStatus(broadcast: BroadcastDeleteState, latestApprovalStatus?: ApiBroadcast['approvalStatus']): boolean {
  if (broadcast.fromHeadquarters === true) return false
  const approvalStatus = latestApprovalStatus ?? broadcast.approvalStatus
  if (approvalStatus === 'pending' || approvalStatus === 'expired') return false
  // 承認APIの状態を優先し、承認に由来する表示状態を送信の段階から再判定する。
  const staleApprovalDisplay = latestApprovalStatus !== undefined
    && (broadcast.displayStatus === 'pending_approval' || broadcast.displayStatus === 'expired')
  const displayStatus = staleApprovalDisplay ? broadcast.status : broadcast.displayStatus ?? broadcast.status
  return (broadcast.status === 'draft' || broadcast.status === 'scheduled')
    && (displayStatus === 'draft' || displayStatus === 'scheduled')
}
