'use client'

import { useState } from 'react'
import Dialog from '@/components/shared/dialog'
import ListState from '@/components/shared/list-state'
import StatusBadge from '@/components/shared/status-badge'
import Button from '@/components/shared/button'
import type { RewardMonth } from './api'
import { dayWord, monthWord, yen } from './words'
import styles from './agency.module.css'

const STATUS = {
  counting: { label: '集計中', tone: 'info' },
  fixed: { label: '確定', tone: 'warning' },
  paid: { label: '支払い済み', tone: 'success' },
} as const

const payWord = (month: RewardMonth) => month.status !== 'counting' && month.reward === 0 ? 'お支払いはありません' : month.status === 'paid' ? `${dayWord(month.payOn)} に支払い` : `${dayWord(month.payOn)} に支払う予定`
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())

/** 月ごとの報酬。運営の画面と代理店の画面で、同じ数字を同じ形で見せる。 */
export default function RewardMonths({ months, onPaid, onUnpaid, paidLock }: { months: RewardMonth[]; onPaid?: (month: RewardMonth) => void; onUnpaid?: (month: RewardMonth) => void; paidLock?: string }) {
  const [open, setOpen] = useState<RewardMonth | null>(null)
  if (months.length === 0) return <ListState kind="empty" title="報酬はまだありません" description="紹介した契約先のお支払いが確認できると、ここに出ます。" />
  return <>
    <ul className={styles.months} aria-label="月ごとの報酬">
      {months.map((month) => <li key={month.month} className={styles.month}>
        <div className={styles.monthHead}>
          <strong>{monthWord(month.month)}</strong>
          <StatusBadge tone={STATUS[month.status].tone}>{STATUS[month.status].label}</StatusBadge>
        </div>
        <p className={styles.monthBase}>{`${month.companies} 社・対象額 ${yen(month.paidAmount)}`}</p>
        <p className={styles.reward}>{yen(month.reward)}</p>
        <p className={styles.monthPay}>{payWord(month)}{onPaid && month.status === 'fixed' && month.reward > 0 && month.payOn < today() ? <strong className={styles.late}>（過ぎています）</strong> : null}</p>
        <div className={styles.monthActions}>
          {onPaid && month.status === 'fixed' && month.reward > 0 ? <Button size="compact" lockedReason={paidLock} onClick={() => onPaid(month)}>支払い済みにする</Button> : null}
          {onUnpaid && month.status === 'paid' ? <Button size="compact" lockedReason={paidLock} onClick={() => onUnpaid(month)}>支払い済みを取り消す</Button> : null}
          <Button size="compact" onClick={() => setOpen(month)}>内訳</Button>
        </div>
      </li>)}
    </ul>
    {open ? <Dialog open title={`${monthWord(open.month)}の内訳`} description={open.status === 'counting' ? '集計中です。翌月5日に確定します。金額は税抜きです。' : `${STATUS[open.status].label}・${payWord(open)}。金額は税抜きです。`}
      contentLayout="form" designWidth={560} cancelLabel="閉じる" onCancel={() => setOpen(null)}>
      <ul className={styles.lines}>
        {open.lines.map((line, index) => <li key={`${index}-${line.companyName}`} className={styles.line}>
          <span><strong>{line.companyName}</strong><small>{line.note ?? `入金 ${yen(line.paidAmount)}`}</small></span>
          <b>{line.reward < 0 ? `−${yen(-line.reward)}` : yen(line.reward)}</b>
        </li>)}
        <li className={`${styles.line} ${styles.total}`}><span><strong>合計</strong></span><b>{yen(open.reward)}</b></li>
      </ul>
    </Dialog> : null}
  </>
}
