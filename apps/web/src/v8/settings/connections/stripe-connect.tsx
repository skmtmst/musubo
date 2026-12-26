'use client'

import { useState } from 'react'
import Button from '@/components/shared/button'
import { describeApiFailure } from '@/components/shared/api-error-message'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Dialog from '@/components/shared/dialog'
import Notice from '@/components/shared/notice'
import { Steps } from '@/components/templates'
import { bookingPaymentAdminApi, isNotReadyError, type StripeConnection } from '@/lib/api/helpers/booking-payment-admin'
import { formatDate } from '@/lib/format'
import styles from './connect-dialog.module.css'

const STEPS = ['［Stripe を開く］を押し、お店の Stripe にログインする', 'つなぐお店を確かめて、許可する', 'この画面に戻ると「連携中」になる']

const RETURNED: Record<string, string> = {
  denied: 'Stripe で許可されませんでした。つなぐ時は、もう一度［Stripe を開く］を押してください。',
  expired: '時間がたったため、つなげませんでした。もう一度［Stripe を開く］を押してください。',
  in_use: 'この Stripe は、ほかのアカウントでつないでいます。先にそちらで解除してください。',
  failed: 'Stripe とつなげませんでした。もう一度［Stripe を開く］を押してください。',
}

/** お店が契約している Stripe を、ログインでつなぐ。鍵の文字を写す手間はない。 */
export default function StripeConnect({ accountId, connection, returned, onChanged, onClose }: {
  accountId: string
  connection: StripeConnection
  /** Stripe から戻った時の結果。 */
  returned?: string | null
  onChanged: () => void
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(() => connection.connected ? '' : RETURNED[returned ?? ''] ?? '')
  const [stopping, setStopping] = useState(false)

  const start = async () => {
    setBusy(true)
    setError('')
    try {
      const response = await bookingPaymentAdminApi.authorizeConnection(accountId)
      window.location.assign(response.data.authorizationUrl)
    } catch (cause) {
      setError(isNotReadyError(cause) ? 'Stripe とつなぐ準備がまだできていません。' : describeApiFailure(cause, 'Stripe を開く操作'))
      setBusy(false)
    }
  }
  const stop = async () => {
    setBusy(true)
    setError('')
    try {
      await bookingPaymentAdminApi.disconnectConnection(accountId)
      onChanged()
      onClose()
    } catch (cause) {
      setError(describeApiFailure(cause, '解除'))
    } finally {
      setBusy(false)
    }
  }

  if (stopping) {
    return (
      <ConfirmDialog
        open
        title="Stripe の連携を解除しますか？"
        description="新しいカードのお支払いを受けられなくなります。これまでのお支払いと返金は、Stripe の管理画面で見られます。"
        confirmLabel="解除する"
        destructive
        busy={busy}
        error={error || undefined}
        onConfirm={() => void stop()}
        onCancel={() => { if (!busy) setStopping(false) }}
      />
    )
  }
  return (
    <Dialog
      open
      title={connection.connected ? 'Stripe' : 'Stripe をつなぐ'}
      description="お店が契約している Stripe で、カードのお支払いを受けます。売上はお店の Stripe に直接入ります。"
      designWidth={600}
      footerAlign="center"
      cancelLabel="閉じる"
      busy={busy}
      error={error || undefined}
      confirmLabel="Stripe を開く"
      onConfirm={connection.connected ? undefined : () => void start()}
      onCancel={onClose}
    >
      {connection.connected ? (
        <div className={styles.body}>
          <Notice tone="success">Stripe とつながっています。</Notice>
          <p className={styles.text}>アカウント：末尾 {connection.accountIdTail ?? '—'}{connection.connectedAt ? `・${formatDate(connection.connectedAt, { style: 'list-day', fallback: '—' })} から` : ''}</p>
          <div className={styles.actions}>
            {connection.dashboardUrl ? <Button href={connection.dashboardUrl} external>Stripe の管理画面を開く</Button> : null}
            <Button href="/booking/menus/settings?tab=payments">お支払いの設定</Button>
            <Button variant="danger-outline" onClick={() => setStopping(true)}>連携を解除</Button>
          </div>
        </div>
      ) : (
        <div className={styles.body}>
          <Steps label="Stripe をつなぐ手順" layout="guidance" steps={STEPS.map((label) => ({ label, state: 'todo' }))} />
          <p className={styles.text}>Stripe をまだ契約していない時は、開いた画面で新しく作れます。</p>
        </div>
      )}
      {connection.testMode ? <p className={styles.text}>いまは試験モードです。本物のお金は動きません。</p> : null}
    </Dialog>
  )
}
