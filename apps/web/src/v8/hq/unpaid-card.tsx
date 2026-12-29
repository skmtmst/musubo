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
const time = (value: string) => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value))

/** 支払えなかった請求を、この場で支払う。カードの入力は決済サービスの画面だけで行う。 */
export default function UnpaidCard({ failure, amountYen, count = 1, card, canPay, ended = false, checking = false, onChangeCard, onPaid }: {
  failure: Failure; amountYen: number; count?: number; card: string | null; canPay: boolean
  /** 契約が終わった後の未払い。止まる・戻るの話はしない。 */
  ended?: boolean
  /** カード会社の本人確認から戻った直後など、結果を待っている間。もう一度は押せない。 */
  checking?: boolean
  onChangeCard: () => void; onPaid: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [unknown, setUnknown] = useState(false)
  const [error, setError] = useState('')
  const waiting = checking || unknown
  const pay = async () => {
    if (busy || waiting) return
    setBusy(true); setError('')
    try {
      const result = await api.hqBilling.payNow()
      if (!result.success) throw new Error(result.error)
      if (result.data.state === 'paid') { onPaid(); return }
      if (result.data.state === 'action' && result.data.url) { window.location.assign(result.data.url); return }
      if (result.data.state === 'checking') { setUnknown(true); return }
      setError('このカードでは支払えませんでした。カードを変更するか、カード会社に確かめてください。')
    } catch (cause) {
      const reason = japaneseDetailOf(cause)
      if (reason) setError(reason)
      else setUnknown(true)
    } finally { setBusy(false) }
  }
  const until = ended ? '解約した後も、このお支払いは残っています。'
    : failure.state === 'suspended' ? `${time(failure.graceDeadlineAt)}から、配信などを止めています。お支払いが終わると、元に戻ります。`
      : `${time(failure.graceDeadlineAt)}までにお支払いください。過ぎると、配信などが止まります。`
  return <Card as="section" layout="vertical" padding="default" gap="normal" surface="danger" aria-labelledby="billing-unpaid">
    <div className={styles.head}>
      <div>
        <h2 id="billing-unpaid" className={styles.title}>{`${formatYen(amountYen)}のお支払いができませんでした`}</h2>
        <p className={styles.muted}>{count > 1 ? `${count}件分の合計です。${until}` : until}</p>
      </div>
      {!canPay ? <p className={styles.muted}>お支払いは、オーナーか管理者ができます。</p>
        : waiting ? null : <div className={styles.buttons}>
          {card ? <Button type="button" variant="primary" busy={busy} busyLabel="支払っています…" onClick={() => void pay()}>{`${card} で支払う`}</Button> : null}
          <Button type="button" variant={card ? 'secondary' : 'primary'} disabled={busy} onClick={onChangeCard}>{card ? 'カードを変更' : 'カードを登録して支払う'}</Button>
        </div>}
    </div>
    {waiting ? <Notice tone="info" role="status">お支払いの結果を確かめています。数分かかることがあります。もう一度支払わずに、お待ちください。</Notice> : null}
    {error ? <Notice tone="danger" role="alert">{error}</Notice> : null}
  </Card>
}
