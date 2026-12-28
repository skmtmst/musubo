'use client'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import type { AccountEmailInboxItem, AccountEmailThreadDetail } from '@line-crm/shared'
import { isStepUpRequired, useStepUpGate } from '@/components/step-up-prompt'
import { PERMISSION_LOCK_REASON, permissionLockReason } from '@/components/shared/permission-lock'
import { readPermissionSessionSnapshot } from '@/lib/session-snapshot'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { ApiError, api } from '@/lib/api'
import { useListSnapshot } from '@/lib/use-list-snapshot'
import { withRequestTimeout } from '@/lib/request-timeout'
import { useOpsStatusVisible } from '@/lib/ops-status-access'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { canEditFeature } from '@/lib/staff-capability'
import { formatTime } from '@/lib/format'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import ConversationHead from '@/components/shared/inbox-conversation-head'
import StatusBadge from '@/components/shared/status-badge'
import { SUPPORT_STATUS_LABELS, SUPPORT_STATUS_TONES } from '@/components/shared/status-pill'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { notifyToast } from '@/components/shared/toast'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import { formatDayJa, sameYmd } from './inbox-model'
import { InboxHistoryButton } from '@/components/shared/inbox-list'
import { InboxMessage, InboxMessageActions, InboxMessageDay, InboxThreadLoading } from '@/components/shared/inbox-thread'
import { InboxComposer, InboxConversationPane, InboxMessages } from '@/components/templates/inbox-page'
import LinkedText from '@/components/shared/linked-text'
import StoreEmailFiles from './store-email-files'
import StoreEmailComposer from './store-email-composer'
import { editStoreEmailReply, removeStoreEmailReply, resendStoreEmailReply, useStoreEmailDraft } from './use-store-email-draft'
import { INBOX_READ_REFRESH_EVENT, UNANSWERED_REFRESH_EVENT } from '@/lib/events'

const REPLY_BLOCKED = {
  forward: '転送で受け取っているため、ここからは返信できません。',
  login_failed: 'お店のメールに入れなくなったため、いまは返信できません。',
  no_reply: 'このメールは、返信を受け付けていないアドレスから届いています。',
} as const

/** 店のメールの会話。返信も店の口だけを使い、共有メールの読み書き口へ戻さない。 */
export default function StoreEmailThread({ item, onRead, onBack }: { item: Pick<AccountEmailInboxItem, 'accountId' | 'connectionId' | 'threadId'> & Partial<AccountEmailInboxItem>; onRead: () => void; onBack: () => void }) {
  const { accountId, connectionId, threadId } = item
  const scope = JSON.stringify([accountId, connectionId, threadId])
  const [{ replies }] = useStoreEmailDraft(scope)
  const { value: detail, setValue: setDetail } = useListSnapshot<AccountEmailThreadDetail | null>(scope, null)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const [busy, setBusy] = useState(false)
  const stepUp = useStepUpGate()
  const downloadLock = useRef(false)
  const statusLock = useRef(false)
  const saveErrors = useSaveFormErrors()
  const seq = useRef(0)
  const extraHistoryRef = useRef(false)
  const markedReadKeyRef = useRef<string | null>(null)
  const seenVersionRef = useRef<{ scope: string; at: string | null; revision: number | null }>({ scope: '', at: null, revision: null })
  const scopeRef = useRef(scope); scopeRef.current = scope
  const role = useStaffRole()
  const impersonating = useOpsStatusVisible()
  const canWrite = !impersonating && canEditFeature('/chats', role)
  const attachmentLockedReason = role === null ? undefined : impersonating ? PERMISSION_LOCK_REASON.impersonation : permissionLockReason(role, canWrite)
  const onReadRef = useRef(onRead); onReadRef.current = onRead
  const load = useCallback(async (before?: string | null) => {
    const request = ++seq.current
    setError(''); setBusy(true)
    try {
      invalidateApiReads(`/api/account-email/${encodeURIComponent(accountId)}/threads/${encodeURIComponent(threadId)}`)
      const result = await withRequestTimeout(api.accountEmail.thread(accountId, threadId, before ? { before } : undefined))
      if (scopeRef.current !== scope || seq.current !== request) return
      if (!result.success) throw new Error('Thread failed')
      const next = result.data
      if (!next || next.accountId !== accountId || next.connectionId !== connectionId || next.channel !== 'email' || typeof next.canReply !== 'boolean' || next.thread.id !== threadId) { setDetail(null); throw new Error('Invalid thread scope') }
      if (before) extraHistoryRef.current = true
      setDetail(previous => {
        if (!previous) return next
        const keepOlderCursor = !before && extraHistoryRef.current
        const merged = before ? [...next.messages, ...previous.messages] : [...previous.messages, ...next.messages]
        const messages = Array.from(new Map(merged.map(message => [message.id, message])).values())
          .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
        return {
          ...previous,
          ...next,
          messages,
          hasMoreOlder: keepOlderCursor ? previous.hasMoreOlder : next.hasMoreOlder,
          oldestCursor: keepOlderCursor ? previous.oldestCursor : next.oldestCursor,
        }
      })
    } catch (error) {
      if (scopeRef.current === scope && seq.current === request) { if (error instanceof ApiError && [403, 404, 410].includes(error.status)) setDetail(null); setError('メールの会話を読み込めませんでした。') }
    } finally {
      if (scopeRef.current === scope && seq.current === request) setBusy(false)
    }
  }, [accountId, connectionId, threadId, scope, setDetail])
  useEffect(() => {
    extraHistoryRef.current = false
    markedReadKeyRef.current = null
    setReadError('')
    void load()
    return () => { seq.current++ }
  }, [load])
  const itemLastMessageAt = item.lastMessageAt ?? item.lastIncomingAt ?? null
  const itemRevision = typeof item.revision === 'number' ? item.revision : null
  const loadedLastMessageAt = detail?.messages[detail.messages.length - 1]?.created_at ?? null
  const loadedRevision = detail?.thread.revision ?? null
  useEffect(() => {
    const seen = seenVersionRef.current
    if (seen.scope !== scope) {
      seenVersionRef.current = { scope, at: itemLastMessageAt, revision: itemRevision }
      return
    }
    const baselineAt = seen.at ?? loadedLastMessageAt
    const baselineRevision = seen.revision ?? loadedRevision
    const parsedNextAt = itemLastMessageAt ? Date.parse(itemLastMessageAt) : NaN
    const parsedBaselineAt = baselineAt ? Date.parse(baselineAt) : NaN
    const atAdvanced = itemLastMessageAt !== null && baselineAt !== null && (
      Number.isFinite(parsedNextAt) && Number.isFinite(parsedBaselineAt)
        ? parsedNextAt > parsedBaselineAt
        : itemLastMessageAt > baselineAt
    )
    const revisionAdvanced = itemRevision !== null && baselineRevision !== null && itemRevision > baselineRevision
    if (seen.at === null && baselineAt !== null) seen.at = baselineAt
    if (seen.revision === null && baselineRevision !== null) seen.revision = baselineRevision
    if (!atAdvanced && !revisionAdvanced) return
    seenVersionRef.current = {
      scope,
      at: atAdvanced ? itemLastMessageAt : seen.at,
      revision: revisionAdvanced ? itemRevision : seen.revision,
    }
    void load()
  }, [scope, itemLastMessageAt, itemRevision, loadedLastMessageAt, loadedRevision, load])
  const shown = detail?.messages
  /** 会話の本文にまだ入っていない、いま送った返信。 */
  const waiting = shown ? replies.filter((reply) => !shown.some((message) => message.id === reply.messageId)) : []
  /** 長い会話でも、いま送った返信が見える所まで動かす。 */
  const end = useRef<HTMLSpanElement>(null)
  const waitingState = waiting.map((reply) => reply.status).join()
  useEffect(() => { if (waitingState) end.current?.scrollIntoView?.({ block: 'nearest' }) }, [waitingState])
  const sentButNotShown = waiting.find((reply) => reply.status === 'sent')?.requestId ?? null
  useEffect(() => {
    if (!sentButNotShown) return
    void load()
    onReadRef.current()
  }, [sentButNotShown, load])
  useEffect(() => {
    for (const reply of replies) if (shown?.some((message) => message.id === reply.messageId)) removeStoreEmailReply(scope, reply.requestId)
  }, [replies, shown, scope])
  const latestMessageId = detail ? (detail.messages[detail.messages.length - 1]?.id ?? `thread:${detail.thread.revision}`) : null
  const readTargetKey = detail && latestMessageId ? `${scope}\u001f${latestMessageId}` : null
  const markRead = useCallback(async (targetKey: string | null = readTargetKey) => {
    if (!targetKey) return
    markedReadKeyRef.current = targetKey
    setReadError('')
    try {
      const result = await withRequestTimeout(api.accountEmail.markRead(accountId, threadId))
      if (scopeRef.current !== scope) return
      if (!result.success) throw new Error('Read failed')
      onReadRef.current()
      window.dispatchEvent(new Event(INBOX_READ_REFRESH_EVENT))
    } catch {
      if (scopeRef.current === scope) {
        if (markedReadKeyRef.current === targetKey) markedReadKeyRef.current = null
        setReadError('既読を保存できませんでした。もう一度お試しください。')
      }
    }
  }, [accountId, threadId, scope, readTargetKey])
  useEffect(() => {
    if (!readTargetKey || !canWrite || markedReadKeyRef.current === readTargetKey) return
    void markRead(readTargetKey)
  }, [readTargetKey, canWrite, markRead])
  const download = async (id: string, filename: string) => {
    if (downloadLock.current || !canWrite || readPermissionSessionSnapshot()?.impersonation) return
    downloadLock.current = true
    try {
      try { await api.accountEmail.downloadAttachment(accountId, id, filename, { ownStepUp: true }) }
      catch (error) {
        if (!isStepUpRequired(error) || scopeRef.current !== scope) throw error
        const token = await stepUp.gate('data.export', 'メールの添付を保存する')
        if (!token || scopeRef.current !== scope || readPermissionSessionSnapshot()?.impersonation) return
        await api.accountEmail.downloadAttachment(accountId, id, filename, { stepUpToken: token })
      }
    } finally { downloadLock.current = false }
  }
  const changeStatus = async (next: AccountEmailThreadDetail['thread']['status']) => {
    if (!detail || !canWrite || statusLock.current || next === detail.thread.status) return
    statusLock.current = true
    const before = detail
    setDetail({ ...before, thread: { ...before.thread, status: next } })
    try {
      const result = await withRequestTimeout(api.accountEmail.updateStatus(accountId, threadId, next, before.thread.revision))
      if (!result.success) throw new Error('not saved')
      if (scopeRef.current !== scope) return
      setDetail((now) => now ? { ...now, thread: { ...now.thread, ...result.data } } : now)
      notifyToast(`「${SUPPORT_STATUS_LABELS[next]}」に変えました。`, { tone: 'success' })
      onReadRef.current()
      window.dispatchEvent(new Event(UNANSWERED_REFRESH_EVENT))
    } catch (cause) {
      if (scopeRef.current !== scope) return
      setDetail((now) => now ? { ...now, thread: { ...now.thread, status: before.thread.status } } : now)
      const fieldFailure = saveErrors.capture(cause)
      if (!fieldFailure) notifyToast(japaneseDetailOf(cause) || '対応状況を変えられませんでした。もう一度お試しください。', { tone: 'error' })
      void load()
    } finally { statusLock.current = false }
  }
  const cancelStepUp = stepUp.cancel
  useEffect(() => { if (impersonating) cancelStepUp(); return () => cancelStepUp() }, [scope, impersonating, cancelStepUp])
  return <SaveErrorScope errors={saveErrors}><InboxConversationPane selected data-inbox-channel="email">
    <ConversationHead name={detail?.thread.customer_name || item.customerName || 'メールの相手'} sub={`店のメール・${detail?.thread.subject || item.subject || ''}`} subTitle={`${detail?.thread.customer_email || item.customerIdentifier || ''}・${detail?.thread.subject || item.subject || ''}`} onBack={onBack} status={detail && canWrite ? { value: detail.thread.status, onChange: (next) => void changeStatus(next) } : undefined} extra={detail && !canWrite ? <StatusBadge tone={SUPPORT_STATUS_TONES[detail.thread.status]}>{SUPPORT_STATUS_LABELS[detail.thread.status]}</StatusBadge> : undefined} />
    {error ? <Notice tone="danger" message={error} action={<Button variant="text" size="inline" busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => load()}>もう一度読み込む</Button>} /> : null}
    {readError ? <Notice tone="warn" message={readError} action={<Button variant="text" size="inline" busyLabel="保存しています…" widthReserve="idle" onClick={() => markRead()}>既読を保存する</Button>} /> : null}
    <InboxMessages>
      {detail?.hasMoreOlder && detail.oldestCursor ? <InboxHistoryButton context="thread" busy={busy} onClick={() => void load(detail.oldestCursor)}>前のメールを読み込む</InboxHistoryButton> : null}
      <InboxThreadLoading loading={!detail && !error}>{detail?.messages.map((message, index, messages) => <Fragment key={message.id}>
        {index === 0 || !sameYmd(messages[index - 1].created_at, message.created_at) ? <InboxMessageDay first={index === 0}>{formatDayJa(message.created_at)}</InboxMessageDay> : null}
        <InboxMessage outgoing={message.direction === 'outgoing'} last={index === messages.length - 1 && !waiting.length} time={formatTime(message.created_at)} senderName={message.direction === 'outgoing' ? message.sent_by_staff_name || '担当者' : undefined} sendStatus={message.direction === 'outgoing' ? message.send_status ?? 'sent' : undefined}><LinkedText text={message.body_text} />
          {message.attachments?.length ? <StoreEmailFiles accountId={accountId} files={message.attachments} disabled={role === null} lockedReason={attachmentLockedReason} onDownload={download} canConnect={canManageRole(role) && !impersonating} /> : null}
        </InboxMessage>
      </Fragment>)}
      {waiting.map((reply, index) => <Fragment key={reply.requestId}>
        {index === 0 && !sameYmd(shown?.[shown.length - 1]?.created_at ?? '', reply.at) ? <InboxMessageDay first={false}>{formatDayJa(reply.at)}</InboxMessageDay> : null}
        <InboxMessage outgoing last={index === waiting.length - 1} time={formatTime(reply.at)} senderName="自分" sendStatus={reply.status}>{reply.text}
          {reply.status === 'failed' ? <InboxMessageActions>
            <Button variant="text" size="inline" onClick={() => resendStoreEmailReply({ scope, accountId, threadId }, reply)}>もう一度送る</Button>
            {!reply.uncertain ? <Button variant="text" size="inline" onClick={() => editStoreEmailReply(scope, reply)}>文を直す</Button> : null}
          </InboxMessageActions> : null}
        </InboxMessage>
      </Fragment>)}</InboxThreadLoading>
      <span ref={end} />
    </InboxMessages>
    {detail?.canReply && detail.reply
      ? <StoreEmailComposer key={scope} accountId={accountId} threadId={threadId} scope={scope} customerName={detail.thread.customer_name} reply={detail.reply} lockedReason={attachmentLockedReason} />
      : detail ? <InboxComposer><Notice tone={detail.replyBlocked === 'login_failed' ? 'warn' : 'info'} message={REPLY_BLOCKED[detail.replyBlocked ?? 'forward']} action={canManageRole(role) && !impersonating && detail.replyBlocked !== 'no_reply' ? <Button size="compact" href="/settings/connections?open=mail">{detail.replyBlocked === 'login_failed' ? 'つなぎ直す' : '返信もできるようにする'}</Button> : undefined} /></InboxComposer> : null}
    {stepUp.prompt}
  </InboxConversationPane></SaveErrorScope>
}
