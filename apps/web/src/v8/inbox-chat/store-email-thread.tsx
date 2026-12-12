'use client'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import type { AccountEmailInboxItem, AccountEmailThreadDetail } from '@line-crm/shared'
import { isStepUpRequired, useStepUpGate } from '@/components/step-up-prompt'
import { PERMISSION_LOCK_REASON, permissionLockReason } from '@/components/shared/permission-lock'
import { readPermissionSessionSnapshot } from '@/lib/session-snapshot'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { ApiError, api } from '@/lib/api'
import { useListSnapshot } from '@/lib/use-list-snapshot'
import { withRequestTimeout } from '@/lib/request-timeout'
import { useOpsStatusVisible } from '@/lib/ops-status-access'
import { useStaffRole } from '@/lib/staff-role'
import { canEditFeature } from '@/lib/staff-capability'
import { formatTime } from '@/lib/format'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import ConversationHead from '@/components/shared/inbox-conversation-head'
import StatusBadge from '@/components/shared/status-badge'
import { SUPPORT_STATUS_LABELS, SUPPORT_STATUS_TONES } from '@/components/shared/status-pill'
import { formatDayJa, sameYmd } from './inbox-model'
import { InboxHistoryButton } from '@/components/shared/inbox-list'
import { InboxMessage, InboxMessageDay, InboxThreadLoading } from '@/components/shared/inbox-thread'
import { InboxComposer, InboxConversationPane, InboxMessages } from '@/components/templates/inbox-page'
import { ACCOUNT_EMAIL_RECEIVE_ONLY_NOTE } from '@/lib/status-labels'
import { INBOX_READ_REFRESH_EVENT } from '@/lib/events'

/** 店のメールは受信専用。共有メールの読み書き口へ戻さない。 */
export default function StoreEmailThread({ item, onRead, onBack }: { item: Pick<AccountEmailInboxItem, 'accountId' | 'connectionId' | 'threadId'> & Partial<AccountEmailInboxItem>; onRead: () => void; onBack: () => void }) {
  const { accountId, connectionId, threadId } = item
  const scope = JSON.stringify([accountId, connectionId, threadId])
  const { value: detail, setValue: setDetail } = useListSnapshot<AccountEmailThreadDetail | null>(scope, null)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [downloadError, setDownloadError] = useState('')
  const stepUp = useStepUpGate()
  const downloadLock = useRef(false)
  const seq = useRef(0)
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
      if (!next || next.accountId !== accountId || next.connectionId !== connectionId || next.channel !== 'email' || next.canReply !== false || next.thread.id !== threadId) { setDetail(null); throw new Error('Invalid thread scope') }
      setDetail(previous => !before || !previous ? next : { ...previous, ...next, messages: Array.from(new Map([...next.messages, ...previous.messages].map(message => [message.id, message])).values()).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)) })
    } catch (error) {
      if (scopeRef.current === scope && seq.current === request) { if (!before || error instanceof ApiError && [403, 404, 410].includes(error.status)) setDetail(null); setError('メールの会話を読み込めませんでした。') }
    } finally {
      if (scopeRef.current === scope && seq.current === request) setBusy(false)
    }
  }, [accountId, connectionId, threadId, scope, setDetail])
  useEffect(() => { void load(); return () => { seq.current++ } }, [load])
  const markRead = useCallback(async () => {
    setReadError('')
    try {
      const result = await withRequestTimeout(api.accountEmail.markRead(accountId, threadId))
      if (scopeRef.current !== scope) return
      if (!result.success) throw new Error('Read failed')
      onReadRef.current()
      window.dispatchEvent(new Event(INBOX_READ_REFRESH_EVENT))
    } catch { if (scopeRef.current === scope) setReadError('既読を保存できませんでした。もう一度お試しください。') }
  }, [accountId, threadId, scope])
  useEffect(() => { if (detail && canWrite) void markRead() }, [Boolean(detail), canWrite, markRead]) // eslint-disable-line react-hooks/exhaustive-deps -- 本文を初めて開いた後だけ既読を保存する
  const download = async (id: string, filename: string) => {
    if (downloadLock.current || !canWrite || readPermissionSessionSnapshot()?.impersonation) return
    downloadLock.current = true
    setDownloadError('')
    try {
      try { await api.accountEmail.downloadAttachment(accountId, id, filename) }
      catch (error) {
        if (!isStepUpRequired(error) || scopeRef.current !== scope) throw error
        const token = await stepUp.gate('data.export', 'メールの添付を保存する')
        if (!token || scopeRef.current !== scope || readPermissionSessionSnapshot()?.impersonation) return
        await api.accountEmail.downloadAttachment(accountId, id, filename, { stepUpToken: token })
      }
    } catch (error) { if (scopeRef.current === scope) setDownloadError(describeApiFailure(error, '添付ファイルの保存')) }
    finally { downloadLock.current = false }
  }
  const cancelStepUp = stepUp.cancel
  useEffect(() => { if (impersonating) cancelStepUp(); return () => cancelStepUp() }, [scope, impersonating, cancelStepUp])
  return <InboxConversationPane selected data-inbox-channel="email">
    <ConversationHead name={detail?.thread.customer_name || item.customerName || 'メールの相手'} sub={`店のメール・${detail?.thread.subject || item.subject || ''}`} subTitle={`${detail?.thread.customer_email || item.customerIdentifier || ''}・${detail?.thread.subject || item.subject || ''}`} onBack={onBack} extra={detail ? <StatusBadge tone={SUPPORT_STATUS_TONES[detail.thread.status]}>{SUPPORT_STATUS_LABELS[detail.thread.status]}</StatusBadge> : undefined} />
    {error ? <Notice tone="danger" message={error} action={<Button variant="text" size="inline" onClick={() => void load()}>もう一度読み込む</Button>} /> : null}
    {readError ? <Notice tone="warn" message={readError} action={<Button variant="text" size="inline" onClick={() => void markRead()}>既読を保存する</Button>} /> : null}
    {downloadError ? <Notice tone="danger" message={downloadError} /> : null}
    <InboxMessages>
      {detail?.hasMoreOlder && detail.oldestCursor ? <InboxHistoryButton context="thread" busy={busy} onClick={() => void load(detail.oldestCursor)}>前のメールを読み込む</InboxHistoryButton> : null}
      <InboxThreadLoading loading={!detail && !error}>{detail?.messages.map((message, index, messages) => <Fragment key={message.id}>
        {index === 0 || !sameYmd(messages[index - 1].created_at, message.created_at) ? <InboxMessageDay first={index === 0}>{formatDayJa(message.created_at)}</InboxMessageDay> : null}
        <InboxMessage outgoing={false} last={index === messages.length - 1} time={formatTime(message.created_at)}>{message.body_text}
          {message.attachments?.map(file => <Button key={file.id} variant="text" disabled={role === null} lockedReason={attachmentLockedReason} onClick={() => void download(file.id, file.filename)}>{file.filename} を保存する</Button>)}
        </InboxMessage>
      </Fragment>)}</InboxThreadLoading>
    </InboxMessages>
    <InboxComposer><Notice tone="info" message={ACCOUNT_EMAIL_RECEIVE_ONLY_NOTE} /></InboxComposer>
    {stepUp.prompt}
  </InboxConversationPane>
}
