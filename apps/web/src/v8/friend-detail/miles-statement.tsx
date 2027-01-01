'use client'

/*
 * この友だちのマイル（残高・確定待ち・これまで・履歴）。別の画面へ移らずに、マイルのタブの中で読む。
 * 増やす・減らす・確定・取り消しはマイル画面が持つので、ここからは入口だけ出す。
 */
import { useEffect, useState } from 'react'
import { Star } from 'lucide-react'
import Button from '@/components/shared/button'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import Pagination, { paginationSummary } from '@/components/shared/pagination'
import { PAGE_SIZES } from '@/components/shared/page-size-options'
import SectionHeader from '@/components/shared/section-header'
import { DelayedSkeleton, ListSkeleton } from '@/components/shared/skeleton'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { api, type MileageHistoryItem, type MileageSummary } from '@/lib/api'
import { formatListDateTime, formatNumber } from '@/lib/format'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { formatMileageChange, mileageEntryTypeLabel, mileageStatusLabel } from '@/lib/mileage-words'
import styles from './detail.module.css'

const HISTORY_LIMIT = 100
const [ROWS] = PAGE_SIZES
const RESTRICTED = '権限の外側にあるアカウントの記録'

type Loaded = { key: string; status: 'ready'; summary: MileageSummary; history: MileageHistoryItem[] } | { key: string; status: 'loading' } | { key: string; status: 'error' }

export default function MilesStatement({ friendId, accountId }: { friendId: string; accountId: string | null }) {
  const canAdjust = canManageRole(useStaffRole())
  const key = JSON.stringify([accountId, friendId])
  const [state, setState] = useState<Loaded>({ key, status: 'loading' })
  const [retry, setRetry] = useState(0)
  const [pageState, setPageState] = useState({ key, page: 1 })
  useEffect(() => {
    let alive = true
    setState({ key, status: 'loading' })
    void api.friends.mileage(friendId, { limit: HISTORY_LIMIT, accountId: accountId || undefined }).then((response) => {
      if (!alive) return
      setState(response.success ? { key, status: 'ready', summary: response.data.summary, history: response.data.history } : { key, status: 'error' })
    }).catch(() => { if (alive) setState({ key, status: 'error' }) })
    return () => { alive = false }
  }, [friendId, accountId, key, retry])

  /* 友だち・アカウントを切り替えた直後に、前の人の数を出さない。 */
  if (state.key !== key || state.status === 'loading') return <DelayedSkeleton loading skeleton={<ListSkeleton rows={5} columns={5} />} />
  if (state.status !== 'ready') return <ListState kind="error" title="マイルを読み込めませんでした" onRetry={() => setRetry((value) => value + 1)} />

  const { summary, history } = state
  const fromEc = summary.balanceSource === 'ec'
  const page = pageState.key === key ? pageState.page : 1
  const rows = history.slice((page - 1) * ROWS, page * ROWS)
  const detailHref = `/mileage/friends/detail?id=${encodeURIComponent(friendId)}`
  return (
    <>
      <KpiBand>
        <KpiCard presentation="band" icon={<Star size={16} aria-hidden="true" />} title="使える残高" value={summary.available} unit="マイル" detail={fromEc ? `ECと同期・会員ランク ${summary.ecRank ?? '未設定'}` : summary.programName} />
        {fromEc ? null : <KpiCard presentation="band" icon={<Star size={16} aria-hidden="true" />} title="確定待ち" value={summary.pending} unit="マイル" detail={summary.pending > 0 ? '確定すると使えます' : '確定待ちはありません'} />}
        {fromEc ? null : <KpiCard presentation="band" icon={<Star size={16} aria-hidden="true" />} title="これまでにためた" value={summary.lifetimeEarned} unit="マイル" detail="確定した分の合計" />}
        {fromEc ? null : <KpiCard presentation="band" icon={<Star size={16} aria-hidden="true" />} title="これまでに使った" value={summary.spent} unit="マイル" detail="交換などの合計" />}
      </KpiBand>
      <section aria-label="マイルの履歴">
        <SectionHeader inset="content" title={fromEc ? 'musubo側のマイルの履歴' : 'マイルの履歴'} actions={<>
          {canAdjust && !fromEc ? <Button href={`${detailHref}&adjust=1`}>増やす・減らす</Button> : null}
          <Button href={detailHref}>マイルの画面で開く</Button>
        </>} />
        {history.length === 0 ? <ListState kind="empty" title="マイルの履歴はありません" description="たまったり使ったりすると、ここに理由と日時が出ます。" /> : (
          <>
            <DataTable>
              <thead><TableHeadRow><Th>日時</Th><Th grow>内容</Th><Th>種類</Th><Th>状態</Th><Th align="right">増減</Th></TableHeadRow></thead>
              <tbody>
                {rows.map((item) => {
                  const reason = item.restricted || item.reason == null ? RESTRICTED : item.reason
                  return (
                    <Tr key={item.id}>
                      <Td>{formatListDateTime(item.occurredAt)}</Td>
                      <Td grow><span className={styles.milesReason} title={reason}>{reason}</span></Td>
                      <Td>{mileageEntryTypeLabel(item.entryType)}</Td>
                      <Td>{mileageStatusLabel(item.status)}</Td>
                      <Td align="right">{formatMileageChange(item.amount)}</Td>
                    </Tr>
                  )
                })}
              </tbody>
            </DataTable>
            <Pagination page={page} pageCount={Math.ceil(history.length / ROWS)} onPageChange={(next) => setPageState({ key, page: next })} summary={<>
              {/* 口は新しい順に上限まで返す。上限に届いた時は、全部ではないと分かるようにする。 */}
              {history.length >= HISTORY_LIMIT ? `新しい${formatNumber(HISTORY_LIMIT)}件のうち ` : null}
              {paginationSummary(history.length, (page - 1) * ROWS + 1, Math.min(page * ROWS, history.length))}
            </>} />
          </>
        )}
      </section>
    </>
  )
}
