'use client'

import { useState } from 'react'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import { requestUnsavedAction } from '@/lib/unsaved-action'
import { emptyValue } from '@/components/shared/empty-value'
import { RowMenu } from '@/components/shared/row-actions'
import StatusBadge from '@/components/shared/status-badge'
import { DataTable, PersonCell, RowNameLink, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { INFLOW_TABLE_LAYOUT } from './table-layout'
import styles from './detail.module.css'

export interface AttributedFriend {
  id: string
  displayName: string
  trackedAt: string | null
  currentStatus?: string
  conversion?: string | null
}

export const isBlockedFriend = (friend: AttributedFriend) => (friend.currentStatus ?? '').includes('ブロック')
const when = (iso: string | null) => iso ? iso.slice(5, 16).replace('T', ' ').replaceAll('-', '/').replace(/^0/, '') : '日時不明'

function FriendState({ friend }: { friend: AttributedFriend }) {
  if (isBlockedFriend(friend)) return <StatusBadge tone="neutral" size="compact">ブロック</StatusBadge>
  if (friend.currentStatus === '友だち中') return <StatusBadge tone="success" size="compact">友だち</StatusBadge>
  return <span className={styles.cellSub}>{friend.currentStatus ?? emptyValue('unknown')}</span>
}

/** この経路から来た友だちの表。 */
export default function RouteFriendsTable({ friends }: { friends: AttributedFriend[] }) {
  const router = useRouter()
  const [openId, setOpenId] = useState<string | null>(null)
  // 左のカードに書きかけがある時は、移る前に同じ確認を通す。
  const go = (href: string) => { setOpenId(null); requestUnsavedAction(() => router.push(href)) }
  return (
    <DataTable columnLayout={INFLOW_TABLE_LAYOUT}>
      <thead>
        <TableHeadRow data-table-layout="columns">
          <Th className={styles.colWhen}>日時</Th>
          <Th grow className={styles.colFriend}>友だち</Th>
          <Th className={styles.colState}>今の状態</Th>
          <Th className={styles.colResult}>成果</Th>
          <Th className={styles.colMenu}><span className="sr-only">操作</span></Th>
        </TableHeadRow>
      </thead>
      <tbody>
        {friends.map((friend) => {
          const detail = `/friends/detail?id=${encodeURIComponent(friend.id)}`
          return (
            <Tr key={friend.id} data-table-layout="columns">
              <Td className={styles.colWhen}><span className={styles.when}>{when(friend.trackedAt)}</span></Td>
              <PersonCell grow className={styles.colFriend} avatarName={friend.displayName}
                name={<RowNameLink href={detail} title={friend.displayName}>{friend.displayName}</RowNameLink>} />
              <Td className={styles.colState}><FriendState friend={friend} /></Td>
              <Td className={styles.colResult}><span className={styles.cellText} title={friend.conversion ?? undefined}>{friend.conversion ?? emptyValue('unknown')}</span></Td>
              <Td className={styles.colMenu}>
                <div className={styles.menuBox}>
                  <RowMenu label={`「${friend.displayName}」の操作`} open={openId === friend.id} onOpenChange={(next) => setOpenId(next ? friend.id : null)}
                    items={[
                      { id: 'view', label: '友だちを見る', onSelect: () => go(detail) },
                      { id: 'chat', label: 'チャットを開く', onSelect: () => go(`/chats?friend=${encodeURIComponent(friend.id)}`) },
                    ]} />
                </div>
              </Td>
            </Tr>
          )
        })}
      </tbody>
    </DataTable>
  )
}
