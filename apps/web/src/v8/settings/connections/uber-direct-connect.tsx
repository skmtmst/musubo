'use client'

import { useState } from 'react'
import Button from '@/components/shared/button'
import { describeApiFailure } from '@/components/shared/api-error-message'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import { TextField } from '@/components/shared/text-field'
import { Steps } from '@/components/templates'
import { lineDeliveryApi, type UberDirectConnection } from '@/lib/api/helpers/line-delivery'
import { LINE_DELIVERY_CHANGED } from '@/lib/use-line-delivery-on'
import { formatDate } from '@/lib/format'
import styles from './connect-dialog.module.css'

const STEPS = ['［Uber Direct を開く］を押し、お店のアカウントでログインする', '「Developer」を開き、3つの値を写す', '［つなぐ］を押す']

/** お店が契約している Uber Direct をつなぐ。鍵は保存した後、画面に出さない。 */
export default function UberDirectConnect({ accountId, connection, onChanged, onClose }: {
  accountId: string
  connection: UberDirectConnection
  onChanged: () => void
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [stopping, setStopping] = useState(false)
  const [keys, setKeys] = useState({ customerId: '', clientId: '', clientSecret: '' })
  const settled = connection.connected && !connection.broken
  const filled = Boolean(keys.customerId.trim() && keys.clientId.trim() && keys.clientSecret.trim())
  const put = (key: keyof typeof keys) => (event: { target: { value: string } }) => setKeys((now) => ({ ...now, [key]: event.target.value }))
  const run = async (label: string, work: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try { await work(); window.dispatchEvent(new Event(LINE_DELIVERY_CHANGED)); onChanged(); onClose() } catch (cause) { setError(describeApiFailure(cause, label)); setBusy(false) }
  }

  if (stopping) return <ConfirmDialog open title="Uber Direct の連携を解除しますか？" destructive confirmLabel="解除する" busy={busy} error={error || undefined}
    description="LINE のデリバリーは、注文を受けられなくなります。これまでの注文は、デリバリー受注の履歴で見られます。"
    onConfirm={() => void run('解除', () => lineDeliveryApi.disconnect(accountId))} onCancel={() => { if (!busy) setStopping(false) }} />

  return <Dialog open title={settled ? 'Uber Direct' : 'Uber Direct をつなぐ'} designWidth={600} footerAlign="center" cancelLabel="閉じる" busy={busy} error={error || undefined}
    description="LINE で受けた注文を、Uber の配達員が届けます。配達の料金は、Uber からお店に請求されます。"
    confirmLabel="つなぐ" confirmDisabled={!filled} confirmDisabledReason="3つの値を入れてください"
    onConfirm={settled ? undefined : () => void run('Uber Direct をつなぐ操作', () => lineDeliveryApi.connect(accountId, keys))} onCancel={onClose}>
    <div className={styles.group}>
      {settled ? <>
        <Notice tone="success">Uber Direct とつながっています。</Notice>
        <p className={styles.text}>アカウント：末尾 {connection.customerIdTail ?? '—'}{connection.connectedAt ? `・${formatDate(connection.connectedAt, { style: 'list-day', fallback: '—' })} から` : ''}</p>
        <div className={styles.actions}>
          <Button href="/settings/line-delivery">デリバリーの設定</Button>
          <Button href="https://direct.uber.com" external>Uber Direct を開く</Button>
          <Button variant="danger-outline" disabled={connection.openOrders > 0} disabledReason={connection.openOrders > 0 ? `お届けが終わっていない注文が ${connection.openOrders} 件あります` : undefined} onClick={() => setStopping(true)}>連携を解除</Button>
        </div>
      </> : <>
        {connection.broken ? <Notice tone="warn">Uber Direct につながらなくなりました。3つの値を、もう一度入れてください。</Notice> : null}
        <Steps label="Uber Direct をつなぐ手順" layout="guidance" steps={STEPS.map((label) => ({ label, state: 'todo' }))} />
        <div className={styles.actions}><Button href="https://direct.uber.com" external>Uber Direct を開く</Button></div>
          <Field label="Customer ID" required><TextField aria-label="Customer ID" autoComplete="off" value={keys.customerId} onChange={put('customerId')} /></Field>
          <Field label="Client ID" required><TextField aria-label="Client ID" autoComplete="off" value={keys.clientId} onChange={put('clientId')} /></Field>
          <Field label="Client Secret" required><TextField aria-label="Client Secret" type="password" autoComplete="off" value={keys.clientSecret} onChange={put('clientSecret')} /></Field>
        <p className={styles.text}>まだ契約していない時は、開いた画面で申し込めます。Uber の審査があります。</p>
      </>}
      {connection.testMode ? <p className={styles.text}>いまは試験モードです。本物の配達員は来ません。</p> : null}
    </div>
  </Dialog>
}
