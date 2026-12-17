'use client'
import type { Dispatch, SetStateAction } from 'react';
import { api } from '@/lib/api';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { DEEP_LINK_NOTICE, buildInboxUrl, isSafeFriendIdForInbox } from './inbox-model';
type Options = {
  params: ReturnType<typeof useSearchParams>
  setSelectedChatId: Dispatch<SetStateAction<string | null>>
  setSelectedThreadId: Dispatch<SetStateAction<string | null>>
  accountsLoading: boolean
  emailConnectionLoading?: boolean
  emailInboxEnabled: boolean
  selectedAccountId: string | null
  router: ReturnType<typeof useRouter>
  channel: "all" | "email" | "line" | "instagram"
  savedViewParam: string
}

export function useInboxDeepLink({ params, setSelectedChatId, setSelectedThreadId, accountsLoading, emailConnectionLoading, emailInboxEnabled, selectedAccountId, router, channel, savedViewParam }: Options) {

  /**
   * URLで指定された会話が開けなかったときの案内。
   *
   * 不正・存在しない・別アカウント・選択中と違うアカウントのIDでも
   * 別人を開かず、空のまま理由と戻り先を出す。
   */
  const [deepLinkNotice, setDeepLinkNotice] = useState('')

  /** URL由来で開こうとしているID。手選びと区別するための目印。 */
  const deepLinkIdRef = useRef<string | null>(null)

  /**
   * URL指定の解決の世代。遅い友だち照会が、新しいURLやアカウント切替で
   * 始まった解決を上書きしないようにする。
   */
  const deepLinkRequestIdRef = useRef(0)

  // Deep-link from other pages. LINE is ?friend=<friendId> (?friendId= is
  // the old form kept for shared URLs), email is ?thread=<threadId>.
  // Selecting one side always clears the other so the center panel has
  // exactly one conversation to show. Re-runs on URL change so back/forward
  // and shared URLs keep the target; reload works because the target lives
  // in the URL. Manual selection never rewrites the URL, so a
  // state-only change never triggers this.
  //
  // 会話を開く前に、対象の友だちが「いま選んでいるLINEアカウント」の相手か
  // を必ず確かめる。`GET /api/chats/:id` は見る権限だけを見ており、画面で
  // 選んでいるアカウントは見ない(apps/worker の requireVisibleChat)。
  // A社とB社の両方を見られる担当者がB選択中にA社の友だちのURLを開くと、
  // 会話はA社なのに送信元の表示はB社になり、そのまま返信すると別アカウント
  // から送ってしまうため、ここで選択中アカウントへ固定する。
  useEffect(() => {
    const threadId = (params.get('thread') ?? '').trim()
    if (!threadId) return
    if (accountsLoading || emailConnectionLoading) return
    deepLinkRequestIdRef.current += 1
    deepLinkIdRef.current = null
    const storeSource = params.get('source') === 'store'
    setDeepLinkNotice(!storeSource ? '共有メールは統括の共有メールから開いてください。' : emailInboxEnabled ? '' : 'このアカウントではメールを接続していません。')
    setSelectedChatId(null)
    setSelectedThreadId(storeSource && emailInboxEnabled ? threadId : null)
  }, [params, accountsLoading, emailConnectionLoading, emailInboxEnabled, setSelectedThreadId, setSelectedChatId])

  useEffect(() => {
    if ((params.get('thread') ?? '').trim()) return
    const rawFriend = (params.get('friend') ?? params.get('friendId') ?? '').trim()
    // URLに対象が無いときは何もしない。手で選んだ会話を消さない。
    if (!rawFriend) return
    const requestId = deepLinkRequestIdRef.current + 1
    deepLinkRequestIdRef.current = requestId
    if (!isSafeFriendIdForInbox(rawFriend)) {
      // 不正なIDは口へ渡さず、別人も開かない。案内だけ出す。
      deepLinkIdRef.current = rawFriend
      setSelectedThreadId(null)
      setSelectedChatId(null)
      setDeepLinkNotice(DEEP_LINK_NOTICE.malformed)
      return
    }
    // アカウント一覧が届くまでは判定できない。届いてから同じ効果が
    // もう一度動くので、ここでは開かずに待つ。先に開くと、照合前の
    // 会話が一瞬見えてしまう。
    if (accountsLoading) return

    deepLinkIdRef.current = rawFriend
    setSelectedThreadId(null)
    // 照合できるまでは会話を選ばない。ここで選ぶと `api.chats.get` が
    // 走り、別アカウントの会話が表示されてしまう。
    setSelectedChatId(null)
    setDeepLinkNotice('')

    let cancelled = false
    void (async () => {
      let friendAccountId: string | null = null
      try {
        const res = await api.friends.get(rawFriend)
        if (!res.success) {
          if (!cancelled && deepLinkRequestIdRef.current === requestId) {
            setDeepLinkNotice(DEEP_LINK_NOTICE.unavailable)
          }
          return
        }
        // `lineAccountId` は `GET /api/friends/:id` の実応答にあるが、
        // 共有の型にはまだ無い。ここだけで読む。
        friendAccountId = (res.data as { lineAccountId?: string | null }).lineAccountId ?? null
      } catch {
        if (!cancelled && deepLinkRequestIdRef.current === requestId) {
          setDeepLinkNotice(DEEP_LINK_NOTICE.unavailable)
        }
        return
      }
      if (cancelled || deepLinkRequestIdRef.current !== requestId) return
      // アカウントを選んでいないときは送信元も出ないので、取り違えは
      // 起きない。一覧も全アカウント分を出しているので、ここは通す。
      if (selectedAccountId && friendAccountId !== selectedAccountId) {
        setDeepLinkNotice(DEEP_LINK_NOTICE.otherAccount)
        return
      }
      setDeepLinkNotice('')
      setSelectedChatId(rawFriend)
    })()
    return () => { cancelled = true }
  }, [params, selectedAccountId, accountsLoading, setSelectedThreadId, setSelectedChatId])

  // 案内付きの空状態から一覧へ戻る。URLの指定も消さないと再読込で同じ指定が復活する。
  const clearDeepLink = () => {
    deepLinkRequestIdRef.current += 1
    deepLinkIdRef.current = null
    setDeepLinkNotice('')
    setSelectedChatId(null)
    // 会話の指定だけ消す。保存検索は一覧の条件なので維持する。
    router.replace(buildInboxUrl(channel, savedViewParam || null))
  }
  return { deepLinkNotice, setDeepLinkNotice, deepLinkIdRef, deepLinkRequestIdRef, clearDeepLink }
}
