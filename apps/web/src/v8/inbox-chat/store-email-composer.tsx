'use client'
import { useEffect, useRef, useState } from 'react'
import { FileText } from 'lucide-react'
import TemplatePicker from '@/components/chats/template-picker'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import { InboxComposerActions, InboxComposerBottom, InboxComposerTools, InboxDraftArea, InboxDraftCount, InboxInputBox, InboxToolButton } from '@/components/shared/inbox-composer'
import Notice from '@/components/shared/notice'
import { InboxComposer } from '@/components/templates/inbox-page'
import { ApiError, api } from '@/lib/api'
import { withRequestTimeout } from '@/lib/request-timeout'
import { useUnsavedDraft } from './use-email-draft'

export const STORE_EMAIL_REPLY_MAX_LENGTH = 10_000
/** サーバーが受け付けていないと分かる失敗。これ以外は、届いたかもしれないので押し直しを同じ印で送る。 */
const refused = (error: unknown): boolean => error instanceof ApiError && error.status >= 400 && error.status < 500

/** お店のメールの返信欄。押し直しても同じ印で送り、お客さまに2通届かないようにする。 */
export default function StoreEmailComposer({ accountId, threadId, scope, reply, lockedReason, onSent }: {
  accountId: string; threadId: string; /** 会話の目印。書きかけは会話ごとに分ける。 */ scope: string
  reply: { fromName: string; replyTo: string | null }; lockedReason?: string; onSent: () => void
}) {
  const [text, setText] = useUnsavedDraft(scope)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [picking, setPicking] = useState(false)
  const attempt = useRef<{ text: string; requestId: string } | null>(null)
  const live = useRef(scope)
  live.current = scope
  useEffect(() => { setError(''); setPicking(false); attempt.current = null }, [scope])

  const send = async () => {
    const body = text.trim()
    if (!body || sending || lockedReason) return
    if (attempt.current?.text !== body) attempt.current = { text: body, requestId: crypto.randomUUID() }
    setSending(true)
    setError('')
    try {
      const result = await withRequestTimeout(api.accountEmail.reply(accountId, threadId, attempt.current))
      if (!result.success) throw new Error('reply_failed')
      if (live.current !== scope) return
      attempt.current = null
      setText('')
      onSent()
    } catch (failure) {
      if (live.current !== scope) return
      if (refused(failure)) attempt.current = null
      setError(describeApiFailure(failure, '返信の送信'))
    } finally { if (live.current === scope) setSending(false) }
  }

  return (
    <InboxComposer>
      {error ? <Notice tone="danger" role="alert" message={error} /> : null}
      <InboxComposerTools>
        <InboxToolButton type="button" disabled={sending} lockedReason={lockedReason} onClick={() => setPicking(true)}><FileText size={16} aria-hidden="true" />テンプレートを選択</InboxToolButton>
      </InboxComposerTools>
      <InboxInputBox>
        <InboxDraftArea aria-label="メールの返信を入力" placeholder="メールの返信を入力" value={text} disabled={Boolean(lockedReason) || sending} maxLength={STORE_EMAIL_REPLY_MAX_LENGTH} onChange={(event) => setText(event.target.value)} />
        <InboxComposerBottom>
          <InboxDraftCount title={reply.replyTo ? `お客さまの返事は ${reply.replyTo} に届き、ここにも入ります` : undefined}>{`差出人 ${reply.fromName}`}</InboxDraftCount>
          <InboxComposerActions>
            <Button variant="primary" disabled={!text.trim()} lockedReason={lockedReason} busy={sending} busyLabel="送信中…" onClick={() => void send()}>メールを送る</Button>
          </InboxComposerActions>
        </InboxComposerBottom>
      </InboxInputBox>
      <TemplatePicker channel="email" open={picking} onClose={() => setPicking(false)} onPick={(content) => { setText(text ? `${text}\n${content}` : content); setPicking(false) }} />
    </InboxComposer>
  )
}
