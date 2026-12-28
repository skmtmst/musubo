import { expect, it } from 'vitest'
import type { ChatListItem } from '@/lib/api'
import { accountEmailChatTarget } from './account-email-chat-target'
it('店メールの明示された店・世代・会話を専用口へ渡す', () => {
  const row = { id: 'opaque', channel: 'email', emailSource: 'account', lineAccountId: 'store', connectionId: 'connection', threadId: 'thread', canReply: false, friendName: '相手', status: 'unread', revision: 1 } as ChatListItem
  expect(accountEmailChatTarget(row)).toMatchObject({ accountId: 'store', connectionId: 'connection', threadId: 'thread', canReply: false })
  expect(accountEmailChatTarget({ ...row, canReply: true })).toMatchObject({ threadId: 'thread', canReply: true })
  expect(accountEmailChatTarget({ ...row, connectionId: undefined })).toBeNull()
  expect(accountEmailChatTarget({ ...row, emailSource: undefined })).toBeNull()
})
