'use client'

/* 回数券・月謝と、この友だちの予約への行き先。ほかのタブと同じ余白（.pane）の中にカードを置く。 */
import EntitlementsCard from './entitlements'
import TextLink from '@/components/shared/text-link'
import styles from './detail.module.css'

/** この人の名前で絞った予約の一覧（予約の一覧は ?q= で名前を探す。友だちの番号で絞る口はまだ無い）。 */
export function friendBookingsHref(friendName: string): string {
  const name = friendName.trim()
  return name ? `/booking/bookings?q=${encodeURIComponent(name)}` : '/booking/bookings'
}

export default function BookingsTab({ accountId, friendId, friendName, canEdit }: { accountId: string | null; friendId: string; friendName: string; canEdit: boolean }) {
  return (
    <div className={styles.pane}>
      <EntitlementsCard accountId={accountId} friendId={friendId} friendName={friendName} canEdit={canEdit} />
      <p className={styles.paneNote}>
        <TextLink inline href={friendBookingsHref(friendName)}>{friendName.trim() ? 'この人の予約を予約の一覧で見る' : '予約の一覧を見る'}</TextLink>
      </p>
    </div>
  )
}
