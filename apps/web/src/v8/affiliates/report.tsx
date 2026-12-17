'use client'

import { describeApiFailure } from '@/components/shared/api-error-message'
import { useDetailPanelUrl } from '@/components/shared/detail-panel'
import Pagination from '@/components/shared/pagination'
import { ListPagePagination } from '@/components/templates'

import { FolderDotName } from '@/components/shared/folder-dot'
import { useListUrlValue } from '@/components/shared/list-url-state'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useListItemHref, useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import { Banknote, Calculator, Download, ShoppingBag, Trophy } from 'lucide-react'
import { api, type ConversionApprovalItem } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import Button from '@/components/shared/button'
import SegmentedControl from '@/components/shared/segmented'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import { RowNameLink, DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { downloadCsv, pageCountOf, pageOf, formatYen, listAllConversionApprovals, reportMonthKey, type AffiliateItem, type AffiliateListRow, type ReportPeriod } from './display'
import AffiliateDrawer from './drawer'
import { rewardText, type Agg } from './report-values'
import { AffiliateArchiveDialog } from './dialogs'
import { AFFILIATE_TABLE_LAYOUT, AffiliateFrame, useAffiliateShell } from './frame'
import { AffiliateToolbar, PerPageSelect, RetryButton, RowMenu, SavedSelect, StateCard, ToolbarNotices } from './parts'
import styles from './affiliates.module.css'
import TruncatedText from '@/components/shared/truncated-text'
import PeriodPicker, { useReportPeriod } from '@/components/shared/period-picker'
import { csvFileName } from '@/lib/csv-file-name'
import { emptyValue } from '@/components/shared/empty-value'


type ViewKey = 'affiliate' | 'offer'

const SAVED_VIEWS = [
  { value: '', label: 'よく使う絞り込み' },
  { value: 'affiliate-this', label: 'アフィリエイターごと・今月' },
  { value: 'offer-this', label: '案件ごと・今月' },
  { value: 'affiliate-last', label: 'アフィリエイターごと・前の期間' },
  { value: 'offer-last', label: '案件ごと・前の期間' },
]

export default function ReportTab({ inFlightOps: externalOps }: { inFlightOps?: Set<string> } = {}) {
  const router = useRouter()
  const { readonly, narrow, accountId } = useAffiliateShell()
  const [items, setItems] = useState<ConversionApprovalItem[]>([])
  const [affiliates, setAffiliates] = useState<AffiliateItem[]>([])
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState('')
  const [query, setQuery] = useListUrlValue('q', '')
  const [view, setView] = useListUrlValue<ViewKey>('view', 'affiliate')
  const [page, setPage] = useListUrlValue('page', 1)
  const [pageSize, setPageSize] = useListUrlValue('pageSize', 20)
  const { days, setDays, range, customRange, setRange } = useReportPeriod()
  const periodLabel = customRange ? `${range.from}〜${range.to}` : `過去${days}日`
  const setPeriod = (period: ReportPeriod) => {
    if (period === 'all') { setDays(90); return }
    const month = reportMonthKey(period === 'last_month' ? -1 : 0)
    const from = `${month}-01`
    const date = new Date(`${from}T00:00:00Z`)
    const to = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).toISOString().slice(0, 10)
    setRange({ from, to })
  }
  const [saved, setSaved] = useState('')
  /* 見方の札を押したか（はじめはアフィリエイターごとで、どちらの札も押していない形）。 */
  const [drawerId, setDrawerId] = useDetailPanelUrl('affiliate')
  const itemHref = useListItemHref()
  const [archiveTarget, setArchiveTarget] = useState<{ id: string; name: string } | null>(null)
  const requestSeq = useRef(0)

  const load = useCallback(async () => {
    const seq = ++requestSeq.current
    setState('loading')
    setLoadError('')
    try {
      const [approved, affiliatesRes] = await Promise.all([listAllConversionApprovals('approved', 0, { accountId }), api.affiliates.list(accountId ?? undefined)])
      if (!affiliatesRes.success) throw new Error('紹介者を読み込めませんでした。集計は出していません。')
      if (approved.truncated) throw new Error('成果が取得の上限を超えています。全件を数えられないため、合計とCSVは出していません。')
      if (seq !== requestSeq.current) return
      setItems(approved.items)
      setAffiliates(affiliatesRes.data as unknown as AffiliateItem[])
      setState('ready')
    } catch (caught) {
      if (seq !== requestSeq.current) return
      setState('error')
      setLoadError(describeApiFailure(caught, '読み込み'))
    }
  }, [accountId])

  useEffect(() => {
    void load()
    return () => { requestSeq.current += 1 }
  }, [load, accountId])

  const fromTime = Date.parse(`${range.from}T00:00:00+09:00`)
  const toTime = Date.parse(`${range.to}T00:00:00+09:00`) + 86400_000
  const inPeriod = useMemo(() => items.filter((item) => { const time = Date.parse(item.createdAt); return time >= fromTime && time < toTime }), [items, fromTime, toTime])
  const inPrev = useMemo(() => items.filter((item) => { const time = Date.parse(item.createdAt); return time >= fromTime - (toTime - fromTime) && time < fromTime }), [items, fromTime, toTime])
  const rewardOf = (item: ConversionApprovalItem) => item.rewardAmount ?? 0

  const hasMissingReward = inPeriod.some((item) => item.rewardAmount == null)
  const hasMissingPrevReward = inPrev.some((item) => item.rewardAmount == null)
  const totalRevenue = inPeriod.reduce((sum, item) => sum + (item.value ?? 0), 0)
  const totalReward = inPeriod.reduce((sum, item) => sum + rewardOf(item), 0)
  const prevReward = inPrev.reduce((sum, item) => sum + rewardOf(item), 0)
  const perItem = inPeriod.length === 0 ? 0 : Math.round(totalReward / inPeriod.length)
  const prevPerItem = inPrev.length === 0 ? 0 : Math.round(prevReward / inPrev.length)

  const aggregate = useCallback((keyOf: (item: ConversionApprovalItem) => string, nameOf: (item: ConversionApprovalItem) => string): Map<string, Agg & { offers: Map<string, number> }> => {
    const map = new Map<string, Agg & { offers: Map<string, number> }>()
    for (const item of inPeriod) {
      const id = keyOf(item)
      const current = map.get(id) ?? { id, name: nameOf(item), sub: null, conversions: 0, revenue: 0, reward: 0, missingReward: false, prevReward: null, offers: new Map<string, number>() }
      current.conversions += 1
      current.revenue += item.value ?? 0
      current.reward += rewardOf(item)
      current.missingReward ||= item.rewardAmount == null
      if (item.offerName) current.offers.set(item.offerName, (current.offers.get(item.offerName) ?? 0) + 1)
      map.set(id, current)
    }
    return map
  }, [inPeriod])

  const prevOf = useCallback((keyOf: (item: ConversionApprovalItem) => string, id: string): number | null => {
    if (range.from == null) return null
    const rows = inPrev.filter((item) => keyOf(item) === id)
    if (rows.some((item) => item.rewardAmount == null)) return null
    return rows.reduce((sum, item) => sum + rewardOf(item), 0)
  }, [inPrev, range.from])

  const affiliateRows = useMemo<Agg[]>(() => {
    const keyOf = (item: ConversionApprovalItem) => item.affiliateId
    const map = aggregate(keyOf, (item) => item.affiliateName ?? affiliates.find((a) => a.id === item.affiliateId)?.name ?? '名前を読み込めませんでした')
    /* 期間に成果が無い人も「0件」で並べる。 */
    for (const affiliate of affiliates) {
      if (!map.has(affiliate.id)) map.set(affiliate.id, { id: affiliate.id, name: affiliate.name, sub: null, conversions: 0, revenue: 0, reward: 0, missingReward: false, prevReward: null, offers: new Map() })
    }
    return [...map.values()].map((row) => ({
      ...row,
      sub: [...row.offers].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
      prevReward: prevOf(keyOf, row.id),
    })).sort((a, b) => b.conversions - a.conversions || b.reward - a.reward)
  }, [affiliates, aggregate, prevOf])

  const offerRows = useMemo<Agg[]>(() => {
    const keyOf = (item: ConversionApprovalItem) => item.offerId ?? 'none'
    const map = aggregate(keyOf, (item) => item.offerName ?? '案件は未設定')
    return [...map.values()].map((row) => {
      const people = new Set(inPeriod.filter((item) => keyOf(item) === row.id).map((item) => item.affiliateId)).size
      return { ...row, sub: `${formatNumber(people)} 人が紹介`, prevReward: prevOf(keyOf, row.id) }
    }).sort((a, b) => b.conversions - a.conversions || b.reward - a.reward)
  }, [aggregate, inPeriod, prevOf])

  const rows = view === 'affiliate' ? affiliateRows : offerRows
  const shown = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('ja-JP')
    return rows.filter((row) => !needle || row.name.toLocaleLowerCase('ja-JP').includes(needle))
  }, [query, rows])

  const pageCount = pageCountOf(shown.length, pageSize)
  const currentPage = Math.min(Math.floor(page), pageCount)
  const paged = pageOf(shown, currentPage, pageSize)
  const filterKey = JSON.stringify([query, view, range.from, range.to, pageSize])
  const previousFilter = useRef(filterKey)
  useEffect(() => {
    if (previousFilter.current !== filterKey) {
      previousFilter.current = filterKey
      setPage(1)
    }
  }, [filterKey, setPage])

  const ready = state === 'ready'

  const exportCsv = () => {
    downloadCsv(csvFileName("アフィリエイト成果レポート"), view === 'affiliate'
      ? [['アフィリエイター', 'いちばん多い案件', '成果', '売上', '報酬', '前の期間の報酬'], ...shown.map((row) => [row.name, row.sub ?? '', row.conversions, row.revenue, row.missingReward ? '' : row.reward, row.prevReward ?? ''])]
      : [['案件', '成果', '売上', '報酬', '前の期間の報酬'], ...shown.map((row) => [row.name, row.conversions, row.revenue, row.missingReward ? '' : row.reward, row.prevReward ?? ''])])
  }


  const affiliate = affiliates.find(a => a.id === drawerId)
  const agg = affiliateRows.find(row => row.id === drawerId)
  const drawerRow: AffiliateListRow | null = affiliate ? { ...affiliate, totalClicks: 0, totalConversions: agg?.conversions ?? 0, totalRevenue: agg?.revenue ?? 0, rewardAmount: agg?.reward ?? 0, linkCount: 0, friendAdds: 0 } : null
  const openDrawer = (id: string) => setDrawerId(current => current === id ? null : id)

  const loadingWord = '読み込んでいます'
  const errorWord = '読み込めませんでした'
  const conversionsDelta = inPeriod.length - inPrev.length
  const stats = (
    <KpiBand>
      <KpiCard
        presentation="band"
        title="成果"
        icon={<Trophy size={16} aria-hidden="true" />}
        value={ready ? inPeriod.length : null}
        unit="件"
        detail={ready ? (false ? '期間内に認めた成果' : conversionsDelta === 0 ? '前の期間と同じ' : `前の期間より ${conversionsDelta > 0 ? '+' : '−'}${formatNumber(Math.abs(conversionsDelta))}`) : state === 'loading' ? loadingWord : errorWord}
      />
      <KpiCard
        presentation="band"
        title="売上"
        icon={<ShoppingBag size={16} aria-hidden="true" />}
        value={null}
        valueText={ready ? formatYen(totalRevenue) : emptyValue('unknown')}
        unit=""
        detail={ready ? '成果になった注文の合計' : state === 'loading' ? loadingWord : errorWord}
      />
      <KpiCard
        presentation="band"
        title="報酬"
        icon={<Banknote size={16} aria-hidden="true" />}
        value={null}
        valueText={ready && !hasMissingReward ? formatYen(totalReward) : emptyValue('unknown')}
        unit=""
        detail={ready ? (hasMissingReward ? '未確定の報酬があります' : totalRevenue > 0 ? `売上の ${(totalReward / totalRevenue * 100).toFixed(1)}%` : '売上なし') : state === 'loading' ? loadingWord : errorWord}
      />
      <KpiCard
        presentation="band"
        title="1件あたりの報酬"
        icon={<Calculator size={16} aria-hidden="true" />}
        value={null}
        valueText={ready && !hasMissingReward ? formatYen(perItem) : emptyValue('unknown')}
        unit=""
        detail={ready ? (hasMissingReward ? '未確定の報酬があります' : false ? '成果1件あたりの平均' : hasMissingPrevReward ? '前の期間の報酬は未確定です' : `前の期間 ${formatYen(prevPerItem)}`) : state === 'loading' ? loadingWord : errorWord}
      />
    </KpiBand>
  )

  const chips = (
    <SegmentedControl<'affiliate' | 'offer'>
      aria-label="見方"
      value={view}
      onChange={(next) => { setView(next); setSaved('') }}
      options={[
        { value: 'affiliate', label: 'アフィリエイターごと' },
        { value: 'offer', label: '案件ごと' },
      ]}
    />
  )

  const trailing = (
    <>
      <SavedSelect
        value={saved}
        options={SAVED_VIEWS}
        onChange={(value) => {
          setSaved(value)
          if (!value) return
          const [nextView, when] = value.split('-')
          setView(nextView === 'offer' ? 'offer' : 'affiliate')
          setPeriod(when === 'last' ? 'last_month' : 'this_month')
        }}
      />
      <PeriodPicker size="small" days={days} onChange={setDays} customRange={customRange} onRangeChange={setRange} />
      <PerPageSelect value={pageSize} onChange={setPageSize} />
    </>
  )

  const toolbar = (
    <AffiliateToolbar
      narrow={narrow}
      notices={<ToolbarNotices
        error={state === 'error' ? loadError : undefined}
      />}
      search={{ placeholder: view === 'affiliate' ? '名前で探す' : '案件名で探す', value: query, onChange: setQuery }}
      chips={chips}
      trailing={trailing}
    />
  )

  const table = (
    <div className={styles.tableWrap}>
      <DataTable columnLayout={AFFILIATE_TABLE_LAYOUT}>
        <thead>
          <TableHeadRow data-table-layout="columns">
            <Th grow>{view === 'affiliate' ? 'アフィリエイター（いちばん多い案件）' : '案件（紹介した人の数）'}</Th>
            <Th className={styles.colRepConv}>成果・売上</Th>
            <Th className={styles.colRepReward}>{false ? '報酬' : '報酬（前の期間より）'}</Th>
            <Th className={styles.colRepOps}><span className={styles.srOnly}>操作</span></Th>
          </TableHeadRow>
        </thead>
        <tbody>
          {paged.map((row) => (
            <Tr data-row-id={row.id} key={row.id} data-table-layout="columns" detailKey="affiliate" onOpen={() => openDrawer(row.id)}>
              <Td grow><FolderDotName>
                <span className={styles.stack}>
                  {view === 'affiliate' ? (
                    <RowNameLink onOpen={() => setDrawerId(row.id)} href={itemHref('affiliate', row.id)} title={row.name}>{row.name}</RowNameLink>
                  ) : (
                    <span><TruncatedText value={String(row.name ?? '')} /></span>
                  )}

                </span>
              </FolderDotName></Td>
              <Td className={styles.colRepConv}>
                <span className={styles.stack}>
                  <span className={styles.cellMain}>{`${formatNumber(row.conversions)}件`}</span>
                  <span className={styles.rowPlan}>{row.conversions > 0 && row.revenue > 0 ? formatYen(row.revenue) : emptyValue('unknown')}</span>
                </span>
              </Td>
              <Td className={styles.colRepReward}><span className={styles.cellStrong}>{rewardText(row)}</span></Td>
              <Td className={styles.colRepOps}>
                {view === 'affiliate' ? (
                  <RowMenu
                    label={`${row.name}の操作`}
                    items={[
                      { id: 'view', label: '成果を見る', onSelect: () => openDrawer(row.id) },
                      { id: 'approvals', label: 'この人の成果承認を開く', external: false, href: `/affiliates?tab=approvals&affiliate=${encodeURIComponent(row.id)}`, onSelect: () => router.push(`/affiliates?tab=approvals&affiliate=${encodeURIComponent(row.id)}`) },
                    ]}
                  />
                ) : null}
              </Td>
            </Tr>
          ))}
        </tbody>
      </DataTable>
    </div>
  )

  const body = state === 'loading' ? (
    <ListState kind="loading" title="レポートを読み込んでいます" />
  ) : state === 'error' ? (
    <StateCard tone="error" title="レポートを読み込めませんでした" description={loadError || '数の帯は「—」にしています。道具はそのまま使えます。'} action={<RetryButton onRetry={() => load()} />} />
  ) : rows.length === 0 ? (
    <StateCard icon={<Trophy size={16} aria-hidden="true" />} title="この期間の成果はありません" description="期間を変えると、ほかの月の成果が出ます" action={<Button type="button" onClick={() => setPeriod('all')}>過去90日にする</Button>} />
  ) : shown.length === 0 ? (
    <StateCard title="条件に合うものはありません" description="検索や絞り込みを外すと、すべて出ます" action={<Button type="button" onClick={() => setQuery('')}>条件を外す</Button>} />
  ) : (
    <>
      {table}
    </>
  )

  const pager = ready && shown.length > 0 ? (
    <ListPagePagination>
      <Pagination page={currentPage} pageCount={pageCount} onPageChange={setPage}
        range={{ total: shown.length, first: (currentPage - 1) * Math.max(1, pageSize) + 1, last: (currentPage - 1) * Math.max(1, pageSize) + paged.length }} />
    </ListPagePagination>
  ) : undefined
  const localAffiliateOpsRef = useRef(new Set<string>())
  const inFlightAffiliateOps = externalOps ?? localAffiliateOpsRef.current
  const latestAccountRef = useRef(accountId)
  latestAccountRef.current = accountId

  return (
    <AffiliateFrame
      explanation={`期間は${periodLabel}。数は「認めた成果」だけ。${hasMissingReward ? '未確定の報酬は金額を出さず、CSVも空欄にしています。' : ''}成果地点ごとのレポートは「分析 › レポート」で見られます。`}
      pagination={pager}
      help={view === 'affiliate'
          ? '行を押すと、その人の成果の明細（いつ・どの案件・いくら）を開きます。CSV は今の期間・今の並びで書き出します。'
          : '案件ごとの成果・売上・報酬です。CSV は今の期間・今の並びで書き出します。'}
      actions={<Button onClick={exportCsv} disabled={!ready || shown.length === 0}><Download size={16} aria-hidden="true" /> CSVで書き出す</Button>}
      stats={stats}
      toolbar={toolbar}
      overlays={<>
        {drawerRow ? (
          <AffiliateDrawer
            affiliate={drawerRow}
            accountId={accountId}
            readonly={readonly}
            startInEdit={false}
            linkBaseUrl={null}
            inFlightOps={inFlightAffiliateOps}
            onClose={() => setDrawerId(null)}
            onChanged={() => { if (latestAccountRef.current === accountId) void load() }}
            onStopRequest={(id, name) => setArchiveTarget({ id, name })}
          />
        ) : null}
        <AffiliateArchiveDialog
          target={archiveTarget}
          accountId={accountId}
          inFlightArchives={inFlightAffiliateOps}
          onClose={() => setArchiveTarget(null)}
          onChanged={() => { if (latestAccountRef.current === accountId) void load() }}
        />
      </>}
    >
      {body}
    </AffiliateFrame>
  )
}
