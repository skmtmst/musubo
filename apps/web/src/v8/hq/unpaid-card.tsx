'use client'

import { useState } from 'react'
import Card from '@/components/shared/card'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import { api } from '@/lib/api'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import type { BillingSummary } from '@/lib/hq-billing'
import { formatYen } from '@line-crm/shared'
import styles from './musubo-billing.module.css'

type Failure = NonNullable<BillingSummary['paymentFailure']>
const day = (value: string) => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'long', day: 'numeric' }).format(new Date(value))

/** 支払えなかった請求を、この場で支払う。カードの入力は決済サービスの画面だけで行う。 */
export default function UnpaidCard({ failure, amountYen, card, canPay, onChangeCard, onPaid }: {
  failure: Failure; amountYen: number; card: string | null; canPay: boolean
  onChangeCard: () => void; onPaid: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pay = async () => {
    if (busy) return
    setBusy(true); setError('')
    try {
      const result = await api.hqBilling.payNow()
      if (!result.success) throw new Error(result.error)
      if (result.data.state === 'paid') { onPaid(); return }
      if (result.data.state === 'action' && result.data.url) { window.location.assign(result.data.url); return }
      setError('このカードでは支払えませんでした。カードを変更するか、カード会社に確かめてください。')
    } catch (cause) {
      setError(japaneseDetailOf(cause) || 'お支払いの結果を確認できませんでした。画面を読み直して、お支払いが済んでいないか確かめてください。')
    } finally { setBusy(false) }
  }
  const stopped = failure.state === 'suspended'
  return <Card as="section" layout="vertical" padding="default" gap="normal" surface="danger" aria-labelledby="billing-unpaid">
    <div className={styles.head}>
      <div>
        <h2 id="billing-unpaid" className={styles.title}>{`${formatYen(amountYen)}のお支払いができませんでした`}</h2>
        <p className={styles.muted}>{stopped
          ? `${day(failure.graceDeadlineAt)}から、配信などを止めています。お支払いが終わると、すぐ元に戻ります。`
          : `${day(failure.graceDeadlineAt)}までにお支払いください。過ぎると、配信などが止まります。`}</p>
      </div>
      {canPay ? <div className={styles.buttons}>
        <Button type="button" disabled={busy} onClick={onChangeCard}>カードを変更</Button>
        {card ? <Button type="button" variant="primary" busy={busy} busyLabel="支払っています…" onClick={() => void pay()}>{`${card}で支払う`}</Button> : null}
      </div> : <p className={styles.muted}>お支払いは、オーナーか管理者ができます。</p>}
    </div>
    {error ? <Notice tone="danger" role="alert">{error}</Notice> : null}
  </Card>
}
