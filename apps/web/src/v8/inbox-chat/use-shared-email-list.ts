'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_PAGE_SIZE } from '@/components/shared/page-size-options'
import { fetchApi } from '@/lib/api'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { UNANSWERED_REFRESH_EVENT } from '@/lib/events'
import { withRequestTimeout } from '@/lib/request-timeout'
import { useListSnapshot } from '@/lib/use-list-snapshot'
import type { EmailInboxItem } from './inbox-model'
import { buildSupportEmailInboxQuery } from './support-email-query'
import type { SharedEmailFilters } from './use-shared-email-filters'

/** 口が1回に返す上限。読み直しでは、足したページもこの件数まで取り直す。 */
const MAX_LIMIT = 200

type InboxResponse = { success: boolean; data: { items: EmailInboxItem[]; summary?: { total?: number } } }

/** 共有メールの一覧。条件が変わった後に届いた古い応答は使わない。 */
export function useSharedEmailList(conditions: SharedEmailFilters) {
  const scope = JSON.stringify(conditions)
  // 会話を開いただけで URL が変わっても、条件が同じなら読み直さない。
  const filters = useMemo(() => JSON.parse(scope) as SharedEmailFilters, [scope])
  // 読んだ会話が口の並びの中で動く（未読が先・未読だけ）一覧では、続きの位置も手前へ戻す。
  const readMovesRow = filters.unreadOnly || filters.sort !== 'latest'
  const { value: rows, setValue: setRows, hasValue } = useListSnapshot<EmailInboxItem[]>(scope, [])
  const [failed, setFailed] = useState<'list' | 'more' | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const sequence = useRef(0)
  const nextOffset = useRef(0)
  const shown = useRef(0)
  shown.current = rows.length
  const readClock = useRef(0)
  const readVersions = useRef(new Map<string, number>())

  const load = useCallback(async (mode: 'first' | 'reload' | 'more') => {
    const more = mode === 'more'
    const offset = more ? nextOffset.current : 0
    const limit = mode === 'reload' ? Math.min(MAX_LIMIT, Math.max(DEFAULT_PAGE_SIZE, shown.current)) : DEFAULT_PAGE_SIZE
    const request = ++sequence.current
    const startedAt = readClock.current
    setLoadingMore(more)
    setFailed(null)
    try {
      invalidateApiReads('/api/support/inbox')
      const query = buildSupportEmailInboxQuery({
        status: filters.status, query: filters.query, limit, offset, assignee: filters.assignee, unreadOnly: filters.unreadOnly,
        quickFilter: filters.quickFilter === 'all' ? undefined : filters.quickFilter,
        sort: filters.sort === 'latest' ? 'latest' : undefined,
      })
      const result = await withRequestTimeout(fetchApi<InboxResponse>(`/api/support/inbox?${query}`, { accountId: null }))
      if (request !== sequence.current) return
      if (!result.success || !Array.isArray(result.data?.items)) throw new Error('Invalid inbox')
      const received = result.data.items
      // 読む前に始めた取得が後から届いても、読んだ会話を未読へ戻さない。
      const readSince = (row: EmailInboxItem) => row.isUnread && (readVersions.current.get(row.threadId) ?? 0) > startedAt
      const items = received
        .map((row) => readSince(row) ? { ...row, isUnread: false, unreadCount: 0 } : row)
        .filter((row) => !filters.unreadOnly || row.isUnread)
      nextOffset.current = offset + received.length - (readMovesRow ? received.filter(readSince).length : 0)
      setRows((previous) => more ? Array.from(new Map([...previous, ...items].map((row) => [row.threadId, row])).values()) : items)
      const total = result.data.summary?.total
      setHasMore(received.length > 0 && (total === undefined ? received.length === limit : offset + received.length < total))
    } catch {
      if (request === sequence.current) setFailed(more ? 'more' : 'list')
    } finally {
      if (request === sequence.current) setLoadingMore(false)
    }
  }, [filters, readMovesRow, setRows])

  useEffect(() => {
    nextOffset.current = 0
    setHasMore(false)
    void load('first')
    const refresh = () => { void load('reload') }
    window.addEventListener(UNANSWERED_REFRESH_EVENT, refresh)
    return () => { sequence.current++; window.removeEventListener(UNANSWERED_REFRESH_EVENT, refresh) }
  }, [load])

  /** 既読を保存できた会話。未読だけの一覧からは外す。 */
  const markRead = useCallback((threadId: string) => {
    readVersions.current.set(threadId, ++readClock.current)
    if (readMovesRow && rows.some((row) => row.threadId === threadId && row.isUnread)) nextOffset.current = Math.max(0, nextOffset.current - 1)
    setRows((previous) => filters.unreadOnly
      ? previous.filter((row) => row.threadId !== threadId)
      : previous.map((row) => row.threadId === threadId ? { ...row, isUnread: false, unreadCount: 0 } : row))
  }, [filters.unreadOnly, readMovesRow, rows, setRows])

  return {
    rows, hasMore, loadingMore, markRead,
    failed: failed !== null, loading: !hasValue && failed === null,
    reload: () => load('reload'), more: () => load('more'), retry: () => load(failed === 'more' ? 'more' : 'reload'),
  }
}
