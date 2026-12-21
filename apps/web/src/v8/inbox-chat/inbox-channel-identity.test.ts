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

it.each(['0', '1'] as const)('APIの文字列の未読カーソル%sを次のページへ渡せる', beforeUnread => {
  expect(inboxPageCursor({ nextCursor: { beforeAt: 'at', beforeId: 'id', beforeUnread } }))
    .toEqual({ at: 'at', id: 'id', unread: Number(beforeUnread) })
})
it('新しい順のAPIは未読の境界なしで次のページへ進める', () => {
  expect(inboxPageCursor({ nextCursor: { beforeAt: 'at', beforeId: 'id' } }))
    .toEqual({ at: 'at', id: 'id' })
  expect(() => inboxPageCursor({ nextCursor: { beforeAt: 'at', beforeId: 'id', beforeUnread: '2' } })).toThrow()
})

it('未読優先のAPIで未読の境界が欠けた場合は次ページを推測しない', () => {
  expect(() => inboxPageCursor({ nextCursor: { beforeAt: 'at', beforeId: 'id' } }, true)).toThrow()
})
