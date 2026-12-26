'use client'
import { type ReactNode } from 'react'
import { useEmailConnection } from './use-email-connection'
import Link from 'next/link'
import { ArrowRight, Check, Copy, Mail, RefreshCw, Send } from 'lucide-react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import CopyTextButton from '@/components/shared/copy-text-button'
import { CustomerInfoRows } from '@/components/shared/customer-info-rows'
import Dialog from '@/components/shared/dialog'
import Disclosure from '@/components/shared/disclosure'
import { Field } from '@/components/shared/form-controls'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import TruncatedText from '@/components/shared/truncated-text'
import { TextField } from '@/components/shared/text-field'
import { formatDate } from '@/lib/format'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import { ACCOUNT_EMAIL_RECEIVE_ONLY_NOTE } from '@/lib/status-labels'
import snsStyles from './sns.module.css'
import styles from './email-card.module.css'
import { EmailForwardingGuide } from './email-forwarding-guide'
import {
  isActiveEmailConnection,
} from './email-connection-model'

const REPLY_CAPABILITY = '受信箱から、お店の名前で返信できます'
const REPLY_FROM_NOTE = 'お客さまの返事は、お店のメールアドレスに届き、受信箱にも入ります。'
const CAPABILITIES = ['お店のメールアドレスに届いたメールを受信箱で読めます', '添付ファイルを受信箱から保存できます']
/** 返信の案内。受信箱の店舗の会話の返信欄の吹き出しと同じ言葉。 */
const REPLY_NOTE = ACCOUNT_EMAIL_RECEIVE_ONLY_NOTE
const LIMIT_NOTE = 'お店のドメインや DNS の設定は要りません。添付は最大16件で、メール全体の上限は10 MiBです。'
/** 転送用アドレスなどを見られない人へ出す理由。値が無いのではなく見せないことを伝える。 */
const HIDDEN_REASON = 'オーナーか管理者だけが見られます'
/** 受信を再確認したあと、状態が変わったかを読み直す長さ。 */


/**
 * 設定 › メール・SNS連携の「メール」の枠。お店のメールアドレスに届くメールを、転送用アドレスで受信箱へ取り込む。
 * 「メールをつなぐ」→転送用アドレスのコピー→使っているメールの数行の手順→届いた確認コードのコピー→確認メール→接続済み、
 * までをこの枠だけで終えられるようにする。権限が無い人にも操作は消さず、理由を添えて押せない形で置く。
 */
export function EmailConnectionCard({ accountId, canManage, lockedReason }: { accountId: string | null; canManage: boolean; lockedReason: string }) {
  const { visible, busy, loadError, issueOpen, setIssueOpen, mailboxDraft, setMailboxDraft, mailboxError, setMailboxError, disconnectOpen, actionError, setActionError, pollStalled, inboxReceiving, mailboxDirty, leaveGuard, retry, openIssue, issue, verify, openDisconnect, closeDisconnect, disconnect, badge, locked, confirmation, issueCopy, cardError } = useEmailConnection(accountId, canManage, lockedReason)

  const capabilities = (connected: boolean) => (
    <>
      <p className={snsStyles.listTitle}>{connected ? 'できること' : 'つなぐとできること'}</p>
      <ul className={snsStyles.checks}>
        {[...CAPABILITIES, ...(visible?.canReply ? [REPLY_CAPABILITY] : [])].map((text) => <li key={text}><Check size={16} aria-hidden className={snsStyles.checkMark} />{text}</li>)}
      </ul>
    </>
  )

  /*
   * 転送用アドレスは打ち込む欄ではないので、読み取り専用の文字と［コピーする］で出す（1行で省略し、全文は吹き出し）。
   * 見られない人には値の代わりに理由を出し、［コピーする］は理由つきの押せない形にする。
   */
  const addressRow = {
    label: '転送用アドレス',
    value: (
      <span className={styles.copyText}>
        <TruncatedText value={visible?.address ?? HIDDEN_REASON} />
        {visible?.address
          ? <CopyTextButton variant="text" size="inline" icon={<Copy size={16} aria-hidden />} label="コピーする" value={visible.address} aria-label="転送用アドレスをコピーする" />
          : <Button variant="text" size="inline" lockedReason={HIDDEN_REASON}><Copy size={16} aria-hidden />コピーする</Button>}
      </span>
    ),
  }
  const addressField = <CustomerInfoRows rows={[addressRow]} />

  const confirmationField = confirmation ? (
    <>
      {/* 確認コード・確認用の URL も読み取り専用の値なので、転送用アドレスと同じく文字と［コピーする］で出す。 */}
      <CustomerInfoRows
        rows={[{
          label: confirmation.kind === 'url' ? '届いた確認用の URL' : '届いた確認コード',
          value: (
            <span className={styles.copyText}>
              <TruncatedText value={confirmation.text} url={confirmation.kind === 'url'} />
              <CopyTextButton
                variant="text"
                size="inline"
                icon={<Copy size={16} aria-hidden />}
                label="コピーする"
                value={confirmation.text}
                aria-label={confirmation.kind === 'url' ? '確認用の URL をコピーする' : '確認コードをコピーする'}
              />
            </span>
          ),
        }]}
      />
      <p className={snsStyles.note}>
        {confirmation.kind === 'url'
          ? 'この URL をコピーし、ブラウザのアドレス欄に貼り付けて開くと、転送先の確認が終わります。'
          : 'このコードをコピーし、お使いのメールの確認コードの欄に貼り付けてください。'}
      </p>
    </>
  ) : canManage ? (
    <p className={snsStyles.note}>Gmail・Yahoo!メールの確認コードはここに表示されます。届かないときは、登録した転送先を確認してメールサービス側で送り直してください。</p>
  ) : null

  const disconnectAction = (
    <div className={snsStyles.actions}>
      <Button
        variant="text"
        textTone="danger"
        onClick={openDisconnect}
        disabled={Boolean(busy)}
        lockedReason={locked}
      >
        接続を解除する
      </Button>
    </div>
  )

  const stalledNotice = pollStalled ? (
    <Notice
      tone="warn"
      compact
      message="接続の状態を読み直せていません。通信を確かめてから読み直してください。"
      action={<Button variant="text" size="inline" busyLabel="読み込んでいます…" widthReserve="idle" onClick={retry}>読み直す</Button>}
    />
  ) : null

  let body: ReactNode
  if (!accountId) {
    body = <ListState kind="empty" title="LINEアカウントを選んでください" description="画面右上で接続先のLINEアカウントを選んでください。" />
  } else if (loadError && !visible) {
    body = <ListState kind="error" error={loadError} onRetry={retry} />
  } else if (!visible) {
    body = <ListState kind="loading" />
  } else if (!isActiveEmailConnection(visible.status)) {
    body = (
      <>
        <p className={snsStyles.cardSub}>
          {visible.status === 'revoked'
            ? '前の転送用アドレスは解除してあり、届いたメールは取り込みません。もう一度つなぐときは、新しい転送用アドレスでお店のメールの転送を設定し直してください。'
            : 'お店のメールアドレスに届くメールを、転送で受信箱に取り込みます。お店のメールで転送を設定するだけで、この画面の中で最後までつなげます。'}
        </p>
        {capabilities(false)}
        <p className={snsStyles.note}>{visible.canReply ? REPLY_FROM_NOTE : REPLY_NOTE}</p>
        <div className={snsStyles.actions}>
          <Button variant="primary" onClick={openIssue} disabled={Boolean(busy)} lockedReason={locked}>
            <Mail size={16} aria-hidden />
            メールをつなぐ
          </Button>
        </div>
        <p className={snsStyles.foot}>{LIMIT_NOTE}</p>
      </>
    )
  } else if (visible.status === 'connected') {
    body = (
      <>
        {issueCopy ? <Notice tone="warn" compact heading={issueCopy.title}>{issueCopy.fix}</Notice> : null}
        {stalledNotice}
        <p className={snsStyles.cardSub}>お店のメールアドレスに届いたメールが、受信箱に入ります。</p>
        <CustomerInfoRows
          rows={[
            addressRow,
            { label: 'お店のメールアドレス', value: visible.mailbox ?? HIDDEN_REASON },
            ...(visible.canReply && visible.replyFromName ? [{ label: '返信の差出人', value: visible.replyFromName }] : []),
            { label: '最後に受信を確かめた日時', value: visible.checkedAt ? formatDate(visible.checkedAt, { style: 'detail' }) : '—' },
          ]}
        />
        <div className={snsStyles.btnRow}>
          <Link className={snsStyles.link} href="/chats?channel=email">受信箱で見る<ArrowRight size={16} aria-hidden /></Link>
        </div>
        {capabilities(true)}
        <p className={snsStyles.note}>{visible.canReply ? REPLY_FROM_NOTE : REPLY_NOTE}</p>
        <Disclosure appearance="inset" size="compact" title="転送の設定のしかた">
          <EmailForwardingGuide />
        </Disclosure>
        <div className={snsStyles.actions}>
          <Button variant="secondary" widthReserve="idle" onClick={() => verify()} disabled={Boolean(busy)} busy={busy === 'verify'} busyLabel="送信中…" lockedReason={locked}>
            <RefreshCw size={16} aria-hidden />
            受信を再確認する
          </Button>
        </div>
        <p className={snsStyles.foot}>受信を再確認すると、お店のメールアドレスに確認メールを送ります。確認が済むまで、届いたメールはこれまでどおり受信箱に入ります。</p>
        {disconnectAction}
      </>
    )
  } else {
    /* 設定中・受信確認待ち：1〜3 の順に、この枠の中だけで最後まで進める。 */
    const pending = visible.status === 'pending'
    body = (
      <>
        {issueCopy ? <Notice tone="warn" compact heading={issueCopy.title}>{issueCopy.fix}</Notice> : null}
        {stalledNotice}
        {pending && inboxReceiving ? <p className={snsStyles.note}>確認が済むまで、届いたメールはこれまでどおり受信箱に入ります。</p> : null}
        <ol className={styles.flow}>
          <li className={styles.flowStep}>
            <h3 className={styles.flowTitle}>1. 転送用アドレスをコピーする</h3>
            {addressField}
            <p className={snsStyles.note}>{`お店のメールアドレス：${visible.mailbox ?? HIDDEN_REASON}`}</p>
          </li>
          <li className={styles.flowStep}>
            <h3 className={styles.flowTitle}>2. お使いのメールで転送を設定する</h3>
            <EmailForwardingGuide />
            {confirmationField}
          </li>
          <li className={styles.flowStep}>
            <h3 className={styles.flowTitle}>3. 確認メールを送る</h3>
            <p className={snsStyles.note}>
              {pending
                ? 'お店のメールアドレスに確認メールを送りました。転送されて届くと「接続済み」に変わります。数分かかることがあります。'
                : '転送を設定したら、お店のメールアドレスに確認メールを送ります。転送されて届くと「接続済み」に変わります。'}
            </p>
            <div className={snsStyles.actions}>
              <Button
                variant={pending ? 'secondary' : 'primary'}
                widthReserve="idle"
                onClick={() => verify()}
                disabled={Boolean(busy)}
                busy={busy === 'verify'}
                busyLabel="送信中…"
                lockedReason={locked}
              >
                <Send size={16} aria-hidden />
                {pending ? '確認メールを送り直す' : '確認メールを送る'}
              </Button>
            </div>
          </li>
        </ol>
        <p className={snsStyles.foot}>{LIMIT_NOTE}</p>
        {disconnectAction}
      </>
    )
  }

  return (
    <Card id="email" appearance="outlined" layout="vertical" padding="default" gap="normal" aria-labelledby="sns-email-title">
      <div className={snsStyles.cardHead}>
        <span className={snsStyles.mark}><Mail size={20} aria-hidden /></span>
        <h2 id="sns-email-title" className={snsStyles.cardTitle}>メール</h2>
        {badge ? <StatusBadge tone={badge.tone} size="compact" dot={false}>{badge.label}</StatusBadge> : null}
        <span className={snsStyles.rowSpacer} />
      </div>
      {body}
      {cardError ? <Notice tone="danger" compact message={cardError} /> : null}

      <Dialog
        open={issueOpen}
        title="メールをつなぐ"
        designWidth={560}
        busy={busy === 'issue'}
        busyLabel="発行中…"
        dirty={mailboxDirty}
        error={issueOpen && actionError ? actionError : undefined}
        confirmLabel="転送用アドレスを発行する"
        confirmLockedReason={locked}
        onConfirm={() => issue()}
        onCancel={() => {
          if (busy === 'issue') return
          setIssueOpen(false)
          setActionError('')
          setMailboxError('')
        }}
      >
        <Field
          label="お店のメールアドレス"
          htmlFor="sns-email-mailbox"
          required
          error={mailboxError || undefined}
          note="お客さまからのメールが届いているアドレスです。転送の確認メールもここに送ります。"
        >
          <TextField
            id="sns-email-mailbox"
            type="email"
            inputMode="email"
            autoComplete="email"
            maxLength={254}
            placeholder="shop@example.com"
            value={mailboxDraft}
            onChange={(event) => { setMailboxDraft(event.target.value); setMailboxError('') }}
          />
        </Field>
        <p className={snsStyles.note}>このアドレス専用の転送用アドレスを発行します。お店のメールで、そのアドレスへの転送を設定します。お店のドメインや DNS の設定は要りません。</p>
        {/* 窓の中に置き、確かめは窓より上に重ねる。 */}
        <UnsavedLeaveDialog
          open={leaveGuard.leaveTarget !== null}
          subject="入力したお店のメールアドレス"
          busy={busy === 'issue'}
          onConfirm={leaveGuard.confirmLeave}
          onCancel={leaveGuard.cancelLeave}
        />
      </Dialog>

      <ConfirmDialog
        open={disconnectOpen}
        title="メールの接続を解除しますか？"
        description="転送用アドレスは使えなくなり、届いたメールは受信箱に取り込まれなくなります。お店のメールの転送の設定も止めてください。Yahoo!メールで転送している場合は、自動転送を止めたうえで、連絡用メールアドレスに入れた転送用アドレスも見直してください。もう一度つなぐときは、新しい転送用アドレスを発行します。"
        confirmLabel="解除する"
        destructive
        busy={busy === 'disconnect'}
        busyLabel="解除中…"
        error={disconnectOpen && actionError ? actionError : undefined}
        confirmLockedReason={locked}
        onConfirm={() => disconnect()}
        onCancel={closeDisconnect}
      />
    </Card>
  )
}
