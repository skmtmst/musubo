'use client'

import { favoriteFilterChoices } from '@/components/shared/favorite-filters-menu'

import { formatYmd } from '@/lib/format'

import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { api, type OpsApplication } from '@/lib/api'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import ListState from '@/components/shared/list-state'
import ListToolbar from '@/components/shared/list-toolbar'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import TruncatedText from '@/components/shared/truncated-text'
import { ListPage } from '@/components/templates'
import Notice from '@/components/shared/notice'
import Pagination from '@/components/shared/pagination'
import StatusBadge from '@/components/shared/status-badge'
import ApplicationTabs from './application-tabs'
import PricingConditionManagement from './pricing-condition-management'
import { DataTable, TableHeadRow, Th, Tr, Td, RowNameLink, NameCell, DateCell } from '@/components/shared/table'

const STATUS: Record<OpsApplication['status'], string> = {
  pending: '未対応', contacted: '連絡中', approved: '承認済み',
  rejected: '見送り', activated: '利用開始済み',
}

export default function OpsApplications() {
  return useSearchParams().get('tab') === 'conditions' ? <PricingConditionManagement /> : <ApplicationList />
}

function ApplicationList() {
  const [rows, setRows] = useState<OpsApplication[]>([])
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = async () => {
    setError('')
    try {
      const res = await api.ops.applications.list()
      if (!res.success) { setError(res.error || '申込を読み込めませんでした'); return }
      setRows(res.data)
    } catch (caught) { setError(japaneseDetailOf(caught) || '申込を読み込めませんでした') }
    finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [])

  const visible = rows.filter((row) => {
    if (filter && row.status !== filter && !(filter === 'approved' && row.status === 'activated')) return false
    const query = q.trim().toLowerCase()
    return !query || [row.company_name, row.contact_name, row.email].some((value) => value.toLowerCase().includes(query))
  })
  const count = (status: OpsApplication['status']) => rows.filter((row) => row.status === status).length

  return <ListPage boardId="kWaRc" title="申込アカウント" help="申込内容を確認し、担当者から連絡した後に承認します。"
    tabs={<ApplicationTabs current="list" />}
    notice={<Notice tone="warn">承認するまで申込者はログインできません。操作は監査ログに記録されます。</Notice>}
    stats={<KpiBand>
      {([['未対応', count('pending'), '新しい申し込み'], ['連絡中', count('contacted'), '担当者の対応待ち'], ['承認済み', count('approved') + count('activated'), '招待メール送信済み'], ['見送り', count('rejected'), '利用不可']] as const).map(([label, value, description]) => <KpiCard key={label} title={label} value={loading || error ? null : value} unit="件" detail={description} presentation="band" loading={loading} />)}
    </KpiBand>}
    toolbar={<ListToolbar singleRow
      search={{ updateMode: 'immediate', value: q, onChange: setQ, placeholder: '会社名・担当者・メールで探す', label: '申込を探す' }}
      favoriteFilters={{ groups: [favoriteFilterChoices({ id: "applications-state", label: "申込の状態で絞り込む", defaultValue: "", value: filter, options: [
        { value: '', label: 'すべて', count: loading || error ? undefined : rows.length },
        ...(['pending', 'contacted', 'approved', 'rejected'] as const).map(key => ({ value: key, label: STATUS[key] })),
      ], onChange: setFilter })] }}
    />}
    listHelp="申込を選ぶと詳細が開きます。"
    pagination={!loading && !error ? <Pagination page={1} pageCount={1} onPageChange={() => {}} range={{ total: visible.length, first: visible.length ? 1 : 0, last: visible.length }} /> : undefined}
  >
    {loading ? <ListState kind="loading" title="申込を読み込んでいます" />
      : error ? <ListState kind="error" title="申込を表示できませんでした" description={error} onRetry={() => load()} />
      : visible.length === 0 ? <ListState kind="empty" emptyPreset={q.trim() || filter ? 'filtered' : 'readonly'} title="該当する申し込みがありません" description={q.trim() || filter ? undefined : '申し込みが届くと、ここに表示されます。'} />
      : <DataTable aria-label="申込アカウント" columnSizing="content"><thead><TableHeadRow><Th grow weight={1}>会社名</Th><Th collapseAt="narrow">担当者</Th><Th grow weight={1}>連絡先</Th><Th>きっかけ</Th><Th>状態</Th><Th>受付日</Th></TableHeadRow></thead><tbody>{visible.map((row) => {
        const href = `/ops/applications/detail?id=${encodeURIComponent(row.id)}`
        const tone = row.status === 'contacted' ? 'info' : row.status === 'approved' || row.status === 'activated' ? 'success' : row.status === 'pending' ? 'warning' : 'neutral'
        return <Tr key={row.id} href={href}>
          <NameCell grow weight={1} name={<RowNameLink href={href}>{row.company_name}</RowNameLink>} description={row.agency_name ? `代理店：${row.agency_name}` : undefined} />
          <Td collapseAt="narrow"><TruncatedText value={row.contact_name} /></Td>
          <NameCell grow weight={1} name={<TruncatedText value={row.email} />} description={row.phone || undefined} />
          <Td><TruncatedText value={row.referral_source ?? ''} /></Td>
          <Td><StatusBadge tone={tone}>{Object.prototype.hasOwnProperty.call(STATUS, row.status) ? STATUS[row.status] : '状態不明'}</StatusBadge></Td>
          <DateCell>{formatYmd(row.created_at).slice(5).replace('-', '/') || '—'}</DateCell>
        </Tr>
      })}</tbody></DataTable>}
  </ListPage>
}
