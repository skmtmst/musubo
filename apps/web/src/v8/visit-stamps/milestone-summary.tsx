'use client'
import type { VisitStampOperationStatus, VisitStampWallet } from '@line-crm/shared'
import { withHonorific } from '@line-crm/shared'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import { MILESTONE_FULL_NOTE, MILESTONE_FULL_TITLE, MILESTONE_KEEPS_STAMPS, MILESTONE_PENDING_STAFF, issuedCardLine, previousUsableCount, rewardGroupText } from './milestone'
import styles from './visit-stamps.module.css'

/*
 * 店で手入力で友だちを選んだときの、案Aの「今のカード」。
 * 「山田さん　2枚目　3 / 20」と、マスごとの特典の状態・前のカードで使える特典・満杯・処理中を出す。
 * 数はサーバーの progress・rewardGroups をそのまま使う。失効は［カードを失効させる］から1枚ずつ選ぶ。
 */

const GROUP_TONE = { unreached: 'neutral', available: 'success', selected: 'info', used: 'neutral', expired: 'warning' } as const

export function MilestoneSummary({ friendName, wallet, canManage, onRevoke }: {
  friendName: string; wallet: VisitStampWallet; canManage: boolean; onRevoke: () => void
}) {
  const line = issuedCardLine({ ordinal: wallet.ordinal, progress: wallet.progress, slotCount: wallet.slotCount })
  const previous = previousUsableCount(wallet.previousCards)
  const progress = wallet.progress ?? 0
  return (
    <div className={styles.currentCard} data-milestone-summary>
      <span>{`${withHonorific(friendName)}　${line ?? '今のカード'}`}</span>
      {(wallet.rewardGroups ?? []).map((group) => {
        const text = rewardGroupText(group, progress)
        return <StatusBadge key={group.stamps} size="compact" tone={GROUP_TONE[group.status]} title={`${text.title}：${text.note}`}>{`${text.title}　${text.note}`}</StatusBadge>
      })}
      {previous > 0 || wallet.hasMorePreviousCards ? <span>{`前のカードで使える特典 ${previous}件${wallet.hasMorePreviousCards ? '以上' : ''}`}</span> : null}
      {canManage ? <Button variant="text" textTone="danger" size="compact" onClick={onRevoke}>カードを失効させる</Button> : null}
      <span className="sr-only">{MILESTONE_KEEPS_STAMPS}</span>
    </div>
  )
}

/** 満杯の帯。満杯でなければ出さない。 */
export function MilestoneFullNotice({ wallet }: { wallet: Pick<VisitStampWallet, 'issuedStatus'> }) {
  if (wallet.issuedStatus !== 'full') return null
  return <Notice tone="success" compact heading={MILESTONE_FULL_TITLE} message={MILESTONE_FULL_NOTE} />
}

/** 処理中（409 operation_pending）。店の画面は同じ操作を［続ける］で進める。別の操作でやり直さない。 */
export function MilestonePendingNotice({ operation, busy, onResume }: {
  operation: Pick<VisitStampOperationStatus, 'status' | 'total' | 'applied'>; busy: boolean; onResume: () => void
}) {
  if (operation.status !== 'pending') return null
  const total = Math.abs(operation.total)
  const applied = Math.abs(operation.applied)
  return (
    <Notice tone="warn" compact message={`${MILESTONE_PENDING_STAFF}（${applied} / ${total}）`}
      action={<Button variant="secondary" size="compact" busy={busy} onClick={onResume}>続ける</Button>} />
  )
}
