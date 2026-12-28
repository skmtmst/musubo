import ListState from '@/components/shared/list-state'
import StatusBadge from '@/components/shared/status-badge'
import { formatDate } from '@/components/ops/ops-ui'
import type { Referral } from './api'
import styles from './agency.module.css'

const STATUS = {
  applied: { label: '申し込み', tone: 'info' },
  trial: { label: '無料期間', tone: 'info' },
  active: { label: '契約中', tone: 'success' },
  past_due: { label: 'お支払い待ち', tone: 'warning' },
  ended: { label: '解約', tone: 'neutral' },
  rejected: { label: '見送り', tone: 'neutral' },
} as const

/** 紹介した契約先。会社名と状態だけを出し、担当者・メール・電話は出さない。 */
export default function ReferralList({ rows }: { rows: Referral[] }) {
  if (rows.length === 0) return <ListState kind="empty" title="紹介した契約先はまだありません" description="登録リンクから申し込みがあると、ここに出ます。" />
  return <ul className={styles.lines} aria-label="紹介した契約先">
    {rows.map((row) => <li key={row.id} className={styles.line}>
      <span><strong>{row.companyName}</strong><small>{`${formatDate(row.appliedAt).replace(/-/g, '/')} に申し込み${row.rewardUntil ? `・報酬は ${formatDate(row.rewardUntil).replace(/-/g, '/')} まで` : ''}`}</small></span>
      <StatusBadge tone={STATUS[row.status].tone}>{STATUS[row.status].label}</StatusBadge>
    </li>)}
  </ul>
}
