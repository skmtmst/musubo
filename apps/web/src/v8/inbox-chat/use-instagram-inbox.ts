'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { InstagramInboxConversation, InstagramInboxPage } from '@line-crm/shared'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { api } from '@/lib/api'
import { withRequestTimeout } from '@/lib/request-timeout'
import { useListSnapshot } from '@/lib/use-list-snapshot'

/** 店の切替時は描画時点で旧一覧を隠し、追加ページは重複を除いて保持する。 */
export function useInstagramInbox(accountId: string | null, enabled = true, query = '') {
  const trimmedQuery = query.trim()
  const scope = `${accountId ?? ''}:${enabled}:${trimmedQuery}`
  const { value: page, setValue: setPage, hasValue } = useListSnapshot<InstagramInboxPage | null>(scope, null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const sequence = useRef(0)
  const moreLock = useRef(false)
  const extraPages = useRef(false)
  const load = useCallback(async (cursor?: string, preserve = false) => {
    if (!accountId || !enabled || (cursor && moreLock.current)) return
    if (cursor) moreLock.current = true
    const seq = ++sequence.current
    setBusy(true)
    setError('')
    try {
      if (preserve) invalidateApiReads('/api/instagram/inbox', accountId)
      const result = await withRequestTimeout(
        trimmedQuery ? api.instagram.inbox(accountId, cursor, trimmedQuery) : api.instagram.inbox(accountId, cursor),
      )
      if (scopeRef.current !== scope || sequence.current !== seq) return
      if (!result.success || !result.data || !Array.isArray(result.data.conversations)) throw new Error('Invalid inbox')
      // APIの明示した経路と店だけ受け入れる。IDの形式に依存しない。
      const rows = result.data.conversations.filter(row => row.channel === 'instagram' && row.lineAccountId === accountId && Boolean(row.instagramId))
      const keepExtra = preserve && extraPages.current
      setPage(previous => ({ ...result.data, nextCursor: keepExtra && previous ? previous.nextCursor : result.data.nextCursor,
        conversations: cursor && previous
          ? Array.from(new Map([...previous.conversations, ...rows].map(row => [instagramConversationKey(row), row])).values())
          : keepExtra && previous ? [...rows, ...previous.conversations.filter(old => !rows.some(row => instagramConversationKey(row) === instagramConversationKey(old)))] : rows }))
      if (cursor) extraPages.current = true
    } catch {
      if (scopeRef.current === scope && sequence.current === seq) setError('Instagram の会話を読み込めませんでした。件数は分かりません。')
    } finally {
      if (scopeRef.current === scope && sequence.current === seq) { setBusy(false); moreLock.current = false }
    }
  }, [accountId, enabled, scope, setPage, trimmedQuery])
  useEffect(() => {
    moreLock.current = false
    extraPages.current = false
    setError('')
    if (enabled) void load()
    return () => { sequence.current++ }
  }, [enabled, load])
  return { rows: page?.conversations ?? [], total: page?.total ?? null, loading: enabled && !hasValue && !error,
    busy, error, reload: () => load(undefined, true), more: () => load(page?.nextCursor ?? undefined), hasMore: Boolean(page?.nextCursor) }
}
export function instagramConversationKey(row: Pick<InstagramInboxConversation, 'lineAccountId' | 'instagramId' | 'friendId'>) {
  return JSON.stringify([row.lineAccountId, row.instagramId, row.friendId])
}
