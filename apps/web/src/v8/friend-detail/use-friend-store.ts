'use client'

/*
 * 友だちの所属店（LINE公式アカウント）だけを確かめるフック。
 * 友だちの中身を返さない口（GET /api/friends/:id/store）だけを読み、中身の口からは推測しない。
 * 友だちを替えたら前の友だちの結果を使わず、遅れて届いた古い応答は捨てる。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from '@/lib/api'

export type FriendStoreState =
  | { status: 'loading' }
  | { status: 'ready'; lineAccountId: string; displayName: string }
  /** 不存在・閲覧の範囲の外・所属店なし（口はどれも同じ 404 を返す）。 */
  | { status: 'missing' }
  | { status: 'error'; error: unknown }

export function useFriendStore(friendId: string): { state: FriendStoreState; reload: () => void } {
  const [result, setResult] = useState<{ friendId: string; state: FriendStoreState } | null>(null)
  const requestRef = useRef(0)

  const load = useCallback(async () => {
    if (!friendId) return
    const request = ++requestRef.current
    setResult({ friendId, state: { status: 'loading' } })
    try {
      const res = await api.friends.store(friendId)
      if (request !== requestRef.current) return
      const data = res.success ? res.data : null
      setResult({
        friendId,
        state: data && typeof data.lineAccountId === 'string' && data.lineAccountId
          ? { status: 'ready', lineAccountId: data.lineAccountId, displayName: typeof data.displayName === 'string' ? data.displayName : '' }
          : { status: 'error', error: null },
      })
    } catch (error) {
      if (request !== requestRef.current) return
      setResult({ friendId, state: error instanceof ApiError && error.status === 404 ? { status: 'missing' } : { status: 'error', error } })
    }
  }, [friendId])

  useEffect(() => {
    void load()
    // 画面を離れた・友だちを替えた後に届いた応答を採らない。
    return () => { requestRef.current += 1 }
  }, [load])

  const state: FriendStoreState = result && result.friendId === friendId ? result.state : { status: 'loading' }
  return { state, reload: () => { void load() } }
}
