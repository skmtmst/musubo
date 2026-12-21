'use client'

import type { ReservationBoardEntry, ReservationBoardResource } from '@line-crm/shared'
import Drawer from './drawer'
import Button from './button'
import { DetailContent, DetailSection } from './detail-content'
import { DataTable, TableHeadRow, Th, Td, Tr } from './table'
import TruncatedText from './truncated-text'
import { BookingStatus } from './booking-presentation'
import { reservationBookingState, reservationStatusLabel } from './booking-state'
import styles from './reservation-month-day.module.css'
import { formatDate, formatYmd } from '@/lib/format'

/** 承認待ちは予約に含め、仮押さえ・取消・無断取消は含めない。 */
export function isMonthReservation(entry: ReservationBoardEntry) {
  return !['cancelled', 'no_show'].includes(entry.status) && !(entry.status === 'pending' && entry.holdExpiresAt)
}

/** 日ごとの内訳と、同じ日の台帳への入口。集計は月の札と同じ条件。 */
export default function ReservationMonthDay({ date, entries, resources = [], onClose, onLedger }: {
  date: string
  entries: ReservationBoardEntry[]
  resources?: ReservationBoardResource[]
  onClose: () => void
  onLedger: (date: string) => void
}) {
  const rows = entries.filter(entry => formatYmd(new Date(entry.startsAt)) === date)
  const live = rows.filter(isMonthReservation).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id))
  const cancelled = rows.filter(entry => ['cancelled', 'no_show'].includes(entry.status)).length
  return <Drawer open title={`${formatDate(date + 'T00:00:00+09:00', { style: 'day' })}の予約`} headerIcon={false} heightMode="viewport" initialFocus="panel" onClose={onClose}
    footer={<Button onClick={() => onLedger(date)}>この日の台帳を開く</Button>}>
    <DetailContent>
      <dl className={styles.summary}>
        <div><dt>予約</dt><dd>{live.length} 件</dd></div>
        <div><dt>人数</dt><dd>{live.reduce((sum, entry) => sum + entry.guestCount, 0)} 名</dd></div>
        <div><dt>キャンセル</dt><dd>{cancelled} 件</dd></div>
      </dl>
      <DetailSection label="予約の一覧">
        {live.length ? <DataTable><thead className="sr-only"><TableHeadRow><Th>時刻</Th><Th>お客さま・人数・卓</Th><Th>状態</Th></TableHeadRow></thead><tbody>
          {live.map(entry => <Tr key={entry.id}>
            <Td>{formatDate(entry.startsAt, { style: 'time' })}</Td>
            <Td><TruncatedText value={entry.customerName} /><TruncatedText value={`${entry.guestCount}名・${entry.resourceIds.length > 1 ? entry.resourceIds.map(id => resources.find(resource => resource.id === id)?.label || '卓を確認').join('＋') : entry.resourceLabel || resources.find(resource => resource.id === entry.resourceIds[0])?.label || '未配席'}`} /></Td>
            <Td><BookingStatus state={reservationBookingState(entry)}>{reservationStatusLabel(entry, reservationBookingState(entry))}</BookingStatus></Td>
          </Tr>)}
        </tbody></DataTable> : <p className="text-caption">この日の予約はありません。</p>}
      </DetailSection>
    </DetailContent>
  </Drawer>
}
