'use client'

import { favoriteFilterChoices } from '@/components/shared/favorite-filters-menu';
import { formatYen } from '@line-crm/shared';

import { useListUrlValue } from '@/components/shared/list-url-state'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Repeat2, Play, Pause, CreditCard } from 'lucide-react'
import TextLink from '@/components/shared/text-link'
import Button from '@/components/shared/button'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import Disclosure from '@/components/shared/disclosure'
import ListToolbar from '@/components/shared/list-toolbar';
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import Pagination from '@/components/shared/pagination'
import SearchField from '@/components/shared/search-field'
import PageSizeSelect from '@/components/shared/page-size-select'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import { RowMenu } from '@/components/shared/row-actions'
import { ActionCell, DataTable, Td, Th, TableHeadRow, Tr } from '@/components/shared/table'
import ListRange from '@/components/ui/list-range'
import { ApiError, api, type EcSubscription, type EcSubscriptionList } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import shared from './screen.module.css'
import styles from './subscriptions.module.css'
import { formatDate as polishFormatDate } from '@/lib/format'


import { emptyValue } from '@/components/shared/empty-value'

function shortDate(value: string | null): string {
  return polishFormatDate(value, { style: 'list-day', fallback: '—' })
}

const FILTERS = [
  { key: 'all', label: 'すべて' },
  { key: 'active', label: '続いている' },
  { key: 'at_risk', label: '支払いを確認' },
  { key: 'paused', label: '休止中' },
  { key: 'cancelled', label: '止まった' },
] as const
type Filter = typeof FILTERS[number]['key']

const STATUS_TONE: Record<EcSubscription['status'], StatusBadgeTone> = { active: 'success', paused: 'neutral', at_risk: 'info', cancelled: 'neutral' }

export default function EcSubscriptions({ accountId, canEdit = true }: { accountId: string | null; canEdit?: boolean }) {
  const lockedReason = usePermissionLockReason(canEdit, 'manager')
  const [v8PageSize, setV8PageSize] = useState(20)
  const pageSize = v8PageSize
  const loadGeneration = useRef(0)
  const [data, setData] = useState<EcSubscriptionList | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'empty' | 'error' | 'forbidden'>('loading')
  const [filter, setFilter] = useListUrlValue<Filter>('filter', 'all')
  // 行の「その他」メニューの開き先
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const [search, setSearch] = useListUrlValue('q', '')
  const [page, setPage] = useListUrlValue('page', 1)
  /** 絞り込みに合う総数。サーバが数える。 */
  const [total, setTotal] = useState(0)

  /*
   * 表示条件(ようす)は**サーバへ渡す**。手元で絞ると、ページごとに
   * 絞ることになって「N件中M件」が合わなくなる。検索の言葉だけは、いまも
   * ページの中だけで効く(サーバ側に検索が無いため。下の文言でそう伝える)。
   */
  const load = useCallback(async () => {
    const generation = ++loadGeneration.current
    if (!accountId) {
      setData(null)
      setState('empty')
      return
    }
    setState('loading')
    try {
      const response = await api.ecCommerce.subscriptions({
        lineAccountId: accountId,
        status: filter === 'all' ? undefined : filter,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      })
      if (generation !== loadGeneration.current) return
      if (!response.success || !Array.isArray(response.data?.items)) throw new Error('invalid_subscription_response')
      setData(response.data)
      setTotal(response.pagination?.total ?? response.data.items.length)
      // ROOT32：表示条件で0件になったときは「まだありません」にせず、
      // 条件の切り替え（タブ）を残したまま「条件に合うものはありません」を出す。
      setState(response.data.items.length || filter !== 'all' ? 'ready' : 'empty')
    } catch (error) {
      if (generation !== loadGeneration.current) return
      setState(error instanceof ApiError && error.status === 403 ? 'forbidden' : 'error')
    }
  }, [accountId, filter, page, pageSize])

  useEffect(() => { void load() }, [load])
  // 表示条件やアカウントを変えたら先頭のページへ戻す。
  useEffect(() => { setPage(1) }, [accountId, filter])

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!needle) return data?.items ?? []
    return (data?.items ?? []).filter((item) => [item.ownerName, item.petName, item.contractNumber, item.items]
      .some((value) => value?.toLowerCase().includes(needle)))
  }, [data, search])

  if (state !== 'ready') {
    return (
      <ListState
        kind={state}
        title={state === 'empty' && !accountId ? 'LINEアカウントを選択してください' : state === 'empty' ? '定期便はまだありません' : undefined}
        description={state === 'empty' && !accountId ? 'LINEアカウントを選ぶ欄で、確認するアカウントを選びます。' : state === 'empty' ? 'ECから定期便が届くと、ここに並びます。' : undefined}
        onRetry={state === 'error' ? () => load() : undefined}
      />
    )
  }

  const summary = data?.summary
  return <>
    <KpiBand presentation="band">
      <KpiCard title="続いている定期便" icon={<Repeat2 size={16} />} value={summary?.active} unit="件" detail={summary?.monthlyAmount == null ? '今月の金額は未取得' : `今月 ${formatYen(summary.monthlyAmount)}`} />
      <KpiCard title="今月 はじまった" icon={<Play size={16} />} value={summary?.startedThisMonth} unit="件" detail="初回の発送済み —" help="初回の発送数はまだ数えていません。開始日はECの定期便から集計しています。" />
      <KpiCard title="今月 止まった" icon={<Pause size={16} />} value={summary?.cancelledThisMonth} unit="件" detail="休止 —・解約 —" help="休止と解約は現在の契約数です。今月の内訳は未取得です。" />
      <KpiCard title="支払いを確認" icon={<CreditCard size={16} />} value={summary?.atRisk} unit="件" detail="ECから届いた決済状態" />
    </KpiBand>
    <ListToolbar
      search={{ value: search, onChange: setSearch, placeholder: 'お客様の名前・ペット名・契約番号・中身で探す', label: '定期便を検索', width: 360 }}
      favoriteFilters={{ groups: [favoriteFilterChoices({ id: "subscriptions-state", label: "状態で絞り込む", defaultValue: "all", value: filter, options: FILTERS.map(item => ({ value: item.key, label: item.label })), onChange: setFilter })] }}
      actions={canEdit ? <Button href="/broadcasts/new" variant="text">対象を選んで送る</Button> : <Button variant="text" disabled lockedReason={lockedReason}>対象を選んで送る</Button>}
      trailing={<PageSizeSelect label={null} value={v8PageSize} options={[10, 20, 50]} onChange={value => { setV8PageSize(value); setPage(1) }} />}
    />
    {shown.length === 0 ? <ListState kind="empty" title="条件に合う定期便はありません" description="検索する言葉か表示条件を変えてください。" action={filter !== 'all' || search ? <Button onClick={() => { setFilter('all'); setSearch('') }}>条件を外す</Button> : undefined} /> : <DataTable label="定期便" density="compact" columns="minmax(0, 268fr) minmax(0, 94fr) minmax(0, 94fr) minmax(0, 86fr) minmax(0, 140fr) var(--tpl-sb-ec-col-menu)">
      <thead><TableHeadRow><Th>お客様と中身</Th><Th align="right">1回の金額</Th><Th>次の発送</Th><Th align="right">続いた回数</Th><Th>ようす</Th><Th aria-label="操作" /></TableHeadRow></thead>
      <tbody>{shown.map((item) => <Tr key={item.id} data-row-id={item.id}>
        <Td><span className={shared.stack}><span className={shared.main} title={item.ownerName ?? undefined}>{item.ownerName ?? 'お客様名 —'}{item.petName ? `（${item.petName}）` : ''}</span><span className={shared.sub} title={item.items ?? undefined}>{[item.items ?? '中身 未取得', item.cycle].filter(Boolean).join('・')}</span></span></Td>
        <Td align="right">{item.amount == null ? emptyValue('unknown') : `${formatYen(item.amount)}`}</Td>
        <Td>{shortDate(item.nextShippingAt)}</Td>
        <Td align="right">{item.continuedCount == null ? emptyValue('unknown') : `${formatNumber(item.continuedCount)}回`}</Td>
        <Td><span className={shared.stack}><StatusBadge tone={STATUS_TONE[item.status]} size="compact">{FILTERS.find((f) => f.key === item.status)?.label ?? item.statusLabel}</StatusBadge>{item.riskReason || item.cancellationReason ? <span className={shared.sub} title={item.riskReason ?? item.cancellationReason ?? undefined}>{item.riskReason ?? `理由「${item.cancellationReason}」`}</span> : null}</span></Td>
        {/* 行の右端は「…」1つ（B-253・絵 wqC8x）。中身を見る・ECで変更はその中。 */}
        <ActionCell><RowMenu label={`${item.ownerName ?? 'お客様'}のその他操作`} menuLabel="定期便の操作" open={openMenuId === item.id} onOpenChange={(open) => setOpenMenuId(open ? item.id : null)} items={[{ id: 'detail', label: '中身を見る', href: `/friends/detail?id=${encodeURIComponent(item.friendId)}` }, ...(item.manageUrl ? [{ id: 'manage', label: 'ECで変更', href: item.manageUrl, external: true }] : [])]} /></ActionCell>
      </Tr>)}</tbody>
    </DataTable>}
    <div className={shared.pager}>
      <p className={shared.minorText}>{search.trim() ? `このページの ${formatNumber(shown.length)} 件を表示（検索はページの中だけに効きます）` : <ListRange label={filter === 'all' ? '定期便' : '表示条件に合う定期便'} total={total} first={total === 0 ? 0 : (page - 1) * pageSize + 1} last={(page - 1) * pageSize + shown.length} />}{data && data.skipped.malformedSnapshots > 0 ? `／形が読めなかったお客様のぶん ${formatNumber(data.skipped.malformedSnapshots)} 件は数えていません` : ''}</p>
      <Pagination page={page} pageCount={Math.max(1, Math.ceil(total / pageSize))} onPageChange={setPage} ariaLabel="定期便のページ送り" />
    </div>
    <Notice tone="info" presentation="account-note" icon={null}>「支払いを確認」は EC から届いた決済状態です。将来止めるかどうかを予測した数字ではありません。「次の発送」は EC に登録された確定の予定日です。購入後の案内は <TextLink inline href="/nen-campaigns">NEN配信</TextLink> で管理します。</Notice>
    {(summary?.monthlyStats ?? []).length > 0 ? <Disclosure title="月別の定期便" size="compact" hint={summary?.monthlyAmount == null ? '今月の金額は未取得' : `今月 ${formatYen(summary.monthlyAmount)}`}><DataTable><thead><TableHeadRow><Th>月</Th><Th>契約数</Th><Th align="right">金額</Th></TableHeadRow></thead><tbody>{summary?.monthlyStats.slice(-6).map((item) => <Tr key={item.month}><Td>{item.month}</Td><Td>{formatNumber(item.count)} 件</Td><Td align="right">{formatYen(item.amount)}</Td></Tr>)}</tbody></DataTable></Disclosure> : null}
  </>
}
