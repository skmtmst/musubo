'use client'

import { useState } from 'react'
import Button from '@/components/shared/button'
import CopyTextButton from '@/components/shared/copy-text-button'
import { Field } from '@/components/shared/form-controls'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import StatusBadge from '@/components/shared/status-badge'
import { TextField } from '@/components/shared/text-field'
import { Steps } from '@/components/templates'
import { forwardingSteps, type ForwardingProvider } from '../sns/email-connection-model'
import type { useEmailConnection } from '../sns/use-email-connection'
import styles from './connect-dialog.module.css'

export const HIDDEN_REASON = 'オーナーか管理者だけが見られます'
type Mail = ReturnType<typeof useEmailConnection>
const PROVIDERS: { value: ForwardingProvider; label: string }[] = [
  { value: 'outlook', label: 'Outlook' }, { value: 'gmail', label: 'Gmail' }, { value: 'yahoo', label: 'Yahoo!' }, { value: 'other', label: 'そのほか' },
]
const done = <StatusBadge tone="success">済み</StatusBadge>

function CopyRow({ value, label }: { value: string; label: string }) {
  return (
    <div className={styles.copyRow}>
      <span className={styles.value} title={value}>{value}</span>
      <CopyTextButton variant="secondary" value={value} aria-label={`${label}をコピー`} />
    </div>
  )
}

/** お店のメールで転送を設定する所。 */
export function ForwardGuide({ mail }: { mail: Mail }) {
  const [provider, setProvider] = useState<ForwardingProvider>('outlook')
  const { confirmation } = mail
  if (!mail.visible?.address) return <p className={styles.text}>{HIDDEN_REASON}</p>
  return (
    <div className={styles.group}>
      <RadioCardGroup legend="お使いのメール" columns={2}>
        {PROVIDERS.map((item) => <RadioCard key={item.value} name="forward-mail-provider" value={item.value} checked={provider === item.value} onChange={() => setProvider(item.value)} title={item.label} variant="compact" />)}
      </RadioCardGroup>
      <CopyRow value={mail.visible.address} label="転送用アドレス" />
      <ol className={styles.presses}>{forwardingSteps(provider).map((step) => <li key={step}>{step}</li>)}</ol>
      {confirmation ? (
        <>
          <p className={styles.label}>{confirmation.kind === 'url' ? '届いた確認用の URL（ブラウザに貼り付けて開きます）' : '届いた確認コード'}</p>
          <CopyRow value={confirmation.text} label={confirmation.kind === 'url' ? '確認用の URL' : '確認コード'} />
        </>
      ) : null}
    </div>
  )
}

/** 転送のための専用アドレスを出す前の入力。 */
export function ForwardStart({ mail }: { mail: Mail }) {
  return (
    <div className={styles.group}>
      <Field label="お店のメールアドレス" htmlFor="connect-mailbox" required error={mail.mailboxError || undefined}>
        <TextField id="connect-mailbox" type="email" inputMode="email" autoComplete="off" maxLength={254} placeholder="shop@example.com" value={mail.mailboxDraft} onChange={(event) => { mail.setMailboxDraft(event.target.value); mail.setMailboxError('') }} />
      </Field>
      <span><Button variant="primary" busy={mail.busy === 'issue'} busyLabel="処理中…" lockedReason={mail.locked} onClick={() => mail.issue()}>次へ</Button></span>
    </div>
  )
}

/** 専用アドレスを出した後、転送されて届くまで。 */
export default function MailForwardSteps({ mail }: { mail: Mail }) {
  const pending = mail.visible?.status === 'pending'
  const reopen = !pending || Boolean(mail.issueCopy)
  return (
    <Steps
      label="転送でつなぐ手順"
      layout="guidance"
      steps={[
        { key: 'mailbox', label: 'お店のメールアドレスを入れる', state: 'todo' },
        { key: 'forward', label: 'お店のメールで転送を設定する', state: 'todo' },
        { key: 'check', label: '届くのを確かめる', state: 'todo' },
      ]}
      contents={{
        ...(reopen ? { forward: <ForwardGuide mail={mail} /> } : {}),
        check: (
          <>
            <p className={styles.text}>{pending ? `${mail.visible?.mailbox ?? 'お店のメールアドレス'} に確認メールを送りました。転送されて届くと、この画面が「つながりました」に変わります。画面は閉じてもかまいません。` : '転送を設定したら押します。お店のメールアドレスに確認メールを送り、ここに届くかを確かめます。'}</p>
            <span><Button variant={pending ? 'secondary' : 'primary'} busy={mail.busy === 'verify'} busyLabel="送信中…" widthReserve="idle" lockedReason={mail.locked} onClick={() => mail.verify()}>{pending ? '確認メールを送り直す' : '確認メールを送る'}</Button></span>
          </>
        ),
      }}
      marks={{ mailbox: done, ...(pending ? { ...(reopen ? {} : { forward: done }), check: <StatusBadge tone="info">確認中</StatusBadge> } : {}) }}
    />
  )
}
