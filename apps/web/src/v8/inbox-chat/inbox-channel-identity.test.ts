import { expect, it } from 'vitest'
import type { ChatListItem } from '@/lib/api'
import { inboxChatKey, inboxPageCursor } from './inbox-channel-identity'
it('同じIDでもLINE/IG/メールの会話と接続を混ぜない', () => {
  const common = { id: 'same', friendId: 'sender', lineAccountId: 'store' } as ChatListItem
  const keys = [inboxChatKey(common), inboxChatKey({ ...common, channel: 'instagram', instagramId: 'business' }), inboxChatKey({ ...common, channel: 'email', connectionId: 'connection', threadId: 'thread' })]
  expect(new Set(keys).size).toBe(3)
  expect(inboxChatKey({ ...common, channel: 'email', connectionId: 'new', threadId: 'thread' })).not.toBe(keys[2])
})
it('サーバーの共通カーソルを使い、最終ページのnullと旧APIを分ける', () => {
  expect(inboxPageCursor({ nextCursor: { beforeAt: 'at', beforeId: 'id', beforeUnread: 1 } })).toEqual({ at: 'at', id: 'id', unread: 1 })
  expect(inboxPageCursor({ nextCursor: null })).toBeNull()
  expect(inboxPageCursor({ data: [] })).toBeUndefined()
  expect(() => inboxPageCursor({ nextCursor: { beforeId: 'bad' } })).toThrow()
})
