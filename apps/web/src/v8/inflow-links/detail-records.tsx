'use client'

import { formatYen, type EntryRoute, type EntryRouteFunnel, type EntryRouteOrderSummary } from '@line-crm/shared'
import { formatNumber } from '@/lib/format'
import Card, { CardHeader } from '@/components/shared/card'
import { emptyValue } from '@/components/shared/empty-value'
import ListState from '@/components/shared/list-state'
import { useListUrlValue } from '@/components/shared/list-url-state'
import PageSizeSelect from '@/components/shared/page-size-select'
import Pagination from '@/components/shared/pagination'
import SearchField from '@/components/shared/search-field'
import Select from '@/components/shared/select'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { Tabs } from '@/components/shared/tabs'
import { DetailLoading } from '@/components/templates/detail-page'
import RouteFriendsTable, { isBlockedFriend, type AttributedFriend } from './detail-friends-table'
import { lastMonthKey, monthKeyOf, thisMonthKey } from './detail-months'
import type { LoadState, OrdersState } from './detail-stats'
import RefOrdersPanel from './ref-orders'
import styles from './detail.module.css'

type RecordTab = 'friends' | 'months' | 'orders'
type FriendState = 'all' | 'blocked' | 'converted'
type FriendPeriod = 'all' | 'this' | 'last'

const PERIODS: Array<{ value: FriendPeriod; label: string }> = [
  { value: 'all', label: '全期間' },
  { value: 'this', label: '今月' },
  { value: 'last', label: '先月' },
]
const unknown = emptyValue('unknown')

/** 来た友だち・月別の内訳・注文。 */
export default function RouteRecords({ route, funnel, funnelState, onRetryFunnel, friends, friendsState, onRetryFriends, orders, ordersState }: {
  route: EntryRoute
  funnel: EntryRouteFunnel | null
  funnelState: LoadState
  onRetryFunnel: () => void
  friends: AttributedFriend[]
  friendsState: LoadState
  onRetryFriends: () => void
  orders: EntryRouteOrderSummary | null
  ordersState: OrdersState
}) {
  const [tab, setTab] = useListUrlValue<RecordTab>('records', 'friends')
  const [search, setSearch] = useListUrlValue('friendSearch', '')
  const [chip, setChip] = useListUrlValue<FriendState | 'month'>('friendChip', 'all')
  const [periodValue, setPeriod] = useListUrlValue<FriendPeriod>('friendPeriod', 'all')
  const [page, setPage] = useListUrlValue('friendPage', 1)
  const [pageSize, setPageSize] = useListUrlValue('friendPageSize', 20)
  // 前の画面の「今月」は期間へまとめた。残っている URL も同じ人を出す。
  const period = chip === 'month' && periodValue === 'all' ? 'this' : periodValue
  const state = chip === 'month' ? 'all' : chip

  const nobody = friendsState === 'ready' && friends.length === 0 && funnel?.friend_add_count === 0 && ordersState === 'ready' && orders?.total === 0
  if (nobody) return (
    <Card variant="form" gap="normal" aria-labelledby="route-records">
      <CardHeader size="stacked" titleId="route-records" title="来た友だち" />
      <ListState kind="empty" emptyPreset="readonly" title="まだ友だちはいません" description="ポスターを店頭に貼るか、URLを送ると、ここに並びます。" />
    </Card>
  )

  const word = search.trim().toLocaleLowerCase('ja')
  const month = period === 'this' ? thisMonthKey() : period === 'last' ? lastMonthKey() : null
  const rows = friends.filter((friend) => (!word || friend.displayName.toLocaleLowerCase('ja').includes(word))
    && (state !== 'blocked' || isBlockedFriend(friend))
    && (state !== 'converted' || Boolean(friend.conversion))
    && (!month || monthKeyOf(friend.trackedAt) === month))
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const current = Math.min(page, pageCount)
  const shown = rows.slice((current - 1) * pageSize, current * pageSize)
  const states: Array<{ value: FriendState; label: string }> = [
    { value: 'all', label: 'すべての状態' },
    { value: 'blocked', label: `ブロック ${formatNumber(friends.filter(isBlockedFriend).length)}` },
    { value: 'converted', label: `成果あり ${formatNumber(friends.filter((friend) => Boolean(friend.conversion)).length)}` },
  ]
  const filterState = (value: string) => {
    if (chip === 'month') setPeriod(period)
    setChip(value as FriendState)
    setPage(1)
  }
  const filterPeriod = (value: string) => {
    if (chip === 'month') setChip('all')
    setPeriod(value as FriendPeriod)
    setPage(1)
  }

  const tools = tab !== 'friends' ? undefined : (
    <div className={styles.tools}>
      <div className={styles.searchBox}><SearchField aria-label="友だちの名前で探す" placeholder="名前で探す" value={search}
        onChange={(value) => { setSearch(value); setPage(1) }} onClear={() => { setSearch(''); setPage(1) }} /></div>
      <Select aria-label="友だちの状態" size="content" value={state} options={states} onChange={filterState} />
      <Select aria-label="期間" size="content" value={period} options={PERIODS} onChange={filterPeriod} />
      <PageSizeSelect label={null} value={pageSize} onChange={(value) => { setPageSize(value); setPage(1) }} />
    </div>
  )
  const item = (id: RecordTab, label: string, count?: number) => ({
    id: `route-records-${id}`, controls: 'route-records-panel', label, count, current: tab === id, onClick: () => setTab(id),
  })

  return (
    <Card overflow="hidden" aria-label="来た友だちと内訳">
      <div className={styles.recordTabs}>
        <Tabs label="来た友だちと内訳" actions={tools} items={[
          item('friends', '来た友だち', friendsState === 'ready' ? friends.length : undefined),
          item('months', '月別の内訳'),
          item('orders', '注文', ordersState === 'ready' ? orders?.total : undefined),
        ]} />
      </div>
      <div id="route-records-panel" role="tabpanel" aria-labelledby={`route-records-${tab}`}>
        {tab === 'orders' ? <div className={styles.recordPanel}><RefOrdersPanel refCode={route.refCode} /></div>
          : tab === 'months' ? <RouteMonths funnel={funnel} state={funnelState} onRetry={onRetryFunnel} />
            : friendsState === 'error' ? <ListState density="compact" kind="error" title="この経路から来た友だちを読み込めませんでした" onRetry={onRetryFriends} />
              : friendsState === 'loading' ? <DetailLoading label="この経路から来た友だちを読み込んでいます" />
                : rows.length === 0 ? <ListState kind="empty" emptyPreset="readonly"
                  title={friends.length > 0 ? '条件に合う友だちがいません' : 'まだ友だちはいません'}
                  description={friends.length > 0 ? '検索や絞り込みを変えてください。' : 'ポスターを店頭に貼るか、URLを送ると、ここに並びます。'} />
                  : <>
                    <RouteFriendsTable friends={shown} />
                    <div className={styles.pager}><Pagination page={current} pageCount={pageCount} onPageChange={setPage}
                      range={{ total: rows.length, first: (current - 1) * pageSize + 1, last: Math.min(current * pageSize, rows.length), unit: '人' }} /></div>
                  </>}
      </div>
    </Card>
  )
}

function RouteMonths({ funnel, state, onRetry }: { funnel: EntryRouteFunnel | null; state: LoadState; onRetry: () => void }) {
  if (state === 'loading') return <DetailLoading label="月別の内訳を読み込んでいます" />
  if (state === 'error' || !funnel) return <ListState density="compact" kind="error" title="月別の内訳を読み込めませんでした" onRetry={onRetry} />
  const months = funnel.monthly ?? []
  return <>
    {months.length === 0 ? <ListState kind="empty" emptyPreset="readonly" title="月別の内訳はまだありません" description="友だちになった人がいる月から並びます。" /> : (
      <DataTable>
        <thead><TableHeadRow><Th>月</Th><Th>友だち追加</Th><Th>いま残っている</Th><Th>ブロック</Th><Th>成果</Th><Th>金額</Th></TableHeadRow></thead>
        <tbody>{months.map((month) => (
          <Tr key={month.month}>
            <Td>{month.month}</Td><Td>{`${formatNumber(month.friendAddCount)} 人`}</Td>
            <Td>{`${formatNumber(month.remainingCount)} 人`}</Td><Td>{`${formatNumber(month.blockedCount)} 人`}</Td>
            <Td>{`${formatNumber(month.conversionCount)} 件`}</Td><Td>{formatYen(month.conversionValueSum, unknown)}</Td>
          </Tr>
        ))}</tbody>
      </DataTable>
    )}
    <p className={styles.monthTotal}>
      {`これまでの成果 ${formatNumber(funnel.cv_count)}件・フォーム ${formatNumber(funnel.form_submission_count)}件・友だち1人あたり ${formatYen(funnel.valuePerFriend, unknown)}`}
    </p>
  </>
}
