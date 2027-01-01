'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Button from '@/components/shared/button'
import { describeApiFailure } from '@/components/shared/api-error-message'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import { TextField } from '@/components/shared/text-field'
import { Steps } from '@/components/templates'
import { lineDeliveryApi, type UberDirectConnection } from '@/lib/api/helpers/line-delivery'
import { LINE_DELIVERY_CHANGED } from '@/lib/use-line-delivery-on'
import { formatDate } from '@/lib/format'
import styles from './connect-dialog.module.css'

const STEP_OPEN = 'Uber Direct を開いて、お店のアカウントでログインする'
const STEP_KEYS = '「Developer」の3つの値を写す'

/** お店が契約している Uber Direct をつなぐ。鍵は保存した後、画面に出さない。 */
export default function UberDirectConnect({ accountId, connection, onChanged, onClose, canManage, lockedReason }: {
  canManage: boolean
  lockedReason: string
  accountId: string
  connection: UberDirectConnection
  onChanged: () => void
  onClose: () => void
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [stopping, setStopping] = useState(false)
  const [keys, setKeys] = useState({ customerId: '', clientId: '', clientSecret: '' })
  const settled = connection.connected && !connection.broken
  const filled = Boolean(keys.customerId.trim() && keys.clientId.trim() && keys.clientSecret.trim())
  const put = (key: keyof typeof keys) => (event: { target: { value: string } }) => setKeys((now) => ({ ...now, [key]: event.target.value }))
  /** つないだ後は窓を閉じず、「デリバリーを開く」を出す。 */
  const run = async (label: string, work: () => Promise<unknown>, keepOpen = false) => {
    if (!canManage) return
    setBusy(true)
    setError('')
    try { await work(); window.dispatchEvent(new Event(LINE_DELIVERY_CHANGED)); onChanged(); if (keepOpen) setBusy(false); else onClose() } catch (cause) { setError(describeApiFailure(cause, label)); setBusy(false) }
  }

  if (stopping) return <ConfirmDialog open title="Uber Direct の連携を解除しますか？" destructive confirmLabel="連携を解除する" confirmLockedReason={!canManage ? lockedReason : undefined} busy={busy} error={error || undefined}
    description="LINE のデリバリーは、注文を受けられなくなります。料理の値段と設定は残ります。"
    onConfirm={() => void run('解除', () => lineDeliveryApi.disconnect(accountId))} onCancel={() => { if (!busy) setStopping(false) }} />

  return <Dialog open title={settled ? 'Uber Direct' : 'Uber Direct をつなぐ'} designWidth={600} cancelLabel="閉じる" busy={busy} error={error || undefined}
    headerIcon={<img className={styles.logo} src="/service-icons/uber-direct.webp" alt="" width={40} height={40} />}
    description="LINE で受けた注文を、配達パートナーがお届けします。配達の料金は、Uber からお店に請求されます。"
    confirmLockedReason={!settled && !canManage ? lockedReason : undefined}
    confirmLabel={settled ? 'デリバリーを開く' : 'つなぐ'} confirmDisabled={!settled && !filled} confirmDisabledReason="3つの値を入れてください"
    onConfirm={settled ? () => router.push('/restaurant-test/delivery?view=settings') : () => void run('Uber Direct をつなぐ操作', () => lineDeliveryApi.connect(accountId, keys), true)} onCancel={onClose}>
    <div className={styles.group} data-loose>
      {!canManage ? <ReadOnlyNotice need="manager" /> : null}
      {settled ? <>
        <Notice tone="success">Uber Direct とつながっています。左のメニューに「デリバリー」が出ます。</Notice>
        <p className={styles.text}>アカウント：末尾 {connection.customerIdTail ?? '—'}{connection.connectedAt ? `・${formatDate(connection.connectedAt, { style: 'list-day', fallback: '—' })} から` : ''}</p>
        <div className={styles.actions}>
          <Button href="https://direct.uber.com" external>Uber Direct を開く</Button>
          <Button variant="danger-outline" disabled={connection.openOrders > 0} disabledReason={connection.openOrders > 0 ? `お届けが終わっていない注文が ${connection.openOrders} 件あります` : undefined} lockedReason={!canManage ? lockedReason : undefined} onClick={() => { if (canManage) setStopping(true) }}>連携を解除する</Button>
        </div>
      </> : <>
        {connection.broken ? <Notice tone="warn">Uber Direct につながらなくなりました。3つの値を、もう一度入れてください。</Notice> : null}
        <Steps label="Uber Direct をつなぐ手順" layout="guidance" steps={[STEP_OPEN, STEP_KEYS].map((label) => ({ label, state: 'todo' }))} contents={{
          [STEP_OPEN]: <div className={styles.actions}><Button href="https://direct.uber.com" external>Uber Direct を開く</Button></div>,
          [STEP_KEYS]: <div className={styles.group} data-loose>
            <Field label="Customer ID" required><TextField aria-label="Customer ID" disabled={!canManage} autoComplete="off" value={keys.customerId} onChange={put('customerId')} /></Field>
            <Field label="Client ID" required><TextField aria-label="Client ID" disabled={!canManage} autoComplete="off" value={keys.clientId} onChange={put('clientId')} /></Field>
            <Field label="Client Secret" required note="保存した後は、画面に出しません"><TextField aria-label="Client Secret" type="password" disabled={!canManage} autoComplete="new-password" value={keys.clientSecret} onChange={put('clientSecret')} /></Field>
          </div>,
        }} />
        <p className={styles.text}>まだ契約していない時は、開いた画面で申し込めます。</p>
      </>}
      {connection.testMode ? <p className={styles.text}>いまは試験モードです。本物の配達は動きません。</p> : null}
    </div>
  </Dialog>
}
