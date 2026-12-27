import { Building2, CalendarClock, CircleCheck, TrendingUp } from 'lucide-react'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import type { AgencySummary } from './api'
import { dayWord } from './words'

export default function RewardStats({ summary }: { summary: AgencySummary }) {
  return <KpiBand>
    <KpiCard presentation="cell" icon={<TrendingUp size={16} aria-hidden="true" />} title="今月の見込み" value={summary.counting} unit="円" detail="翌月5日に確定します" />
    <KpiCard presentation="cell" icon={<CalendarClock size={16} aria-hidden="true" />} title="次のお支払い" value={summary.next?.amount ?? 0} unit="円" detail={summary.next ? `${dayWord(summary.next.payOn)} の予定` : '予定はありません'} />
    <KpiCard presentation="cell" icon={<CircleCheck size={16} aria-hidden="true" />} title="支払い済み" value={summary.paidTotal} unit="円" detail="これまでの合計" />
    <KpiCard presentation="cell" icon={<Building2 size={16} aria-hidden="true" />} title="紹介した契約先" value={summary.referrals} unit="社" detail={`契約中 ${summary.active} 社`} />
  </KpiBand>
}
