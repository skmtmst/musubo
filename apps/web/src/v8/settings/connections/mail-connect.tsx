'use client'

import { useEffect, useRef, useState } from 'react'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Disclosure from '@/components/shared/disclosure'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import type { AccountEmailLoginInput } from '@/lib/api'
import { formatDate } from '@/lib/format'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import { RsDialog } from '@/v8/restaurant/booking-kit/public/parts/index'
import { isActiveEmailConnection } from '../sns/email-connection-model'
import { useEmailConnection } from '../sns/use-email-connection'
import MailForwardSteps, { ForwardGuide, ForwardStart, HIDDEN_REASON } from './mail-forward-steps'
import MailLoginSteps from './mail-login-steps'
import styles from './connect-dialog.module.css'

const STOP = {
  login: { title: 'メールの連携を解除しますか？', description: 'お店に届いたメールは受信箱に入らなくなり、返信もできなくなります。これまでのメールも見えなくなりますが、同じアドレスでつなぎ直すと戻ります。預かったパスワードは消します。お店のメール自体は変わりません。', confirm: '解除する' },
  forward: { title: 'メールの連携を解除しますか？', description: 'お店に届いたメールは受信箱に入らなくなり、これまでのメールも見えなくなりますが、同じアドレスでつなぎ直すと戻ります。お店のメールの転送の設定も止めてください。', confirm: '解除する' },
  setup: { title: 'つなぐのをやめて、最初に戻しますか？', description: 'いまの転送用アドレスは使えなくなります。お店のメールで転送を設定していたら、止めてください。', confirm: '最初に戻す' },
}

/** お店のメールを受信箱につなぐ窓。ログインでつなげば読んで返信でき、転送なら読むだけになる。 */
export default function MailConnect({ accountId, canManage, lockedReason, onChanged, onClose }: {
  accountId: string
  canManage: boolean
  lockedReason: string
  onChanged: () => void
  onClose: () => void
}) {
  const mail = useEmailConnection(accountId, canManage, lockedReason)
  const { visible, busy, locked, actionError, issueCopy } = mail
  /** ログインでつなげない店が、読むだけの転送を選んだ時。 */
  const [forwarding, setForwarding] = useState(false)
  /** つながっている店が、パスワードを入れ直す・ログインの形へ切り替える時。 */
  const [relogin, setRelogin] = useState(false)
  const status = visible?.status
  const before = useRef(status)
  useEffect(() => {
    if (before.current && status && before.current !== status) onChanged()
    before.current = status
  }, [status, onChanged])

  const connected = status === 'connected'
  const active = isActiveEmailConnection(status)
  const byLogin = visible?.method === 'login'
  const broken = connected && visible?.issue === 'login_failed'
  const entering = relogin || broken || !active

  if (mail.disconnectOpen) {
    const words = STOP[!connected ? 'setup' : byLogin ? 'login' : 'forward']
    return <ConfirmDialog open title={words.title} description={words.description} confirmLabel={words.confirm} destructive busy={busy === 'disconnect'} busyLabel="処理中…" error={actionError || undefined} confirmLockedReason={locked} onConfirm={() => mail.disconnect()} onCancel={mail.closeDisconnect} />
  }

  const login = async (input: AccountEmailLoginInput) => {
    const error = await mail.login(input)
    if (!error) { setRelogin(false); onChanged() }
    return error
  }
  const issue = issueCopy ? <Notice tone="warn" heading={issueCopy.title}>{issueCopy.fix}</Notice> : null
  const stalled = mail.pollStalled ? <Notice tone="warn" action={<Button size="compact" onClick={mail.retry}>もう一度読み込む</Button>}>いまの状態を読み込めていません。</Notice> : null

  const body = !visible ? null : entering ? (
    <>
      {forwarding ? (
        <>
          <p className={styles.text}>転送で受け取ります。受信箱で読めますが、返信はお使いのメールから行います。</p>
          <ForwardStart mail={mail} />
        </>
      ) : <MailLoginSteps notice={broken ? issue : null} known={visible.provider ?? null} fixedAddress={active ? visible.mailbox : null} address={mail.mailboxDraft} onAddress={mail.setMailboxDraft} busy={busy === 'login'} lockedReason={locked} onLogin={login} onForward={active ? undefined : () => setForwarding(true)} />}
    </>
  ) : connected ? (
    <>
      {(byLogin ? null : issue) ?? <Notice tone="success">{byLogin ? 'メールとつながりました。これから届くメールが5分ほどで受信箱に入り、そのまま返信できます。' : 'メールとつながりました。届いたメールは受信箱に入ります。'}</Notice>}
      {stalled}
      <p className={styles.text}>お店のメールアドレス：{visible.mailbox ?? HIDDEN_REASON}</p>
      {byLogin && visible.replyFromName ? <p className={styles.text}>返信の差出人：{visible.replyFromName}</p> : null}
      <p className={styles.text}>{byLogin ? '最後に読みに行った' : '最後に受信を確かめた'}：{formatDate(visible.checkedAt, { style: 'detail', fallback: '—' })}</p>
      {!byLogin ? <p className={styles.text}>いまは転送で受け取っています。返信もするには、ログインでつなぎます。</p> : null}
      <div className={styles.actions}>
        {!byLogin ? <Button variant="primary" lockedReason={locked} onClick={() => setRelogin(true)}>返信もできるようにする</Button> : null}
        <Button href="/chats?channel=email">受信箱を開く</Button>
        {byLogin ? <Button lockedReason={locked} onClick={() => setRelogin(true)}>パスワードを入れ直す</Button>
          : <Button busy={busy === 'verify'} busyLabel="送信中…" widthReserve="idle" disabled={busy !== null} lockedReason={locked} onClick={() => mail.verify()}>受信を再確認する</Button>}
      </div>
      {!byLogin ? <Disclosure appearance="inset" size="compact" title="転送の設定のしかた"><ForwardGuide mail={mail} /></Disclosure> : null}
    </>
  ) : (
    <>
      <p className={styles.text}>お店に届くメールを、転送で受信箱に入れます。設定は最初の1回だけです。</p>
      {issue}
      {stalled}
      <MailForwardSteps mail={mail} />
    </>
  )

  return (
    <RsDialog
      open
      title={connected && !entering ? 'メール' : 'メールをつなぐ'}
      width={600}
      top={80}
      dirty={mail.mailboxDirty}
      busy={busy !== null}
      onCancel={onClose}
      actions={<>
        {relogin || forwarding && !active ? <Button disabled={busy !== null} onClick={() => { setRelogin(false); setForwarding(false) }}>戻る</Button>
          : active ? <Button variant="danger-outline" disabled={busy !== null} lockedReason={locked} onClick={mail.openDisconnect}>{connected ? '連携を解除' : 'やめて最初に戻す'}</Button> : null}
        <Button disabled={busy !== null} onClick={onClose}>閉じる</Button>
      </>}
    >
      {mail.loadError && !visible ? <ListState kind="error" error={mail.loadError} onRetry={mail.retry} /> : !visible ? <ListState kind="loading" /> : <div className={styles.body}>{body}{actionError ? <Notice tone="danger" role="alert">{actionError}</Notice> : null}</div>}
      <UnsavedLeaveDialog open={mail.leaveGuard.leaveTarget !== null} subject="入力したお店のメールアドレス" busy={busy === 'issue' || busy === 'login'} onConfirm={mail.leaveGuard.confirmLeave} onCancel={mail.leaveGuard.cancelLeave} />
    </RsDialog>
  )
}
