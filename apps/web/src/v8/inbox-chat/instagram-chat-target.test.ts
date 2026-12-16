import { expect, it } from 'vitest'
import { instagramChatTarget } from './instagram-chat-target'
import type { ChatListItem } from '@/lib/api'
it('IDの見た目がInstagramでも経路がLINEならInstagramとして開かない', () => {
  expect(instagramChatTarget({ id: 'ig:example', channel: 'line' } as ChatListItem)).toBeNull()
})
it('Instagramの接続と相手が明示された行だけを開き、名前とプロフィール写真URLを引き継ぐ', () => {
  const row = {
    id: 'opaque',
    channel: 'instagram',
    lineAccountId: 'store',
    instagramId: 'business',
    friendId: 'sender',
    friendName: '@sakura_pet',
    friendPictureUrl: 'https://cdn.example.test/sakura.jpg',
    isUnread: true,
  } as ChatListItem
  expect(instagramChatTarget(row)).toMatchObject({
    channel: 'instagram',
    lineAccountId: 'store',
    instagramId: 'business',
    friendId: 'sender',
    friendName: '@sakura_pet',
    friendPictureUrl: 'https://cdn.example.test/sakura.jpg',
  })
  expect(instagramChatTarget({ ...row, instagramId: undefined })).toBeNull()
  expect(instagramChatTarget({ ...row, lineAccountId: '' })).toBeNull()
})
