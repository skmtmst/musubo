'use client'

import { Fragment, useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Notice from '@/components/shared/notice'
import { InboxComposerActions, InboxComposerBottom, InboxDraftArea, InboxDraftCount, InboxInputBox } from '@/components/shared/inbox-composer'
import { InboxMessage, InboxMessageDay, InboxThreadLoading } from '@/components/shared/inbox-thread'
import { InboxComposer, InboxConversationPane, InboxMessages } from '@/components/templates/inbox-page'
import type { InstagramInboxConversation } from '@line-crm/shared'
import { formatListRecent, formatTime } from '@/lib/format'
import ConversationHead from './conversation-head'
import { formatDayJa, formatInboxDatetime, sameYmd } from './inbox-model'
import { useInstagramThread, type InstagramThread } from './use-instagram-thread'
import { useStaffRole } from '@/lib/staff-role'

/** 一覧の種類によらず、同じ会話の取得・既読・返信と表示を接続する。 */
export function ConnectedInstagramConversation({ chat, onChanged, onBack, onRead }: {
  chat: InstagramInboxConversation; onChanged: () => void; onBack: () => void; onRead?: () => void
}) {
  const role = useStaffRole()
  const thread = useInstagramThread(chat, role, onChanged, onRead)
  return <InstagramConversation chat={chat} thread={thread} onBack={onBack} />
}

/** Instagram が受け付ける返信の長さ（Worker と同じ上限）。 */
const INSTAGRAM_REPLY_MAX_LENGTH = 1000

const RESOLVE_SENT_TEXT = {
  title: '送信済みにしますか？',
  description: 'Instagram のアプリで、この返信がお客さまに届いていることを確かめてから記録してください。記録すると次の返信を送れます。',
  confirm: '送信済みにする',
}

/** 返信の期限までの残り（「あと5時間」「あと12分」）。 */
export function formatReplyWindowLeft(deadline: number, now: number): string {
  const minutes = Math.max(0, Math.ceil((deadline - now) / (60 * 1000)))
  return minutes < 60 ? `あと${minutes}分` : `あと${Math.floor(minutes / 60)}時間`
}

/** 吹き出しに出す返信の文の頭（長い文は省く）。 */
function quoteHead(content: string): string {
  const flat = content.replace(/\s+/g, ' ').trim()
  return flat.length > 30 ? `${flat.slice(0, 30)}…` : flat
}

/**
 * 受信箱の中央に出す Instagram の会話。頭・吹き出し・返信欄は LINE の会話と同じ部品を使う。
 * Instagram には担当・対応状況が無いので、頭はそれを出さず、右の欄の出し入れだけ置く。
 */
export default function InstagramConversation({ chat, thread, panel, onBack }: {
  chat: InstagramInboxConversation
  thread: InstagramThread
  panel?: { open: boolean; onToggle: () => void }
  onBack: () => void
}) {
  const router = useRouter()
  const [navPending, startNavTransition] = useTransition()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [confirming, setConfirming] = useState(false)
  const [closedNotice, setClosedNotice] = useState('')
  const [closedWarning, setClosedWarning] = useState('')
  const { detail, loadFailed, reload, text, setText, sending, sendError, sendOutcomeUnconfirmed, send, canEdit, canManage, readError, retryRead, canConfirmSent, canSend, lockedReason, blockedReason, deadline, now, pending, resolveSent, resolving, resolveError, clearResolveError } = thread
  const messages = detail?.messages ?? []
  const lastMessageAt = messages.at(-1)?.createdAt ?? chat.lastMessageAt
  const senderName = detail?.friendName ?? chat.friendName
  const senderPictureUrl = detail?.friendPictureUrl !== undefined ? detail.friendPictureUrl : chat.friendPictureUrl

  // 開いた時・送った後は、いちばん新しい吹き出しを見せる。
  useEffect(() => {
    const scroller = scrollerRef.current
    if (scroller) scroller.scrollTop = scroller.scrollHeight
  }, [messages.length])

  const openSettings = canManage && canEdit && detail && detail.replyState !== 'ready'
    ? <Button variant="text" size="inline" busy={navPending} busyLabel="移動中…" widthReserve="idle" onClick={() => startNavTransition(() => router.push('/settings/sns#instagram'))}>設定を開く</Button>
    : undefined
  const resolveActions = pending?.canResolve && canConfirmSent
    ? <>
        <Button variant="secondary" size="field" onClick={() => { clearResolveError(); setConfirming(true) }}>送信済みにする</Button>
        {openSettings}
      </>
    : <>{openSettings}<Button variant="text" size="inline" busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => reload()}>読み直す</Button></>
  const pendingMessage = pending
    ? `「${quoteHead(pending.content)}」の送信結果が分かりません。届いたか確かめられないため再送できません。${pending.canResolve && canConfirmSent ? 'Instagram で届いていることを確かめてから送信済みにしてください。' : 'Instagram で送信結果を確認してください。'}`
      + (detail?.replyState !== 'ready' ? ' Instagram をつなぎ直すと照合できます。' : '')
      + (!canConfirmSent ? ' 管理者に確定を頼んでください。' : '')
    : ''

  return (
    <InboxConversationPane selected data-inbox-channel="instagram">
      <ConversationHead
        name={senderName}
        pictureUrl={senderPictureUrl}
        sub={`Instagram・${formatListRecent(lastMessageAt)}`}
        subTitle={`Instagram・最終受信 ${formatInboxDatetime(lastMessageAt)}`}
        onBack={onBack}
        panel={panel}
      />
      {loadFailed ? (
        <Notice tone="danger" role="alert" message="会話を読み込めませんでした。" action={<Button variant="text" size="inline" busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => reload()}>もう一度読み込む</Button>} />
      ) : null}
      {readError ? <Notice tone="warn" message={readError} action={<Button variant="text" size="inline" onClick={retryRead}>既読を保存する</Button>} /> : null}
      <InboxMessages ref={scrollerRef}>
        <InboxThreadLoading loading={!detail && !loadFailed}>
          {messages.map((message, index) => (
            <Fragment key={`${message.direction}:${message.id}`}>
              {index === 0 || !sameYmd(messages[index - 1].createdAt, message.createdAt)
                ? <InboxMessageDay first={index === 0}>{formatDayJa(message.createdAt)}</InboxMessageDay>
                : null}
              <InboxMessage
                outgoing={message.direction === 'outgoing'}
                last={index === messages.length - 1}
                time={formatTime(message.createdAt)}
                senderName={message.direction === 'outgoing' ? '担当者' : undefined}
                sendStatus={message.direction === 'outgoing' ? 'sent' : undefined}
              >
                {message.content}
              </InboxMessage>
            </Fragment>
          ))}
        </InboxThreadLoading>
      </InboxMessages>
      <InboxComposer>
        {detail?.lateEchoNotice && closedNotice !== `${chat.id}:${detail.lateEchoNotice}` ? <Notice tone="warn" role="alert" message={detail.lateEchoNotice} onClose={() => setClosedNotice(`${chat.id}:${detail.lateEchoNotice ?? ''}`)} /> : null}
        {detail?.reconciliationWarning && closedWarning !== `${chat.id}:${detail.reconciliationWarning}` ? <Notice tone="warn" role="alert" message={detail.reconciliationWarning} onClose={() => setClosedWarning(`${chat.id}:${detail.reconciliationWarning ?? ''}`)} /> : null}
        {pending ? (
          <Notice tone="warn" role="status" actionLayout="stack-on-narrow" message={pendingMessage} action={resolveActions} />
        ) : sendOutcomeUnconfirmed ? (
          <Notice tone="warn" role="status" message="送信結果を確認できないため、会話を読み直して状態を確認するまで再送できません。" action={<Button variant="text" size="inline" busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => reload()}>読み直す</Button>} />
        ) : blockedReason ? (
          <Notice tone="warn" role="status" message={blockedReason} action={openSettings} />
        ) : null}
        {pending?.warning && !detail?.reconciliationWarning ? <Notice tone="warn" role="alert" message={pending.warning} /> : null}
        {sendError ? <Notice tone="danger" role="alert" message={sendError} /> : null}
        <InboxInputBox>
          <InboxDraftArea
            aria-label="メッセージを入力"
            placeholder="メッセージを入力"
            value={text}
            disabled={!canSend || sending}
            maxLength={INSTAGRAM_REPLY_MAX_LENGTH}
            onChange={(event) => setText(event.target.value)}
          />
          <InboxComposerBottom>
            {canSend && deadline !== null ? (
              <InboxDraftCount data-instagram-reply-window="">
                {`返信の期限 ${formatInboxDatetime(new Date(deadline).toISOString())}（${formatReplyWindowLeft(deadline, now)}）`}
              </InboxDraftCount>
            ) : null}
            <InboxComposerActions>
              <Button variant="primary" disabled={!canSend || !text.trim()} lockedReason={lockedReason} busy={sending} busyLabel="送信中…" onClick={() => void send()}>
                送る
              </Button>
            </InboxComposerActions>
          </InboxComposerBottom>
        </InboxInputBox>
      </InboxComposer>
      <ConfirmDialog
        open={confirming && pending !== null}
        title={RESOLVE_SENT_TEXT.title}
        description={RESOLVE_SENT_TEXT.description}
        confirmLabel={RESOLVE_SENT_TEXT.confirm}
        busy={resolving}
        busyLabel="記録しています…"
        error={resolveError || undefined}
        onConfirm={() => {
          // 共通の窓は返した約束を待つ間、押し直しを受けない（記録を2回送らない）。
          return resolveSent().then((done) => {
            if (done) setConfirming(false)
          })
        }}
        onCancel={() => { if (!resolving) setConfirming(false) }}
      >
        {pending ? <p className="text-ink-secondary text-sm">{`返信：「${quoteHead(pending.content)}」`}</p> : null}
      </ConfirmDialog>
    </InboxConversationPane>
  )
}
