'use client'

import { useEffect, useRef, useState } from 'react'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import CopyTextButton, { copyText } from '@/components/shared/copy-text-button'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import Disclosure from '@/components/shared/disclosure'
import { Field } from '@/components/shared/form-controls'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import SegmentedControl from '@/components/shared/segmented'
import StatusBadge from '@/components/shared/status-badge'
import { TextField } from '@/components/shared/text-field'
import { Steps } from '@/components/templates'
import { formatDate } from '@/lib/format'
import { FORWARDING_PROVIDERS, forwardingSteps, isActiveEmailConnection, type ForwardingProvider } from '../sns/email-connection-model'
import { useEmailConnection } from '../sns/use-email-connection'
import styles from './connect-dialog.module.css'

const GMAIL_FORWARDING_URL = 'https://mail.google.com/mail/u/0/#settings/fwdandpop'
const HIDDEN_REASON = 'オーナーか管理者だけが見られます'
/** スマホの幅でも4つが1列に収まる長さにする。 */
const PROVIDERS = FORWARDING_PROVIDERS.map((item) => item.value === 'yahoo' ? { ...item, label: 'Yahoo!' } : item)
const done = <StatusBadge tone="success">済み</StatusBadge>

function CopyRow({ value, label }: { value: string; label: string }) {
  return (
    <div className={styles.copyRow}>
      <span className={styles.value} title={value}>{value}</span>
      <CopyTextButton variant="secondary" value={value} aria-label={`${label}をコピー`} />
    </div>
  )
}

/** お店のメールで転送を設定する所。Gmail だけは、設定の画面を直接開ける。 */
function ForwardStep({ address, confirmation }: { address: string; confirmation: { kind: string; text: string } | null }) {
  const [provider, setProvider] = useState<ForwardingProvider>('gmail')
  const gmail = provider === 'gmail'
  return (
    <>
      <SegmentedControl<ForwardingProvider> aria-label="お使いのメール" selectionMode="radio" size="compact" options={PROVIDERS} value={provider} onChange={setProvider} />
      {gmail ? <span><Button variant="primary" href={GMAIL_FORWARDING_URL} external onClick={() => { void copyText(address).catch(() => undefined) }}>コピーして Gmail の設定を開く</Button></span> : null}
      <CopyRow value={address} label="転送用アドレス" />
      <ol className={styles.presses}>{forwardingSteps(provider).slice(gmail ? 1 : 0).map((step) => <li key={step}>{step}</li>)}</ol>
      {gmail ? <p className={styles.text}>Gmail の転送は、パソコンで設定します。</p> : null}
      {confirmation ? (
        <div className={styles.group}>
          <p className={styles.label}>{confirmation.kind === 'url' ? '届いた確認用の URL（ブラウザに貼り付けて開きます）' : '届いた確認コード'}</p>
          <CopyRow value={confirmation.text} label={confirmation.kind === 'url' ? '確認用の URL' : '確認コード'} />
        </div>
      ) : null}
    </>
  )
}

/** お店のメールを受信箱につなぐ窓。アドレスを入れてから、届くのを確かめるまでをここで終える。 */
export default function MailConnect({ accountId, canManage, lockedReason, onChanged, onClose }: {
  accountId: string
  canManage: boolean
  lockedReason: string
  onChanged: () => void
  onClose: () => void
}) {
  const mail = useEmailConnection(accountId, canManage, lockedReason)
  const { visible, busy, locked, actionError, issueCopy } = mail
  const status = visible?.status
  const before = useRef(status)
  useEffect(() => {
    if (before.current && status && before.current !== status) onChanged()
    before.current = status
  }, [status, onChanged])

  if (mail.disconnectOpen) {
    return (
      <ConfirmDialog
        open
        title={mail.visible?.status === 'connected' ? 'メールの連携を解除しますか？' : 'つなぐのをやめて、最初に戻しますか？'}
        description={mail.visible?.status !== 'connected' ? 'いまの転送用アドレスは使えなくなります。お店のメールで転送を設定していたら、止めてください。' : "お店に届いたメールは受信箱に入らなくなり、返信もできなくなります。お店のメールの転送の設定も止めてください。これまでのメールも受信箱に出なくなります。"}
        confirmLabel={mail.visible?.status === 'connected' ? '解除する' : '最初に戻す'}
        destructive
        busy={busy === 'disconnect'}
        busyLabel="処理中…"
        error={actionError || undefined}
        confirmLockedReason={locked}
        onConfirm={() => mail.disconnect()}
        onCancel={mail.closeDisconnect}
      />
    )
  }

  const connected = status === 'connected'
  const active = isActiveEmailConnection(status)
  const pending = status === 'pending'
  const address = visible?.address
  const issue = issueCopy ? <Notice tone="warn" heading={issueCopy.title}>{issueCopy.fix}</Notice> : null
  const stalled = mail.pollStalled ? <Notice tone="warn" action={<Button size="compact" onClick={mail.retry}>もう一度読み込む</Button>}>いまの状態を読み込めていません。</Notice> : null
  const forward = address ? <ForwardStep address={address} confirmation={mail.confirmation} /> : <p className={styles.text}>{HIDDEN_REASON}</p>

  return (
    <Dialog
      open
      title={connected ? 'メール' : 'メールをつなぐ'}
      designWidth={600}
      dirty={!active && mail.mailboxDraft.trim() !== ''}
      busy={busy !== null}
      error={actionError || undefined}
      onCancel={onClose}
      footer={<DialogActions>
        {active ? <Button variant="danger-outline" disabled={busy !== null} lockedReason={locked} onClick={mail.openDisconnect}>{connected ? '連携を解除' : 'やめて最初に戻す'}</Button> : null}
        <Button disabled={busy !== null} onClick={onClose}>閉じる</Button>
      </DialogActions>}
    >
      {mail.loadError && !visible ? <ListState kind="error" error={mail.loadError} onRetry={mail.retry} /> : !visible ? <ListState kind="loading" /> : connected ? (
        <div className={styles.body}>
          {issue ?? <Notice tone="success">{visible.canReply ? 'メールとつながりました。届いたメールは受信箱に入り、そのまま返信できます。' : 'メールとつながりました。届いたメールは受信箱に入ります。'}</Notice>}
          {stalled}
          <p className={styles.text}>お店のメールアドレス：{visible.mailbox ?? HIDDEN_REASON}</p>
          {visible.canReply && visible.replyFromName ? <p className={styles.text}>返信の差出人：{visible.replyFromName}</p> : null}
          <p className={styles.text}>最後に受信を確かめた：{formatDate(visible.checkedAt, { style: 'detail', fallback: '—' })}</p>
          {address ? <Disclosure appearance="inset" size="compact" title="転送の設定のしかた"><div className={styles.group}><ForwardStep address={address} confirmation={mail.confirmation} /></div></Disclosure> : null}
          <div className={styles.actions}>
            <Button href="/chats?channel=email">受信箱を開く</Button>
            <Button busy={busy === 'verify'} busyLabel="送信中…" widthReserve="idle" disabled={busy !== null} lockedReason={locked} onClick={() => mail.verify()}>受信を再確認する</Button>
          </div>
        </div>
      ) : (
        <div className={styles.body}>
          <p className={styles.text}>お店に届くメールを受信箱で読んで、そのまま返信できるようにします。設定は最初の1回だけです。</p>
          {issue}
          {stalled}
          <Steps
            label="メールをつなぐ手順"
            layout="guidance"
            steps={[
              { key: 'mailbox', label: 'お店のメールアドレスを入れる', state: 'todo' },
              { key: 'forward', label: 'お店のメールで転送を設定する', state: 'todo' },
              { key: 'check', label: '届くのを確かめる', state: 'todo' },
            ]}
            contents={{
              ...(!active ? { mailbox: (
                <>
                  <Field label="お店のメールアドレス" htmlFor="connect-mailbox" required error={mail.mailboxError || undefined} note="お客さまからのメールが届いているアドレスです。">
                    <TextField id="connect-mailbox" type="email" inputMode="email" autoComplete="email" maxLength={254} placeholder="shop@example.com" value={mail.mailboxDraft} onChange={(event) => { mail.setMailboxDraft(event.target.value); mail.setMailboxError('') }} />
                  </Field>
                  <span><Button variant="primary" busy={busy === 'issue'} busyLabel="処理中…" lockedReason={locked} onClick={() => mail.issue()}>次へ</Button></span>
                </>
              ) } : {}),
              ...(active && (!pending || issue) ? { forward } : {}),
              ...(active ? { check: (
                <>
                  <p className={styles.text}>{pending ? `${visible.mailbox ?? 'お店のメールアドレス'} に確認メールを送りました。転送されて届くと、この画面が「つながりました」に変わります。数分かかることがあります。画面は閉じてもかまいません。` : '転送を設定したら押します。お店のメールアドレスに確認メールを送り、ここに届くかを確かめます。'}</p>
                  <span><Button variant={pending ? 'secondary' : 'primary'} busy={busy === 'verify'} busyLabel="送信中…" widthReserve="idle" lockedReason={locked} onClick={() => mail.verify()}>{pending ? '確認メールを送り直す' : '確認メールを送る'}</Button></span>
                </>
              ) } : {}),
            }}
            marks={{ ...(active ? { mailbox: done } : {}), ...(pending ? { ...(issue ? {} : { forward: done }), check: <StatusBadge tone="info">確認中</StatusBadge> } : {}) }}
          />
        </div>
      )}
    </Dialog>
  )
}
