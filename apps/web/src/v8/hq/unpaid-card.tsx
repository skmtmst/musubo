'use client'

import { useEffect, useState } from 'react'
import Card from '@/components/shared/card'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import Notice from '@/components/shared/notice'
import { notifyToast } from '@/components/shared/toast'
import { api } from '@/lib/api'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import type { BillingSummary } from '@/lib/hq-billing'
import { formatYen } from '@line-crm/shared'
import styles from './musubo-billing.module.css'

type Failure = NonNullable<BillingSummary['paymentFailure']>
const time = (value: string) => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value))

/** 支払えなかった請求を、この場で支払う。カードの入力は決済サービスの画面だけで行う。 */
export default function UnpaidCard({ failure, amountYen, count = 1, restart: restartCharge = null, card, canPay, deniedReason, ended = false, checking = false, onChangeCard, onPaid, onReload = onPaid }: {
  failure: Failure; amountYen: number; count?: number
  /** 戻った日に、続けて請求する分。 */
  restart?: { amountYen: number; lines: Array<{ label: string }> } | null
  deniedReason?: string
  card: string | null; canPay: boolean
  /** 契約が終わった後の未払い。止まる・戻るの話はしない。 */
  ended?: boolean
  /** カード会社の本人確認から戻った直後など、結果を待っている間。もう一度は押せない。 */
  checking?: boolean
  onChangeCard: () => void; onPaid: () => void
  /** 額や結果を読み直す。 */
  onReload?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [unknown, setUnknown] = useState(false)
  const [error, setError] = useState('')
  const waiting = checking || unknown
  const restart = ended || waiting ? null : restartCharge
  // 結果が届かないままなら、読み直して、支払うボタンに戻す。
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => { setUnknown(false); onReload() }, 180_000)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting])
  const pay = async () => {
    if (busy || waiting) return
    setBusy(true); setError('')
    try {
      const result = await api.hqBilling.payNow(amountYen + (restart?.amountYen ?? 0))
      if (!result.success) throw new Error(result.error)
      if (result.data.state === 'paid') { onPaid(); return }
      if (result.data.state === 'action' && result.data.url) {
        // カード会社の確認の画面から戻った時に、続けて押させず「確かめています」を出す。
        window.history.replaceState(null, '', '?payment=checking')
        window.location.assign(result.data.url); return
      }
      if (result.data.state === 'checking') { setUnknown(true); return }
      if (result.data.state === 'changed') {
        notifyToast('合計が変わったので、まだ支払っていません。新しい合計を確かめてください。', { tone: 'info' })
        onReload(); return
      }
      if (result.data.paidSome) {
        notifyToast('一部だけ支払えました。残りの額を確かめてください。', { tone: 'info' })
        onReload(); return
      }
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
  const actions = !canPay && !deniedReason ? <p className={styles.muted}>お支払いは、オーナーか管理者ができます。</p>
    : waiting ? null : <div className={styles.buttons}>
      {card ? <PermissionGatedButton allowed={canPay} deniedReason={deniedReason} need="tenantWide" type="button" variant="primary" busy={busy} busyLabel="支払っています…" onClick={() => void pay()}>{`${card} で支払う`}</PermissionGatedButton> : null}
      <PermissionGatedButton allowed={canPay} deniedReason={deniedReason} need="tenantWide" type="button" variant={card ? 'secondary' : 'primary'} disabled={busy} onClick={onChangeCard}>{card ? 'カードを変更' : 'カードを登録して支払う'}</PermissionGatedButton>
    </div>
  return <Card as="section" layout="vertical" padding="default" gap="normal" surface="danger" aria-labelledby="billing-unpaid">
    <div className={styles.head}>
      <div>
        <h2 id="billing-unpaid" className={styles.title}>{`${formatYen(amountYen)}のお支払いができませんでした`}</h2>
        <p className={styles.muted}>{count > 1 ? `${count}件分の合計です。${until}` : until}</p>
      </div>
      {restart ? null : actions}
    </div>
    {restart ? <>
      <dl className={styles.rows}>
        <div className={styles.sub}><dt>お支払いできなかった分</dt><dd>{formatYen(amountYen)}</dd></div>
        <div className={styles.sub}><dt>今日からの利用料<span className={styles.muted}>{restart.lines.map((line) => line.label).join('・')}</span></dt><dd>{formatYen(restart.amountYen)}</dd></div>
        <div className={styles.row}><dt>今日のお支払い</dt><dd className={styles.amount}>{formatYen(amountYen + restart.amountYen)}<small>（税込）</small></dd></div>
      </dl>
      <p className={styles.muted}>止まっている間に来た請求日の分は、いただきません。お支払いが終わると、今日から新しい期間が始まり、続けて今日からの分を請求します。</p>
    </> : null}
    {restart ? actions : null}
    {waiting ? <Notice tone="info" role="status">お支払いの結果を確かめています。数分かかることがあります。もう一度支払わずに、お待ちください。</Notice> : null}
    {error ? <Notice tone="danger" role="alert">{error}</Notice> : null}
  </Card>
}
