'use client'
import { useEffect, useRef } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import type { InstagramInboxConversation } from '@line-crm/shared'
import type { ChatListItem } from '@/lib/api'
import { useListSnapshot } from '@/lib/use-list-snapshot'
import { instagramChatTarget } from './instagram-chat-target'
import { instagramConversationKey } from './use-instagram-inbox'

/** 混在一覧の選択を店・IG接続・相手に結び、URLの戻る/進むも同じ組から復元する。 */
export function useInstagramSelection(accountId: string | null, rows: ChatListItem[], hasOtherSelection: boolean, onSelect: () => void, onError: (message: string) => void) {
  const params = useSearchParams(), router = useRouter()
  const { value: chosen, setValue } = useListSnapshot<InstagramInboxConversation | null>(accountId ?? '', null)
  const sender = params.get('igSender'), business = params.get('igAccount')
  const requestedKey = JSON.stringify([sender, business])
  const previousRequest = useRef(requestedKey), previousAccount = useRef(accountId)
  const target = sender && business ? rows.find(row => row.channel === 'instagram' && row.lineAccountId === accountId && row.friendId === sender && row.instagramId === business) : null
  const live = chosen ? rows.find(row => row.channel === 'instagram' && row.lineAccountId === chosen.lineAccountId && row.friendId === chosen.friendId && row.instagramId === chosen.instagramId) : null
  const urlTarget: InstagramInboxConversation | null = accountId && sender && business ? {
    id: '', channel: 'instagram', lineAccountId: accountId, instagramId: business, instagramUsername: null,
    friendId: sender, friendName: 'Instagramユーザー', friendPictureUrl: null, lastMessageContent: '', lastMessageAt: '', lastMessageDirection: 'incoming', isUnread: false,
  } : null
  const visible = hasOtherSelection || params.get('friend') || params.get('friendId') || params.get('thread') ? null : (live ? instagramChatTarget(live) : null) ?? chosen ?? (target ? instagramChatTarget(target) : urlTarget)
  const clear = () => {
    setValue(null)
    if (!params.has('igSender') && !params.has('igAccount')) return
    const query = new URLSearchParams(params.toString()); query.delete('igSender'); query.delete('igAccount')
    router.replace(`/chats?${query}`)
  }
  useEffect(() => {
    if (previousRequest.current === requestedKey) return
    previousRequest.current = requestedKey
    setValue(null)
  }, [requestedKey, setValue])
  useEffect(() => {
    const previous = previousAccount.current; previousAccount.current = accountId
    if (previous && previous !== accountId) {
      setValue(null)
      if (params.has('igSender') || params.has('igAccount')) {
        const query = new URLSearchParams(params.toString())
        query.delete('igSender'); query.delete('igAccount')
        router.replace(`/chats?${query}`)
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 店変更だけでURLを整理し、初回null→確定では深掘りを保つ
  }, [accountId])
  return { visible, key: visible ? instagramConversationKey(visible) : null, clear,
    select: (row: ChatListItem) => {
      const next = instagramChatTarget(row)
      if (!next || next.lineAccountId !== accountId) { onError('Instagram の会話を確認できませんでした。一覧を読み直してください。'); return }
      previousRequest.current = JSON.stringify([next.friendId, next.instagramId])
      onSelect(); setValue(next)
      const query = new URLSearchParams(params.toString())
      for (const field of ['friend', 'friendId', 'thread', 'source']) query.delete(field)
      query.set('igSender', next.friendId); query.set('igAccount', next.instagramId)
      router.replace(`/chats?${query}`)
    },
  }
}
