'use client'

import { jstDate as japanDate } from '@/lib/jst-datetime'

import type { ReservationBoardEntry, ReservationBoardResource } from '@line-crm/shared'
import { formatDate } from '@/lib/format'
import { BookingBlock } from './booking-controls'
import { BookingName, BookingTime } from './booking-presentation'
import { reservationBookingState } from './booking-state'
import { FolderDotName } from './folder-dot'
import { ListFolderContext } from './list-folder-context'
import styles from './reservation-board.module.css'
import { useState } from 'react'
import StatusBadge from './status-badge'
import ReservationMonthDay, { isMonthReservation } from './reservation-month-day'

/** 月の予約名も、共通の一行表示と全文の吹き出しで読む。 */
export default function ReservationMonth({ month, entries, resources, onOpen, readableNames = false, onDayLedger }: {
  month: string
  entries: ReservationBoardEntry[]
  resources?: ReservationBoardResource[]
  onOpen: (id: string) => void
  readableNames?: boolean
  /** 指定した台帳だけ、日ごとの件数と内訳を表示する。 */
  onDayLedger?: (date: string) => void
}) {
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const first = new Date(month + '-01T00:00:00Z')
  const count = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return <ListFolderContext.Provider value={false}>{readableNames || onDayLedger ? <div className={styles.weekdays} aria-label="曜日">{['日', '月', '火', '水', '木', '金', '土'].map(day => <span key={day}>{day}</span>)}</div> : null}<div className={styles.month} data-counts={onDayLedger ? true : undefined}>
    {Array.from({ length: first.getUTCDay() }, (_, index) => <div key={'blank' + index} />)}
    {Array.from({ length: count }, (_, index) => {
      const date = `${month}-${String(index + 1).padStart(2, '0')}`
      if (onDayLedger) {
        const activeCount = entries.filter(entry => japanDate(new Date(entry.startsAt)) === date && isMonthReservation(entry)).length
        return <div key={date} data-today={date === japanDate() || undefined}>
          <button type="button" className={styles.monthDay} aria-label={`${date}・予約${activeCount}件`} aria-haspopup="dialog" aria-current={date === japanDate() ? 'date' : undefined} onClick={() => setSelectedDate(date)}>
            <strong>{index + 1}{date === japanDate() ? '・今日' : ''}</strong>
            {activeCount > 0 ? <StatusBadge tone="success" dot={false} size="compact">{`${activeCount}件`}</StatusBadge> : null}
          </button>
        </div>
      }
      return <div key={date} data-today={date === japanDate() || undefined} aria-current={date === japanDate() ? 'date' : undefined}><strong>{index + 1}日{date === japanDate() ? '・今日' : ''}</strong>{entries.filter(entry =>
        japanDate(new Date(entry.startsAt)) === date,
      ).map(entry => {
        const label = `${formatDate(entry.startsAt, { style: 'time' })} ${entry.customerName}`
        if (!readableNames) return <BookingBlock placement="month" state={reservationBookingState(entry)} key={entry.id} aria-label={label} onClick={() => onOpen(entry.id)}><BookingName>{entry.customerName}</BookingName><BookingTime>{formatDate(entry.startsAt, { style: 'time' })}</BookingTime></BookingBlock>
        return <BookingBlock placement="month" state={reservationBookingState(entry)} key={entry.id} aria-label={label} title={label} onClick={() => onOpen(entry.id)}>
          <BookingName><FolderDotName>{label}</FolderDotName></BookingName>
        </BookingBlock>
      })}</div>
    })}
  </div>{onDayLedger && selectedDate?.startsWith(month + '-') ? <ReservationMonthDay date={selectedDate} entries={entries} resources={resources} onClose={() => setSelectedDate(null)} onLedger={date => { setSelectedDate(null); onDayLedger(date) }} /> : null}</ListFolderContext.Provider>
}
