'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { clampSearchQuery } from '@/lib/search-query'
import { inboxSortFromParam, statusFilters, type InboxSort, type StatusFilter } from './inbox-model'

export type SharedEmailFilters = {
  query: string
  status: StatusFilter
  assignee: string
  unreadOnly: boolean
  quickFilter: 'all' | 'reply' | 'overdue'
  sort: InboxSort
}

const PATH = '/hq/inbox'

/** URL の条件を読む。知らない値は「すべて」として扱う。 */
export function readSharedEmailFilters(params: Pick<URLSearchParams, 'get'>): SharedEmailFilters {
  const status = params.get('status')
  const quick = params.get('quick')
  return {
    query: clampSearchQuery(params.get('q') ?? '').trim(),
    status: statusFilters.find((item) => item.key === status)?.key ?? 'all',
    assignee: params.get('assignee') || 'all',
    unreadOnly: params.get('unread') === '1',
    quickFilter: quick === 'reply' || quick === 'overdue' ? quick : 'all',
    sort: inboxSortFromParam(params.get('sort')),
  }
}

function writeFilters(params: URLSearchParams, patch: Partial<SharedEmailFilters>) {
  const put = (key: string, value: string, initial: string) => { if (value === initial) params.delete(key); else params.set(key, value) }
  if (patch.query !== undefined) put('q', clampSearchQuery(patch.query).trim(), '')
  if (patch.status !== undefined) put('status', patch.status, 'all')
  if (patch.assignee !== undefined) put('assignee', patch.assignee || 'all', 'all')
  if (patch.unreadOnly !== undefined) put('unread', patch.unreadOnly ? '1' : '', '')
  if (patch.quickFilter !== undefined) put('quick', patch.quickFilter, 'all')
  if (patch.sort !== undefined) put('sort', patch.sort, 'unread_first')
}

/** 共有メールの条件と開いている会話。URL を正本にして、戻る・読み直しで同じ一覧に戻す。 */
export function useSharedEmailFilters() {
  const params = useSearchParams()
  const router = useRouter()
  const current = params.toString()
  // 画面が新しい URL を受け取る前に次の条件を選んでも、先に選んだ条件を落とさない。
  const latest = useRef(current)
  useEffect(() => { latest.current = current }, [current])
  const filters = useMemo(() => readSharedEmailFilters(new URLSearchParams(current)), [current])
  // 欄の文字は末尾の空白も残し、URL には前後の空白を除いた語だけを置く。
  const [searchText, setSearchText] = useState(filters.query)
  const writtenQuery = useRef(filters.query)
  useEffect(() => {
    if (filters.query === writtenQuery.current) return
    writtenQuery.current = filters.query
    setSearchText(filters.query)
  }, [filters.query])

  const navigate = useCallback((change: (next: URLSearchParams) => void, mode: 'push' | 'replace') => {
    const next = new URLSearchParams(latest.current)
    change(next)
    const text = next.toString()
    if (text === latest.current) return
    latest.current = text
    router[mode](text ? `${PATH}?${text}` : PATH)
  }, [router])
  const update = useCallback((patch: Partial<Omit<SharedEmailFilters, 'query'>>) => navigate((next) => writeFilters(next, patch), 'push'), [navigate])
  const search = useCallback((text: string) => {
    const value = clampSearchQuery(text)
    setSearchText(value)
    writtenQuery.current = value.trim()
    navigate((next) => writeFilters(next, { query: value }), 'replace')
  }, [navigate])
  const clear = useCallback(() => {
    setSearchText('')
    writtenQuery.current = ''
    navigate((next) => writeFilters(next, { query: '', status: 'all', assignee: 'all', unreadOnly: false, quickFilter: 'all' }), 'push')
  }, [navigate])
  const openThread = useCallback((threadId: string | null) => navigate((next) => { if (threadId) next.set('thread', threadId); else next.delete('thread') }, 'replace'), [navigate])

  const filtered = Boolean(filters.query || filters.status !== 'all' || filters.assignee !== 'all' || filters.unreadOnly || filters.quickFilter !== 'all')
  return { filters, filtered, threadId: params.get('thread'), searchText, search, update, clear, openThread }
}
