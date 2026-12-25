'use client'

import { DataTable, RowNameLink, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { RowActions } from '@/components/shared/row-actions'
import { lockMenuItems } from '@/components/shared/permission-lock'
import TruncatedText from '@/components/shared/truncated-text'
import { shortDateTime, type HistoryRow } from './display'
import styles from './visit-stamps.module.css'

/** 記録の短い値は共通の1行省略、操作は共通の列配分へ渡す。 */
export default function HistoryTable({ rows, friendName, canViewFriends, canManage, canLegacy = false, onOpenFriend, onReverse, onLegacy }: {
  rows: HistoryRow[]
  friendName: (id: string) => string | undefined
  canViewFriends: boolean
  canManage: boolean
  /** 返却分を扱える（使うのは店員も可）。できない人には灰色＋理由で残す。 */
  canLegacy?: boolean
  onOpenFriend: (id: string) => void
  onReverse: (id: string) => void
  /** 旧ルールの返却分の扱いを決める。サーバーの印がある行だけに出す。 */
  onLegacy?: (row: HistoryRow) => void
}) {
  return <DataTable className={styles.historyTable} columnSizing="controls" mobileMinWidth="42rem" data-design="visit-stamp-history" label="スタンプ履歴">
    <thead><TableHeadRow>
      <Th className={styles.colWhen}>いつ</Th>
      <Th className={styles.colFriend} grow>誰に</Th>
      <Th className={styles.colCount}>何個</Th>
      <Th className={styles.colWhy}>何で</Th>
      <Th className={styles.colActor}>誰が</Th>
      <Th className={styles.colMenu}><span className="sr-only">操作</span></Th>
    </TableHeadRow></thead>
    <tbody>{rows.map(row => {
      const name = friendName(row.friendId)
      const label = name ?? '友だち'
      const href = canViewFriends && row.friendId && name !== undefined ? `/friends/detail?id=${encodeURIComponent(row.friendId)}` : null
      return <Tr key={row.id} data-row-id={row.id}>
        <Td className={styles.colWhen}><TruncatedText className={styles.plain} value={shortDateTime(row.at)} /></Td>
        <Td grow>{href ? <RowNameLink href={href} title={label}><TruncatedText value={label} /></RowNameLink> : <TruncatedText className={styles.name} value={label} />}</Td>
        <Td className={styles.colCount}><TruncatedText className={`${styles.countText} ${row.reversed ? styles.countReversed : ''}`} value={row.count} fullText={row.countTitle} /></Td>
        <Td className={styles.colWhy}><TruncatedText className={styles.muted} value={row.why} /></Td>
        <Td className={styles.colActor}><TruncatedText className={styles.muted} value={row.actor} /></Td>
        <Td className={styles.colMenu}>
          <RowActions subjectName={`${shortDateTime(row.at)} の記録`}
            menuItems={[
              ...(href ? [{ id: 'friend', label: '友だちの詳細を開く', external: false, href, onSelect: () => onOpenFriend(row.friendId) }] : []),
              ...(onLegacy && row.legacyRefund ? lockMenuItems(canLegacy, [{ id: 'legacy', label: '返った分の扱いを決める', onSelect: () => onLegacy(row) }]) : []),
            ]}
            destructiveItem={canManage && row.reversible ? { id: 'reverse', label: 'この記録を取り消す', onSelect: () => onReverse(row.id) } : undefined} />
        </Td>
      </Tr>})}</tbody>
  </DataTable>
}
