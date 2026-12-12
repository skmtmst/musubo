import { expect, it } from 'vitest'
import { instagramChatTarget } from './instagram-chat-target'
import type { ChatListItem } from '@/lib/api'
it('IDの見た目がInstagramでも経路がLINEならInstagramとして開かない', () => {
  expect(instagramChatTarget({ id: 'ig:example', channel: 'line' } as ChatListItem)).toBeNull()
})
it('Instagramの接続と相手が明示された行だけを開く', () => {
  const row = { id: 'opaque', channel: 'instagram', lineAccountId: 'store', instagramId: 'business', friendId: 'sender', friendName: '相手', isUnread: true } as ChatListItem
  expect(instagramChatTarget(row)).toMatchObject({ channel: 'instagram', lineAccountId: 'store', instagramId: 'business', friendId: 'sender' })
  expect(instagramChatTarget({ ...row, instagramId: undefined })).toBeNull()
  expect(instagramChatTarget({ ...row, lineAccountId: '' })).toBeNull()
})
