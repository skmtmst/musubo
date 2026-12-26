'use client'
import { useState } from 'react'
import { FileText } from 'lucide-react'
import type { AccountEmailReplyTarget } from '@line-crm/shared'
import TemplatePicker from '@/components/chats/template-picker'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import { InboxComposerActions, InboxComposerBottom, InboxComposerTools, InboxDraftArea, InboxDraftCount, InboxInputBox, InboxToolButton } from '@/components/shared/inbox-composer'
import Notice from '@/components/shared/notice'
import { InboxComposer } from '@/components/templates/inbox-page'
import { ApiError, api } from '@/lib/api'
import { withRequestTimeout } from '@/lib/request-timeout'
import { useStoreEmailDraft } from './use-store-email-draft'

export const STORE_EMAIL_REPLY_MAX_LENGTH = 10_000
const FAILURES: Record<string, string> = {
  DAILY_LIMIT: '今日はこのお店から200通送りました。明日からまた送れます。',
  SENDING: 'まだ送っています。1分ほど待ってから、もう一度押してください。同じ返信は2通送られません。',
}
/** サーバーが受け付けていないと分かる失敗。これ以外は届いたかもしれないので、同じ印のまま押し直してもらう。 */
const refused = (error: unknown): boolean => error instanceof ApiError && error.status >= 400 && error.status < 500 && error.code !== 'SENDING'

/** テンプレートの名前の印を、このお客さまの名前に置き換える。 */
export function fillCustomerName(text: string, name: string | null): string {
  return text.replace(/\{\{\s*name\s*\}\}/g, name?.trim() || 'お客さま')
}

/** お店のメールの返信欄。 */
export default function StoreEmailComposer({ accountId, threadId, scope, customerName, reply, lockedReason, onSent }: {
  accountId: string; threadId: string; /** 会話の目印。書きかけは会話ごとに分ける。 */ scope: string
  customerName: string | null; reply: AccountEmailReplyTarget; lockedReason?: string; onSent: () => void
}) {
  const [{ text, sending, error, attempt }, change] = useStoreEmailDraft(scope)
  const [picking, setPicking] = useState(false)
  const leftover = /\{\{[^{}]*\}\}/.exec(text)?.[0]

  const send = async () => {
    const body = text.trim()
    if (!body || sending || lockedReason) return
    if (leftover) { change({ error: `「${leftover}」が残っています。書き換えてから送ってください。` }); return }
    const next = attempt?.text === body ? attempt : { text: body, requestId: crypto.randomUUID() }
    change({ sending: true, error: '', attempt: next })
    try {
      const result = await withRequestTimeout(api.accountEmail.reply(accountId, threadId, next))
      if (!result.success) throw new Error('reply_failed')
      change({ text: '', sending: false, attempt: null })
      onSent()
    } catch (failure) {
      change({ sending: false, error: (failure instanceof ApiError && FAILURES[failure.code ?? '']) || describeApiFailure(failure, '返信の送信'), ...(refused(failure) ? { attempt: null } : {}) })
    }
  }

  return (
    <InboxComposer>
      {reply.differsFromSender ? <Notice tone="warn" compact message={`差出人とは別のアドレス（${reply.recipientEmail}）に返信します。心当たりのないメールの時は、返信しないでください。`} /> : null}
      {error ? <Notice tone={error === FAILURES.SENDING ? 'warn' : 'danger'} role="alert" message={error} /> : null}
      <InboxComposerTools>
        <InboxToolButton type="button" disabled={sending} lockedReason={lockedReason} onClick={() => setPicking(true)}><FileText size={16} aria-hidden="true" />テンプレートを選択</InboxToolButton>
      </InboxComposerTools>
      <InboxInputBox>
        <InboxDraftArea aria-label="メールの返信を入力" placeholder="メールの返信を入力" value={text} disabled={Boolean(lockedReason) || sending} maxLength={STORE_EMAIL_REPLY_MAX_LENGTH} onChange={(event) => change({ text: event.target.value, error: '' })} />
        <InboxComposerBottom>
          <InboxDraftCount title={`宛先 ${reply.recipientEmail}\n差出人 ${reply.senderEmail}（${reply.fromName}）`}>宛先 {reply.recipientEmail}<br />差出人 {reply.senderEmail}</InboxDraftCount>
          <InboxComposerActions>
            <Button variant="primary" disabled={!text.trim()} lockedReason={lockedReason} busy={sending} busyLabel="送信中…" onClick={() => void send()}>メールを送る</Button>
          </InboxComposerActions>
        </InboxComposerBottom>
      </InboxInputBox>
      <TemplatePicker channel="email" open={picking} onClose={() => setPicking(false)} onPick={(content) => { const filled = fillCustomerName(content, customerName); change({ text: text ? `${text}\n${filled}` : filled, error: '' }); setPicking(false) }} />
    </InboxComposer>
  )
}
