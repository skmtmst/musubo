'use client'
import type { VisitStampIssuedCard, VisitStampOperationStatus, VisitStampWallet } from '@line-crm/shared'
import { friendHonorific as withHonorific } from './display'
import Button from '@/components/shared/button'
import Notice, { NoticeStack } from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { RowActions } from '@/components/shared/row-actions'
import TruncatedText from '@/components/shared/truncated-text'
import { useNarrowViewport } from '@/lib/use-narrow-viewport'
import { MILESTONE_FULL_NOTE, MILESTONE_FULL_TITLE, issuedCardLine, previousCardsText, rewardGroupText } from './milestone'
import styles from './visit-stamps.module.css'

/*
 * 店で手入力の欄の、案Aの「今のカード」。記録の表と同じ表・列の幅・行末の「…」で並べる。
 * 列：誰に・カード（2枚目　3 / 20）・特典の状態・前のカード（最後まで読んだ数）・操作。
 * 数はサーバーの progress・rewardGroups をそのまま使う。失効は「…」の中から1枚ずつ選ぶ。
 */

const GROUP_TONE = { unreached: 'neutral', available: 'success', selected: 'info', used: 'neutral', expired: 'warning' } as const

export type MilestoneSummaryRow = {
  friendId: string
  friendName: string
  wallet: VisitStampWallet
  /** 最後まで読んだ前のカード。読めなかったときは null。 */
  previousCards: readonly VisitStampIssuedCard[] | null
}

export function MilestoneSummaryTable({ rows, canManage, onRevoke }: {
  rows: readonly MilestoneSummaryRow[]; canManage: boolean; onRevoke: (friendId: string) => void
}) {
  const mobile = useNarrowViewport(640)
  if (mobile) {
    return <div className={styles.mobileCards} data-design="visit-stamp-milestone" role="region" aria-label="今のカード">
      {rows.map((row) => {
        const name = (withHonorific(row.friendName) || 'お名前未登録')
        const progress = row.wallet.progress ?? 0
        const cardLine = issuedCardLine({ ordinal: row.wallet.ordinal, progress: row.wallet.progress, slotCount: row.wallet.slotCount }) ?? '今のカード'
        return <div key={row.friendId} className={styles.mobileCard} data-row-id={row.friendId}>
          <div className={styles.mobileCardHead}>
            <span className={styles.name}>{name}</span>
            <span className={styles.grow} aria-hidden="true" />
            <RowActions subjectName={`${name}のカード`}
              destructiveItem={canManage ? { id: 'revoke', label: 'カードを失効させる', onSelect: () => onRevoke(row.friendId) } : undefined} />
          </div>
          <span className={styles.strong}>{cardLine}</span>
          <div className={styles.mobileRewards}>{(row.wallet.rewardGroups ?? []).map((group) => {
            const text = rewardGroupText(group, progress)
            return <StatusBadge key={group.stamps} size="compact" tone={GROUP_TONE[group.status]} title={`${text.title}：${text.note}`}>{`${group.stamps}個　${group.status === 'available' ? '使えます' : text.note}`}</StatusBadge>
          })}</div>
          <span className={styles.muted}>{`前のカード：${previousCardsText(row.previousCards)}`}</span>
        </div>
      })}
    </div>
  }
  return <DataTable className={styles.historyTable} columnSizing="controls" data-design="visit-stamp-milestone" label="今のカード">
    <thead><TableHeadRow>
      <Th className={styles.colFriend}>誰に</Th>
      <Th className={styles.colWhen}>カード</Th>
      <Th grow>特典</Th>
      <Th className={styles.colActor}>前のカード</Th>
      <Th className={styles.colMenu}><span className="sr-only">操作</span></Th>
    </TableHeadRow></thead>
    <tbody>{rows.map((row) => {
      const name = (withHonorific(row.friendName) || 'お名前未登録')
      const progress = row.wallet.progress ?? 0
      return <Tr key={row.friendId} data-row-id={row.friendId}>
        <Td className={styles.colFriend}><TruncatedText className={styles.name} value={name} /></Td>
        <Td className={styles.colWhen}><TruncatedText className={styles.plain} value={issuedCardLine({ ordinal: row.wallet.ordinal, progress: row.wallet.progress, slotCount: row.wallet.slotCount }) ?? '今のカード'} /></Td>
        <Td grow>
          <span className={styles.currentCard}>{(row.wallet.rewardGroups ?? []).map((group) => {
            const text = rewardGroupText(group, progress)
            return <StatusBadge key={group.stamps} size="compact" tone={GROUP_TONE[group.status]} title={`${text.title}：${text.note}`}>{`${group.stamps}個　${group.status === 'available' ? '使えます' : text.note}`}</StatusBadge>
          })}</span>
        </Td>
        <Td className={styles.colActor}><TruncatedText className={styles.muted} value={previousCardsText(row.previousCards)} /></Td>
        <Td className={styles.colMenu}>
          <RowActions subjectName={`${name}のカード`}
            destructiveItem={canManage ? { id: 'revoke', label: 'カードを失効させる', onSelect: () => onRevoke(row.friendId) } : undefined} />
        </Td>
      </Tr>
    })}</tbody>
  </DataTable>
}

/** 表の下の帯。満杯・処理中を、どの人のことか名前を入れて並べる。間隔は NoticeStack が持つ。 */
export function MilestoneNotices({ rows, pending, resumingId, onResume }: {
  rows: readonly MilestoneSummaryRow[]
  /** what は何の処理か（例：旧特典の移動）。無い時は「操作」。total が 0（状態を読めない）の時は数を出さない。 */
  pending: ReadonlyArray<{ friendId: string; operation: Pick<VisitStampOperationStatus, 'id' | 'status' | 'total' | 'applied'>; what?: string }>
  resumingId: string | null
  onResume: (friendId: string, operationId: string) => void
}) {
  const name = (friendId: string) => (withHonorific(rows.find((row) => row.friendId === friendId)?.friendName) || 'お名前未登録')
  const full = rows.filter((row) => row.wallet.issuedStatus === 'full')
  const running = pending.filter((item) => item.operation.status === 'pending')
  if (full.length === 0 && running.length === 0) return null
  return <NoticeStack>
    {full.map((row) => <Notice key={`full-${row.friendId}`} tone="success" heading={`${name(row.friendId)}：${MILESTONE_FULL_TITLE}`} message={MILESTONE_FULL_NOTE} />)}
    {running.map(({ friendId, operation, what }) => (
      <Notice key={`pending-${operation.id}`} tone="warn" statusWord={false}
        message={`処理中：${name(friendId)}の${what ?? '操作'}${operation.total ? `（${Math.abs(operation.applied)} / ${Math.abs(operation.total)}）` : ''}。［続ける］で進めます`}
        action={<Button variant="secondary" size="compact" busy={resumingId === operation.id} onClick={() => onResume(friendId, operation.id)}>続ける</Button>} />
    ))}
  </NoticeStack>
}
