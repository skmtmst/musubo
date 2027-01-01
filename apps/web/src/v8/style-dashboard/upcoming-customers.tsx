'use client'

import { Fragment, useEffect, useState } from 'react'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import { ListToolbarEnd, ListToolbarFrame, ListToolbarSearchSlot } from '@/components/shared/list-toolbar'
import Notice from '@/components/shared/notice'
import PageSizeSelect, { DEFAULT_PAGE_SIZE } from '@/components/shared/page-size-select'
import Pagination from '@/components/shared/pagination'
import ReservationAllergyNotice, { resolveRowAllergyNotice } from '@/components/shared/reservation-allergy-notice'
import { RowMenu } from '@/components/shared/row-actions'
import { SaveErrorScope } from '@/components/shared/save-form-errors'
import SegmentedControl from '@/components/shared/segmented'
import StatusBadge from '@/components/shared/status-badge'
import { DataTable, PersonCell, RowNameButton, TableCellStack, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import TruncatedText from '@/components/shared/truncated-text'
import { ListPagePagination } from '@/components/templates/list-page'
import { formatNumber } from '@/lib/format'
import {
  restaurantTestApi,
  type RestaurantMenuItem,
  type RestaurantReservation,
  type RestaurantTable,
  type RestaurantUpcomingCustomers,
  type RestaurantUpcomingPeriod,
} from '@/lib/restaurant-test-api'
import { canViewFeature } from '@/lib/staff-capability'
import { hm, ledgerReservationStatus, maskPhone, mdWeek, reservationTableSummary } from '@/v8/restaurant/reservations/public/format/index'
import styles from './style-dashboard.module.css'
import { useReservationDetail } from './use-reservation-detail'

/*
 * 飲食店ダッシュボードの「予約済みのお客さま」。
 * これからの予約がある人を、次の来店が近い順に1人1行で出す。予約が2件以上ある人は、その場で開いて全部見られる。
 */

const PERIODS: { value: RestaurantUpcomingPeriod; label: string }[] = [
  { value: 'today', label: '今日' },
  { value: 'week', label: '1週間' },
  { value: 'month', label: '1か月' },
  { value: 'all', label: 'すべて' },
]
/** 入力のたびに読まず、手が止まってから探す。 */
const SEARCH_WAIT_MS = 300

/** 数の帯の「初めて・常連」と同じ分け方。連絡先がなく確かめられない人は決めつけない。 */
const visitLabel = (count: number | null): string =>
  count === null ? '来店回数は不明' : count === 0 ? '初めて' : count >= 3 ? `常連・来店${formatNumber(count)}回` : `来店${formatNumber(count)}回`

export function UpcomingCustomers({ accountId, storeId, tables, courses, role, canWrite, busy, revision, onCancelReservation, onEditReservation, onReloadDashboard }: {
  accountId: string
  storeId: string
  tables: RestaurantTable[]
  courses: RestaurantMenuItem[]
  role: string | null
  canWrite: boolean
  busy: boolean
  revision: number
  onCancelReservation: (reservation: RestaurantReservation) => void
  onEditReservation: (reservation: RestaurantReservation) => void
  onReloadDashboard: () => void
}) {
  const [period, setPeriod] = useState<RestaurantUpcomingPeriod>('all')
  const [input, setInput] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ query: string; data: RestaurantUpcomingCustomers } | null>(null)
  const [failure, setFailure] = useState<{ query: string; error: unknown } | null>(null)

  useEffect(() => {
    const timer = setTimeout(() => { setSearch(input.trim()); setPage(1) }, SEARCH_WAIT_MS)
    return () => clearTimeout(timer)
  }, [input])

  const query = JSON.stringify([accountId, storeId, period, search, page, pageSize])
  useEffect(() => {
    let current = true
    setFailure(null)
    restaurantTestApi.upcomingCustomers(accountId, { storeId, period, search, limit: pageSize, offset: (page - 1) * pageSize })
      .then((response) => {
        if (!current) return
        if (!Array.isArray(response.data?.items)) throw new Error('予約済みのお客さまを読み込めませんでした')
        setLoaded({ query, data: response.data })
      })
      .catch((error: unknown) => { if (current) setFailure({ query, error }) })
    return () => { current = false }
  }, [accountId, storeId, period, search, page, pageSize, query, revision, attempt])

  /* 条件が変わったら前の条件の人を出さない。同じ条件の読み直し中と失敗では、見ていた一覧を残す。 */
  const data = loaded?.query === query ? loaded.data : null
  const error = failure?.query === query ? failure.error : null
  const retry = () => setAttempt((n) => n + 1)
  const findRow = (id: string) => data?.items.flatMap((item) => item.reservations).find((row) => row.id === id)
  const detail = useReservationDetail({
    accountId, scope: JSON.stringify([accountId, storeId]), findRow, tables, courses, busy, canWrite,
    onChanged: () => { retry(); onReloadDashboard() },
    onCancelReservation,
    onEditReservation: (id) => { const row = findRow(id); if (row) onEditReservation(row) },
  })
  const tableById = new Map(tables.map((table) => [table.id, table]))
  const toggle = (key: string) => setOpened((now) => { const next = new Set(now); if (!next.delete(key)) next.add(key); return next })
  const filtered = Boolean(search) || period !== 'all'

  const visitCells = (row: RestaurantReservation) => {
    const table = reservationTableSummary(row, tableById)
    const status = ledgerReservationStatus(row, table.assigned)
    return {
      when: <Td><TableCellStack>
        <span>{`${mdWeek(new Date(row.starts_at))} ${hm(row.starts_at)}`}</span>
        {status.label === '確定' ? null : <StatusBadge tone={status.tone}>{status.label}</StatusBadge>}
      </TableCellStack></Td>,
      seat: <Td><TableCellStack>
        <span>{`${formatNumber(row.guest_count)}名`}</span>
        <span className={styles.cellSub} title={table.label}>{table.assigned ? table.label : '卓は未定'}</span>
      </TableCellStack></Td>,
      course: <Td grow><TruncatedText value={row.course_name || '席のみ'} /></Td>,
      care: <Td grow><TableCellStack>
        <ReservationAllergyNotice notice={resolveRowAllergyNotice(row, courses)} variant="list" />
        {row.note?.trim() ? <TruncatedText value={row.note.trim()} /> : null}
      </TableCellStack></Td>,
    }
  }

  return (
    <SaveErrorScope errors={detail.saveErrors}>
      <div className={styles.customers}>
      <ListToolbarFrame singleRow>
        <ListToolbarSearchSlot search={{ label: 'お客さまを探す', placeholder: canWrite ? '名前・電話番号で探す' : '名前で探す', value: input, onChange: setInput, maxLength: 100 }} />
        <SegmentedControl fit="content" size="medium" aria-label="次の来店までの期間" value={period} onChange={(next) => { setPeriod(next); setPage(1) }} options={PERIODS} />
        <ListToolbarEnd>
          <PageSizeSelect value={pageSize} onChange={(next) => { setPageSize(next); setPage(1) }} />
          {canViewFeature('/friends', role) ? <Button variant="text" href="/friends">友だち一覧を見る →</Button> : null}
        </ListToolbarEnd>
      </ListToolbarFrame>
      {data && error !== null ? <Notice tone="danger" action={<Button size="compact" onClick={retry}>もう一度読み込む</Button>}>最新の予約を読み込めませんでした。</Notice> : null}
      {data?.truncated ? <Notice tone="info">{search ? '予約が多いため、近い順に50,000件までの予約から探しました。見つからない時は、予約台帳で日付を選んで確かめてください。' : '予約が多いため、近い順に5,000件までの予約から出しています。先の予約は名前で探すか、予約台帳で確かめてください。'}</Notice> : null}
      {!data ? (
        error !== null
          ? <ListState kind="error" title="予約済みのお客さまを読み込めませんでした" error={error} onRetry={retry} />
          : <ListState kind="loading" />
      ) : data.total === 0 ? (
        filtered
          ? <ListState kind="empty" emptyPreset="filtered" action={<Button onClick={() => { setInput(''); setSearch(''); setPeriod('all'); setPage(1) }}>条件を外す</Button>} />
          : <ListState kind="empty" title="これからの予約はまだありません" description="予約が入ると、次の来店が近い順にお客さまが並びます。" />
      ) : (
        <>
          <DataTable columnSizing="content" aria-label="予約済みのお客さま">
            <thead>
              <TableHeadRow>
                <Th grow>お客さま</Th>
                <Th>次の来店</Th>
                <Th>人数・卓</Th>
                <Th grow>コース・メニュー</Th>
                <Th>予約</Th>
                <Th grow>気をつけること</Th>
                <Th>電話</Th>
                <Th columnKind="menu">操作</Th>
              </TableHeadRow>
            </thead>
            <tbody>
              {data.items.map((item) => {
                const [next, ...rest] = item.reservations
                if (!next) return null
                const cells = visitCells(next)
                const open = rest.length > 0 && opened.has(item.key)
                return (
                  <Fragment key={item.key}>
                    <Tr density="template" data-row-id={item.key} onOpen={() => detail.open(next.id)}>
                      <PersonCell grow avatarSize={32} avatarName={next.customer_name} avatarSrc={item.friend?.pictureUrl} nameTitle={next.customer_name} name={<span className={styles.customerName}>
                        <RowNameButton title={next.customer_name} onClick={() => detail.open(next.id)}>{next.customer_name}</RowNameButton>
                        <span className={styles.cellSub}>{visitLabel(item.visitCount)}</span>
                      </span>} />
                      {cells.when}{cells.seat}{cells.course}
                      <Td>{rest.length ? <Button variant="text" size="inline" aria-expanded={open} aria-label={`${next.customer_name}の予約${formatNumber(item.reservations.length)}件を${open ? '閉じる' : '全部見る'}`} onClick={() => toggle(item.key)}>{`${formatNumber(item.reservations.length)}件${open ? 'を閉じる' : 'を見る'}`}</Button> : '1件'}</Td>
                      {cells.care}
                      <Td><span className={styles.customerPhone}>{maskPhone(next.customer_phone) || '—'}</span></Td>
                      <Td columnKind="menu"><RowMenu appearance="plain" label={`${next.customer_name}のその他操作`} items={[
                        { id: 'detail', label: '予約の詳細を見る', onSelect: () => detail.open(next.id) },
                        ...(item.friend ? [{ id: 'friend', label: '友だちの詳細を見る', href: `/friends/detail?id=${encodeURIComponent(item.friend.id)}` }] : []),
                      ]} /></Td>
                    </Tr>
                    {open ? rest.map((row, index) => {
                      const more = visitCells(row)
                      return (
                        <Tr key={row.id} density="template" data-row-id={row.id} onOpen={() => detail.open(row.id)}>
                          <Td grow><RowNameButton onClick={() => detail.open(row.id)} aria-label={`${row.customer_name}の${mdWeek(new Date(row.starts_at))}の予約`}>{`${formatNumber(index + 2)}件目の予約`}</RowNameButton></Td>
                          {more.when}{more.seat}{more.course}<Td />{more.care}<Td><span className={styles.customerPhone}>{maskPhone(row.customer_phone) || '—'}</span></Td><Td columnKind="menu" />
                        </Tr>
                      )
                    }) : null}
                  </Fragment>
                )
              })}
            </tbody>
          </DataTable>
          <ListPagePagination>
            <Pagination correctOutOfRange page={page} pageCount={Math.max(1, Math.ceil(data.total / pageSize))} onPageChange={setPage} ariaLabel="予約済みのお客さまのページ送り"
              range={{ total: data.total, first: (page - 1) * pageSize + 1, last: (page - 1) * pageSize + data.items.length, unit: '人' }} />
          </ListPagePagination>
        </>
      )}
      </div>
      {detail.dialog}
    </SaveErrorScope>
  )
}
