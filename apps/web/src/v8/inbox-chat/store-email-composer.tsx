'use client'
import { useState } from 'react'
import { FileText } from 'lucide-react'
import type { AccountEmailReplyTarget } from '@line-crm/shared'
import TemplatePicker from '@/components/chats/template-picker'
import Button from '@/components/shared/button'
import { InboxComposerActions, InboxComposerBottom, InboxComposerTools, InboxDraftArea, InboxDraftCount, InboxInputBox, InboxToolButton } from '@/components/shared/inbox-composer'
import Notice from '@/components/shared/notice'
import { InboxComposer } from '@/components/templates/inbox-page'
import { sendStoreEmailReply, useStoreEmailDraft } from './use-store-email-draft'

export const STORE_EMAIL_REPLY_MAX_LENGTH = 10_000

/** テンプレートの名前の印を、このお客さまの名前に置き換える。 */
export function fillCustomerName(text: string, name: string | null): string {
  return text.replace(/\{\{\s*name\s*\}\}/g, name?.trim() || 'お客さま')
}

/** お店のメールの返信欄。 */
export default function StoreEmailComposer({ accountId, threadId, scope, customerName, reply, lockedReason }: {
  accountId: string; threadId: string; /** 会話の目印。書きかけは会話ごとに分ける。 */ scope: string
  customerName: string | null; reply: AccountEmailReplyTarget; lockedReason?: string
}) {
  const [{ text, error }, change] = useStoreEmailDraft(scope)
  const [picking, setPicking] = useState(false)
  const leftover = /\{\{[^{}]*\}\}/.exec(text)?.[0]

  const send = () => {
    const body = text.trim()
    if (!body || lockedReason) return
    if (leftover) { change({ error: `「${leftover}」が残っています。書き換えてから送ってください。` }); return }
    sendStoreEmailReply({ scope, accountId, threadId }, body)
  }

  return (
    <InboxComposer>
      {reply.differsFromSender ? <Notice tone="warn" compact message={`差出人とは別のアドレス（${reply.recipientEmail}）に返信します。心当たりのないメールの時は、返信しないでください。`} /> : null}
      {error ? <Notice tone="danger" role="alert" message={error} /> : null}
      <InboxComposerTools>
        <InboxToolButton type="button" lockedReason={lockedReason} onClick={() => setPicking(true)}><FileText size={16} aria-hidden="true" />テンプレートを選択</InboxToolButton>
      </InboxComposerTools>
      <InboxInputBox>
        <InboxDraftArea aria-label="メールの返信を入力" placeholder="メールの返信を入力" value={text} disabled={Boolean(lockedReason)} maxLength={STORE_EMAIL_REPLY_MAX_LENGTH} onChange={(event) => change({ text: event.target.value, error: '' })} />
        <InboxComposerBottom>
          <InboxDraftCount title={`宛先 ${reply.recipientEmail}\n差出人 ${reply.senderEmail}（${reply.fromName}）`}>宛先 {reply.recipientEmail}<br />差出人 {reply.senderEmail}</InboxDraftCount>
          <InboxComposerActions>
            <Button variant="primary" disabled={!text.trim()} lockedReason={lockedReason} onClick={send}>メールを送る</Button>
          </InboxComposerActions>
        </InboxComposerBottom>
      </InboxInputBox>
      <TemplatePicker channel="email" open={picking} onClose={() => setPicking(false)} onPick={(content) => { const filled = fillCustomerName(content, customerName); change({ text: text ? `${text}\n${filled}` : filled, error: '' }); setPicking(false) }} />
    </InboxComposer>
  )
}
