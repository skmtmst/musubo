import { expect, it } from 'vitest'
import type { ChatListItem } from '@/lib/api'
import { acceptsInboxChat } from './inbox-channel-scope'
const mail = { id: 'same', channel: 'email', lineAccountId: 'A', emailSource: 'account', connectionId: 'generation', threadId: 'thread', canReply: false } as ChatListItem
it('別店・未確認・解除・旧世代・共有メールを一覧から除き、返信できる店のメールは出す', () => {
  expect(acceptsInboxChat(mail, 'A', 'all', true, 'generation')).toBe(true)
  expect(acceptsInboxChat({ ...mail, canReply: true } as ChatListItem, 'A', 'all', true, 'generation')).toBe(true)
  for (const [row, account, enabled, generation] of [
    [mail, 'B', true, 'generation'], [mail, 'A', false, 'generation'], [mail, 'A', true, null],
    [mail, 'A', true, 'new-generation'], [{ ...mail, emailSource: 'shared' }, 'A', true, 'generation'],
  ] as const) expect(acceptsInboxChat(row as ChatListItem, account, 'all', enabled, generation)).toBe(false)
})
it('Instagramは店と接続と相手を確認し、単独タブへLINEを混ぜない', () => {
  const ig = { ...mail, channel: 'instagram', instagramId: 'business', friendId: 'sender' } as ChatListItem
  expect(acceptsInboxChat(ig, 'A', 'instagram', false)).toBe(true)
  expect(acceptsInboxChat(ig, 'B', 'instagram', false)).toBe(false)
  expect(acceptsInboxChat({ ...ig, instagramId: undefined }, 'A', 'instagram', false)).toBe(false)
  expect(acceptsInboxChat({ ...ig, channel: 'line' }, 'A', 'instagram', false)).toBe(false)
})
