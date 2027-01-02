'use client'

/*
 * 来店スタンプのタブ。この友だちのカードごとの数・特典・期限と、この店の記録を読むだけで出す（読み方は stamps-read）。
 * 押す・取り消す・失効させる操作は来店スタンプの画面が持つので、ここからは入口だけ出す。
 */
import { useEffect, useState } from 'react'
import { CalendarClock, Flag, Gift, Stamp } from 'lucide-react'
import type { VisitStampEntryPage } from '@line-crm/shared'
import Button from '@/components/shared/button'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import Pagination from '@/components/shared/pagination'
import { PAGE_SIZES } from '@/components/shared/page-size-options'
import { forbiddenMessageForRole } from '@/components/shared/role-forbidden-message'
import { isForbidden } from '@/components/shared/api-error-message'
import SectionHeader from '@/components/shared/section-header'
import { DelayedSkeleton, ListSkeleton } from '@/components/shared/skeleton'
import StatusBadge from '@/components/shared/status-badge'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import TruncatedText from '@/components/shared/truncated-text'
import { useAccount } from '@/contexts/account-context'
import { formatListDateTime, formatListDay } from '@/lib/format'
import { useStaffRole } from '@/lib/staff-role'
import { visitStampsApi } from '@/lib/visit-stamps-api'
import { historyRows } from '@/v8/visit-stamps/public/friend-stamps/index'
import { readFriendStamps, type FriendStamps, type StampCardView, type UsableReward } from './stamps-read'
import styles from './detail.module.css'

const [ROWS] = PAGE_SIZES as [number]
type Loaded<T> = { key: string } & ({ status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: T })

/** 読む相手（key）が変わったら前の結果を出さず、遅れて届いた返事も捨てる。 */
function useLoaded<T>(key: string, read: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ key, status: 'loading' })
  useEffect(() => {
    let alive = true
    setState({ key, status: 'loading' })
    read().then((data) => { if (alive) setState({ key, status: 'ready', data }) }, (error: unknown) => { if (alive) setState({ key, status: 'error', error }) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key が読む相手と読み直しの合図を全部持つ
  }, [key])
  return state.key === key ? state : { key, status: 'loading' }
}

const STATUS_BADGES = { full: ['success', 'ゴール'], expired: ['warning', '期限切れ'], revoked: ['neutral', '失効'] } as const

function CardSection({ card, onRetry }: { card: StampCardView; onRetry: () => void }) {
  const badge = card.state === 'ready' && card.status !== 'active' ? STATUS_BADGES[card.status] : null
  return (
    <section aria-label={card.name} className={styles.stampSection}>
      <SectionHeader inset="content" title={card.name} note={<span className={styles.stampBadges}>
        {card.tier ? <StatusBadge size="compact" tone="info">{card.tier}</StatusBadge> : null}
        {badge ? <StatusBadge size="compact" tone={badge[0]}>{badge[1]}</StatusBadge> : null}
        {card.state === 'leftover' ? <StatusBadge size="compact" tone="neutral">前のカード</StatusBadge> : null}
        {card.stopped ? <StatusBadge size="compact" tone="neutral">停止中</StatusBadge> : null}
      </span>} />
      {card.state === 'error' ? <ListState kind="error" density="compact" title="このカードの数を読み込めませんでした" error={card.error} onRetry={onRetry} />
        : card.state === 'unopened' ? <ListState kind="empty" title="この店では、まだこのカードを使っていません" description="前の店のカードやほかの店でためた数は、お客さまがカードを開いた時か、次に押した時に入ります。" />
          : card.state === 'leftover' ? <LeftoverNumbers card={card} /> : <CardNumbers card={card} />}
    </section>
  )
}

const usableDetail = (rewards: readonly UsableReward[]) => { const text = rewards.map((reward) => reward.text).join('、'); return <span title={text}>{text}</span> }

/** 前の店のカードは押せないので、たまった数と次の特典は出さない。 */
function LeftoverNumbers({ card }: { card: Extract<StampCardView, { state: 'leftover' }> }) {
  return (
    <KpiBand>
      <KpiCard presentation="band" icon={<Gift size={16} aria-hidden="true" />} title="使える特典" value={card.usable.length} unit="件" detail={usableDetail(card.usable)} />
      <KpiCard presentation="band" icon={<CalendarClock size={16} aria-hidden="true" />} title="期限" value={null} {...(card.expiresAt ? { valueText: formatListDay(card.expiresAt) } : { primaryText: '期限なし' })} unit=""
        detail={card.expiryDiffers ? 'いちばん早い特典の期限です' : card.expiresAt ? 'この日を過ぎると使えません' : '期限は決まっていません'} />
    </KpiBand>
  )
}

function CardNumbers({ card }: { card: Extract<StampCardView, { state: 'ready' }> }) {
  const live = card.status === 'active' || card.status === 'full'
  return (
    <KpiBand>
      <KpiCard presentation="band" icon={<Stamp size={16} aria-hidden="true" />} title="たまった数" value={card.count} valueText={card.slots ? `${card.count} / ${card.slots}` : undefined} valueTextWithUnit unit="個"
        detail={card.ordinal ? `${card.ordinal}枚目のカード` : '今のカード'} />
      <KpiCard presentation="band" icon={<Flag size={16} aria-hidden="true" />} title="次の特典まで" value={card.next?.remain ?? null} unit="個" detailLayout="single"
        detail={card.next?.text ?? (card.status === 'full' ? '次から新しいカードです' : live ? '次の特典はありません' : 'このカードは使えません')} />
      <KpiCard presentation="band" icon={<Gift size={16} aria-hidden="true" />} title="使える特典" value={card.settling ? null : card.usable.length} unit="件"
        detail={card.settling ? '押した数を反映しています' : card.usable.length ? usableDetail(card.usable) : '使える特典はありません'} />
      <KpiCard presentation="band" icon={<CalendarClock size={16} aria-hidden="true" />} title="期限" value={null} {...(card.expiresAt ? { valueText: formatListDay(card.expiresAt) } : { primaryText: '期限なし' })} unit=""
        detail={card.status === 'expired' ? '期限が切れています' : card.expiresAt ? 'この日を過ぎると使えません' : '期限は決まっていません'} />
    </KpiBand>
  )
}

function History({ state, page, storeName, onPageChange, onRetry }: { state: Loaded<VisitStampEntryPage>; page: number; storeName: string; onPageChange: (page: number) => void; onRetry: () => void }) {
  if (state.status === 'loading') return <DelayedSkeleton loading skeleton={<ListSkeleton rows={5} columns={4} />} />
  if (state.status === 'error') return <ListState kind="error" title="スタンプの履歴を読み込めませんでした" error={state.error} onRetry={onRetry} />
  const { items, total } = state.data
  if (total === 0) return <ListState kind="empty" title="この店でのスタンプの履歴はありません" description="押したり特典を使ったりすると、ここに日時と内容が出ます。" />
  return (
    <>
      <DataTable columnWeights={[3, 5, 3, 3]}>
        <thead><TableHeadRow><Th>日時</Th><Th grow>内容</Th><Th>増減</Th><Th>店</Th></TableHeadRow></thead>
        {/* 取り消しも1行で数える。元の行へまとめると、ページの行の数が件数と合わなくなる。 */}
        <tbody>{items.flatMap((entry) => historyRows([entry], () => undefined)).map((row) => (
          <Tr key={row.id}>
            <Td>{formatListDateTime(row.at)}</Td>
            <Td grow><TruncatedText value={row.why} /></Td>
            <Td><span title={row.countTitle}>{row.count}</span></Td>
            <Td><TruncatedText value={storeName} /></Td>
          </Tr>
        ))}</tbody>
      </DataTable>
      <Pagination page={page} pageCount={Math.ceil(total / ROWS)} onPageChange={onPageChange} correctOutOfRange range={{ total, first: (page - 1) * ROWS + 1, last: Math.min(page * ROWS, total) }} />
    </>
  )
}

export default function StampsTab({ friendId, accountId }: { friendId: string; accountId: string }) {
  const role = useStaffRole()
  const { accounts } = useAccount()
  const account = accounts.find((item) => item.id === accountId)
  const target = JSON.stringify([accountId, friendId])
  const [cardsRetry, setCardsRetry] = useState(0)
  const [historyRetry, setHistoryRetry] = useState(0)
  const [pageState, setPageState] = useState({ target, page: 1 })
  const page = pageState.target === target ? pageState.page : 1
  const stamps = useLoaded<FriendStamps>(JSON.stringify([target, cardsRetry]), () => readFriendStamps(accountId, friendId))
  const history = useLoaded<VisitStampEntryPage>(JSON.stringify([target, page, historyRetry]), async () => {
    const { data } = await visitStampsApi.entries({ accountId, friendId, page, pageSize: ROWS })
    if (!Array.isArray(data?.items) || !Number.isSafeInteger(data.total)) throw new Error('履歴を読み取れませんでした')
    return data
  })
  const retryCards = () => setCardsRetry((value) => value + 1)
  const retryHistory = () => setHistoryRetry((value) => value + 1)

  if (stamps.status === 'error' && isForbidden(stamps.error)) {
    return <div className={styles.pane}><ListState kind="forbidden" title="来店スタンプを見る権限がありません" description={forbiddenMessageForRole(role, 'store', { error: stamps.error })} onRetry={() => { retryCards(); retryHistory() }} /></div>
  }
  const cards = stamps.status === 'ready' ? stamps.data.cards : []
  const never = stamps.status === 'ready' && cards.every((card) => card.state === 'ready' && !card.used && card.usable.length === 0)
  const noHistory = history.status === 'ready' && history.data.total === 0
  return (
    <div className={styles.pane}>
      <SectionHeader inset="content" title="今のカード" actions={<Button href={`/visit-stamps?friend=${encodeURIComponent(friendId)}`}>来店スタンプで開く</Button>}
        help={stamps.status === 'ready' && stamps.data.shared ? '共通カードは、ほかの店でためた数も合わせて出します。共通カードに替える前の店のカードは、使える特典が残っている間だけ出します。' : undefined} helpLabel="今のカードの説明" />
      {stamps.status === 'loading' ? <DelayedSkeleton loading skeleton={<ListSkeleton rows={2} columns={4} />} />
        : stamps.status === 'error' ? <ListState kind="error" title="スタンプカードを読み込めませんでした" error={stamps.error} onRetry={retryCards} />
          : never ? <ListState kind="empty" title="まだスタンプはありません" description="来店してスタンプを押すと、ここにたまった数と使える特典が出ます。" />
            : cards.map((card) => <CardSection key={card.key} card={card} onRetry={retryCards} />)}
      {never && noHistory ? null : (
        <section aria-label="スタンプの履歴" className={styles.stampSection}>
          <SectionHeader inset="content" title="スタンプの履歴" note="この店の記録" />
          <History state={history} page={page} storeName={account?.displayName || account?.name || 'この店'} onPageChange={(next) => setPageState({ target, page: next })} onRetry={retryHistory} />
        </section>
      )}
    </div>
  )
}
