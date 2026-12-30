import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import ListState from '@/components/shared/list-state'
import StatusBadge from '@/components/shared/status-badge'
import type { UberDirectConnection } from '@/lib/api/helpers/line-delivery'
import styles from './line.module.css'

/** デリバリー › 受注。受け付けを始めるまでは、つながり方と次にすることだけを出す。 */
export default function LineOrders({ connection }: { connection: UberDirectConnection }) {
  const badge = connection.broken ? { tone: 'warning', label: 'つながっていません' } as const : connection.connected ? { tone: 'success', label: '接続済み' } as const : { tone: 'neutral', label: '未接続' } as const
  return <>
    <Card appearance="outlined" layout="vertical" padding="default" aria-label="Uber Direct"><div className={styles.direct}>
      <img className={styles.directMark} src="/service-icons/uber-direct.webp" alt="" width={40} height={40} />
      <span className={styles.directWords}><strong>Uber Direct</strong><span className={styles.note}>LINE で受けた注文をお届けします</span></span>
      <StatusBadge tone={badge.tone} size="delivery">{badge.label}</StatusBadge>
      {connection.connected && !connection.broken ? <Button href="/restaurant-test/delivery?view=settings">設定を開く</Button> : <Button href="/settings/connections">連携を開く</Button>}
    </div></Card>
    <ListState kind="empty" title="注文はまだありません" description="注文の受け付けは、まだ始められません。先に、メニューと値段を決めておけます。" />
  </>
}
