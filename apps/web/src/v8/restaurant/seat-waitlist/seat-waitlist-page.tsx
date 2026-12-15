'use client'
import {useCustomerLook} from '@/components/shared/use-customer-look'

import { favoriteFilterChoices } from '@/components/shared/favorite-filters-menu';
import type { ReactNode } from 'react'
import { withHonorific } from '@line-crm/shared'
import Button from '@/components/shared/button'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListDateTime from '@/components/shared/list-date-time'
import ListPagination from '@/components/shared/list-pagination'
import ListState from '@/components/shared/list-state'
import ListToolbar from '@/components/shared/list-toolbar'
import { useListUrlState } from '@/components/shared/list-url-state'
import Notice from '@/components/shared/notice'
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, pageSizeOptions } from '@/components/shared/page-size-options'
import { lockUnless } from '@/components/shared/permission-lock'
import { usePreparingDialog } from '@/components/shared/preparing-dialog'
import { RowMenu } from '@/components/shared/row-actions'

import Select from '@/components/shared/select'
import StatusBadge from '@/components/shared/status-badge'
import { ActionCell, DataTable, NameCell, StatusCell, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { usePageTitle } from '@/components/shell/page-chrome'
import { ListPage } from '@/components/templates'
import { useAccount } from '@/contexts/account-context'
import { formatNumber } from '@/lib/format'
import type { SeatWaitlistEntry } from '@/lib/restaurant-test-api'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { useSeatWaitlistCancel } from './cancel-dialog'
import { seatWaitlistMenuItems } from './entry-menu'
import { LISTED_STATUSES, SEAT_WAITLIST_VIEWS, VIEW_LABEL, countSeatWaitlist, filterSeatWaitlist, isSeatWaitlistView, describeSeatWaitlistStatus, sortSeatWaitlist } from './model'
import { SEAT_WAITLIST_SERVER_LIMIT, useSeatWaitlist } from './use-seat-waitlist'
import { useWaitlistStore } from './use-waitlist-store'

/*
 * ★V8 予約台帳 › キャンセル待ち（修正案のカード「予約台帳：キャンセル待ちのデザイン修正」の②）。
 * 題と「？」→ 数の帯（待っている・知らせた・予約になった・期限切れ）→ 道具の段（名前・電話番号で探す・状態の切り替え・表示件数）
 * → 平らな表（お客さま・希望の日時・人数・状態の札・［空きを知らせる］・行末「…」）→ 件数とページ送り。
 * 書けるのは予約の口と同じオーナー・管理者・スタッフ。動きは BEHAVIOR.md。
 */

export const SEAT_WAITLIST_HELP = '満席の時間に、席が空くのを待っているお客さまです。空きが出ると、登録の早い順に1組ずつ案内し、返事を待つあいだ席を押さえます（ふだん30分、2時間前からは10分）。1人3件まで、1時間前に受付を締めます。期限切れは、返事の期限か受付の締め切りを過ぎた待ちです。'

const URL_DEFAULTS = { store: '', status: 'all', q: '', page: '1', size: String(DEFAULT_PAGE_SIZE) }

function canWriteRole(role: string | null | undefined): boolean {
  return canManageRole(role) || role === 'staff'
}

export default function SeatWaitlistPage() {
  usePageTitle('キャンセル待ち')
  const { selectedAccountId } = useAccount()
  const accountId = selectedAccountId ?? ''
  const role = useStaffRole()
  const canWrite = canWriteRole(role)
  /* 役割を確かめている間は押せないだけにし、確かめた後に書けない人は理由つきの押せない形にする。 */
  const writeLock = role === null ? undefined : lockUnless(canWrite)
  const [url, setUrl] = useListUrlState(URL_DEFAULTS)
  const stores = useWaitlistStore(accountId, url.store)
  const {look:customerLook}=useCustomerLook(stores.store?.line_account_id??null)
  const waitlistDisabled=!!stores.store&&(customerLook?.waitlistEnabled===false||customerLook?.showFullSlots===false)
  const storeId = stores.storeId
  const load = useSeatWaitlist(accountId, storeId, LISTED_STATUSES, Boolean(accountId && storeId))
  const cancel = useSeatWaitlistCancel({ accountId, storeId, storeName: stores.store?.name, scope: load.scope, reload: load.reload })
  const preparing = usePreparingDialog()

  const view = isSeatWaitlistView(url.status) ? url.status : 'all'
  const size = PAGE_SIZES.includes(Number(url.size)) ? Number(url.size) : DEFAULT_PAGE_SIZE
  const entries = load.rows ? sortSeatWaitlist(load.rows) : null
  const counts = entries ? countSeatWaitlist(entries) : null
  const filtered = entries ? filterSeatWaitlist(entries, view, url.q) : []
  const pageCount = Math.max(1, Math.ceil(filtered.length / size))
  const page = Math.min(pageCount, Math.max(1, Number(url.page) || 1))
  const shown = filtered.slice((page - 1) * size, page * size)
  /* 数の帯の読み込み中は、店が決まってキャンセル待ちを読んでいる間だけ。店を決められない時は「—」。 */
  const countsLoading = (stores.loading || Boolean(storeId)) && !entries && !load.error && !stores.error && !stores.missing && !stores.empty

  /* 空きを知らせる・予約にするは送る口がまだ無い（登録・期限・送り方は別のカードで決める）。押すと共通の準備中の窓。 */
  const notify = () => { if (canWrite) preparing.open('空きを知らせる') }
  const menuFor = (entry: SeatWaitlistEntry) => seatWaitlistMenuItems(entry, {
    lockedReason: writeLock,
    onConvert: () => { if (canWrite) preparing.open('予約にする') },
    onCancel: (target) => { if (canWrite) cancel.open(target) },
  })

  let body: ReactNode
  if (stores.error) body = <ListState kind="error" error={stores.error} retrying={stores.loading} onRetry={stores.reload} action={canWrite ? <Button href="/settings/booking-media">店舗の選択を確認する</Button> : undefined} description={!canWrite && role !== null ? '読み直しても解決しない場合は管理者にお問い合わせください。' : undefined} />
  else if (stores.missing) body = <ListState kind="empty" emptyPreset="readonly" title="指定された店舗を確認できません" description="アカウントと店舗を確かめて、もう一度開いてください。" />
  else if (stores.empty) body = <ListState kind="empty" emptyPreset="readonly" title="店舗が登録されていません" description="統括から店舗を登録してください。" />
  else if (!entries) body = load.error ? <ListState kind="error" title="キャンセル待ちを読み込めませんでした" error={load.error} retrying={load.loading} onRetry={() => load.reload()} /> : <ListState kind="loading" />
  else if (entries.length === 0) body = <ListState kind="empty" emptyPreset="readonly" title="キャンセル待ちはありません" description="満席の時間に空きを待つお客さまがいると、ここに並びます。" />
  else if (filtered.length === 0) body = <ListState kind="empty" emptyPreset="filtered" action={<Button onClick={() => setUrl({ status: 'all', q: '' })}>絞り込みを外す</Button>} />
  else body = (
    <DataTable aria-label="キャンセル待ち" columnSizing="content">
      <thead>
        <TableHeadRow>
          <Th grow>お客さま</Th>
          <Th>希望の日時</Th>
          <Th align="right">人数</Th>
          <Th>状態</Th>
          <Th><span className="sr-only">主な操作</span></Th>
          <Th>操作</Th>
        </TableHeadRow>
      </thead>
      <tbody>
        {shown.map((entry) => {
          const name = withHonorific(entry.customer_name, 'さま')
          const badge = describeSeatWaitlistStatus(entry)
          return (
            <Tr key={entry.id} data-row-id={entry.id}>
              <NameCell grow name={name} />
              <Td><ListDateTime value={entry.starts_at} /></Td>
              <Td align="right">{`${formatNumber(entry.guest_count)}名`}</Td>
              <StatusCell><StatusBadge tone={badge.tone}>{badge.label}</StatusBadge></StatusCell>
              <Td>{entry.status === 'waiting' ? (
                <Button size="compact" disabled={role === null} lockedReason={writeLock} onClick={notify}>空きを知らせる</Button>
              ) : null}</Td>
              <ActionCell><RowMenu appearance="plain" label={`${name}の操作`} items={menuFor(entry)} /></ActionCell>
            </Tr>
          )
        })}
      </tbody>
    </DataTable>
  )

  return (
    <ListPage
      boardId="CHV89"
      heightMode="content"
      title="キャンセル待ち"
      help={SEAT_WAITLIST_HELP}
      readOnly={role === 'viewer'}
      stats={
        <KpiBand aria-label="キャンセル待ちの数">
          <KpiCard title="待っている" value={counts?.waiting ?? null} unit="人" detail={null} loading={countsLoading} />
          <KpiCard title="知らせた" value={counts?.invited ?? null} unit="人" detail="返事を待っています" loading={countsLoading} />
          <KpiCard title="予約になった" value={counts?.converted ?? null} unit="人" detail="今月" loading={countsLoading} />
          <KpiCard title="期限切れ" value={counts?.finished ?? null} unit="人" detail="今月" loading={countsLoading} />
        </KpiBand>
      }
      toolbar={
        <ListToolbar
          search={{ placeholder: '名前・電話番号で探す', value: url.q, onChange: (q) => setUrl({ q }) }}
          favoriteFilters={{ groups: [favoriteFilterChoices({ id: "seat-waitlist-page-state", label: "状態", defaultValue: "all", value: view, options: SEAT_WAITLIST_VIEWS.map((value) => ({ value, label: VIEW_LABEL[value] })), onChange: (status) => setUrl({ status }) })] }}
          trailing={<Select size="page-size" aria-label="表示件数" value={String(size)} options={pageSizeOptions(PAGE_SIZES)} onChange={(next) => setUrl({ size: next })} />}
        />
      }
      pagination={entries && filtered.length > 0 ? <ListPagination total={filtered.length} page={page} pageSize={size} unit="件" ariaLabel="キャンセル待ちのページ送り" onPageChange={(next) => setUrl({ page: String(next) })} /> : undefined}
      overlays={<>{cancel.dialog}{preparing.dialog}</>}
    >
      {entries && load.error ? (
        <Notice tone="danger" message="キャンセル待ちを読み込めませんでした。表示は前に読めた内容です。"
          action={<Button size="inline" widthReserve="idle" disabled={load.loading} busy={load.loading} onClick={() => load.reload()}>もう一度読み込む</Button>} />
      ) : null}
      {entries && load.truncated ? (
        <Notice tone="warn" message={`キャンセル待ちが多いため、状態ごとに希望の日時の古い順で${SEAT_WAITLIST_SERVER_LIMIT}件までを出しています。数の帯と一覧に入っていない待ちがあります。`} />
      ) : null}
      {waitlistDisabled?<Notice tone="info">この店では使っていません。登録済みのキャンセル待ちは残り、空きが出たときのお知らせは続きます。</Notice>:null}
      {body}
    </ListPage>
  )
}
