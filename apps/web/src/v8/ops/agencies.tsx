'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Building2, CalendarClock, Handshake, Plus, TrendingUp } from 'lucide-react'
import Button from '@/components/shared/button'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import ListToolbar from '@/components/shared/list-toolbar'
import StatusBadge from '@/components/shared/status-badge'
import { DataTable, DateCell, NameCell, RowNameLink, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { formatDate } from '@/components/ops/ops-ui'
import styles from '@/v8/agency/agency.module.css'
import { addAgency, loadAgencies, dayWord, percentWord, yen } from '@/v8/agency/public/kit/index'
import AgencyTabs from './agency-tabs'
import { OpsListPage } from './list-page'
import RewardPatterns from './reward-patterns'
import { AgencyInfoDialog } from './agency-dialogs'
import { OPS_READONLY_LOCK_REASON, useOpsReadOnlyState } from './use-ops-read-only'

export const AGENCY_STATUS = {
  invited: { label: '招待中', tone: 'warning' },
  active: { label: '利用中', tone: 'success' },
  stopped: { label: '停止中', tone: 'neutral' },
} as const

export default function OpsAgencies() {
  return useSearchParams().get('tab') === 'patterns' ? <RewardPatterns /> : <AgencyList />
}

function AgencyList() {
  const router = useRouter()
  const access = useOpsReadOnlyState()
  const lock = access === 'readonly' ? OPS_READONLY_LOCK_REASON : undefined
  const [data, setData] = useState<Awaited<ReturnType<typeof loadAgencies>> | null>(null)
  const [failed, setFailed] = useState(false)
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState(false)
  const load = useCallback(async () => {
    setFailed(false)
    try { setData(await loadAgencies()) } catch { setFailed(true) }
  }, [])
  useEffect(() => { void load() }, [load])
  const rows = data?.rows.filter((row) => row.name.includes(q.trim())) ?? []
  const summary = data?.summary

  return <OpsListPage title="代理店" help="代理店ごとに登録リンクを渡し、紹介で始まった契約の報酬を計算します。"
    tabs={<AgencyTabs current="list" />}
    actions={<Button variant="primary" lockedReason={lock} disabled={access === 'unknown'} onClick={() => setCreating(true)}><Plus aria-hidden="true" />代理店を追加</Button>}
    stats={<KpiBand>
      <KpiCard presentation="cell" icon={<Handshake size={16} aria-hidden="true" />} title="代理店" value={summary?.agencies ?? null} unit="社" detail="停止中を除く" />
      <KpiCard presentation="cell" icon={<Building2 size={16} aria-hidden="true" />} title="紹介した契約先" value={summary?.referrals ?? null} unit="社" detail="申し込みを含む" />
      <KpiCard presentation="cell" icon={<TrendingUp size={16} aria-hidden="true" />} title="今月の見込み" value={summary?.counting ?? null} unit="円" detail="翌月5日に確定します" />
      <KpiCard presentation="cell" icon={<CalendarClock size={16} aria-hidden="true" />} title="次に支払う額" value={summary?.nextAmount ?? null} unit="円" detail={summary?.nextPayOn ? `${dayWord(summary.nextPayOn)} まで` : '予定はありません'} />
    </KpiBand>}
    toolbar={<ListToolbar singleRow search={{ updateMode: 'immediate', value: q, onChange: setQ, placeholder: '代理店の名前で探す', label: '代理店を探す' }} />}>
    {failed ? <ListState kind="error" title="代理店を表示できませんでした" onRetry={() => load()} />
      : !data ? <ListState kind="loading" title="代理店を読み込んでいます" />
      : rows.length === 0 ? <ListState kind="empty" title={q ? '該当する代理店がありません' : '代理店はまだいません'} description={q ? undefined : '［代理店を追加］から始めます。'} />
      : <DataTable aria-label="代理店" columnSizing="content"><thead><TableHeadRow>
        <Th grow>名前</Th><Th>状態</Th><Th collapseAt="narrow">報酬パターン</Th><Th align="right" collapseAt="narrow">紹介</Th><Th align="right" collapseAt="narrow">今月の見込み</Th><Th align="right" className={styles.edge}>次のお支払い</Th><Th collapseAt="narrow">追加した日</Th>
      </TableHeadRow></thead><tbody>{rows.map((row) => {
        const href = `/ops/agencies/detail?id=${encodeURIComponent(row.id)}`
        const status = AGENCY_STATUS[row.status]
        return <Tr key={row.id} href={href}>
          <NameCell grow name={<RowNameLink href={href}>{row.name}</RowNameLink>} />
          <Td><StatusBadge tone={status.tone}>{status.label}</StatusBadge></Td>
          <Td collapseAt="narrow">{row.pattern ? `${row.pattern}・${percentWord(row.percent)}` : 'まだ選んでいません'}</Td>
          <Td align="right" collapseAt="narrow">{`${row.referrals} 社`}</Td>
          <Td align="right" collapseAt="narrow">{yen(row.counting)}</Td>
          <Td align="right" className={styles.edge}>{yen(row.nextAmount)}</Td>
          <DateCell collapseAt="narrow">{formatDate(row.createdAt).replace(/-/g, '/')}</DateCell>
        </Tr>
      })}</tbody></DataTable>}
    {creating ? <AgencyInfoDialog onSave={async (info) => { const added = await addAgency(info); router.push(`/ops/agencies/detail?id=${encodeURIComponent(added.id)}${added.mailSent ? '&added=1' : '&mail=failed'}`) }} onClose={() => setCreating(false)} /> : null}
  </OpsListPage>
}
