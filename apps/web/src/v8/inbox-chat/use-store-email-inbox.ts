'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AccountEmailInboxItem, AccountEmailInboxList } from '@line-crm/shared'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { api } from '@/lib/api'
import { useListSnapshot } from '@/lib/use-list-snapshot'
import { withRequestTimeout } from '@/lib/request-timeout'

export function useStoreEmailInbox(accountId: string | null, query = '', enabled = true, connectionId: string | null = null) {
  const scope = JSON.stringify([accountId, connectionId, query, enabled])
  const { value, setValue, hasValue } = useListSnapshot<AccountEmailInboxList | null>(scope, null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const offset = useRef(0)
  const sequence = useRef(0)
  const extraPages = useRef(false)
  const lock = useRef(false)
  const currentScope = useRef(scope); currentScope.current = scope
  const load = useCallback(async (more = false, preserve = false) => {
    if (!accountId || !connectionId || !enabled || more && lock.current) return
    lock.current = true
    const seq = ++sequence.current
    const start = more ? offset.current : 0
    setError(''); setBusy(true)
    const params = new URLSearchParams(query)
    params.set('channel', 'email'); params.set('limit', '20'); params.set('offset', String(start))
    try {
      invalidateApiReads(`/api/account-email/${encodeURIComponent(accountId)}/inbox`)
      const result = await withRequestTimeout(api.accountEmail.inbox(accountId, params.toString()))
      if (currentScope.current !== scope || seq !== sequence.current) return
      if (!result.success || !result.data || !Array.isArray(result.data.items)) throw new Error('Invalid email list')
      const items = result.data.items.filter(row => row.channel === 'email' && row.accountId === accountId && row.connectionId === connectionId && row.canReply === false && Boolean(row.connectionId))
      const keepExtra = preserve && extraPages.current
      setValue(previous => ({ ...result.data, items: more && previous ? Array.from(new Map([...previous.items, ...items].map(row => [storeEmailKey(row), row])).values())
        : keepExtra && previous ? [...items, ...previous.items.filter(old => !items.some(row => storeEmailKey(row) === storeEmailKey(old)))] : items }))
      if (!keepExtra) {
        offset.current = result.data.nextOffset ?? start + result.data.items.length
        setHasMore(result.data.items.length > 0 && (result.data.nextOffset !== undefined ? result.data.nextOffset !== null : result.data.summary?.total !== undefined ? offset.current < result.data.summary.total : result.data.items.length === 20))
      }
      if (more) extraPages.current = true
    } catch {
      if (currentScope.current === scope && seq === sequence.current) setError('店のメールを読み込めませんでした。件数は分かりません。')
    } finally {
      if (currentScope.current === scope && seq === sequence.current) { setBusy(false); lock.current = false }
    }
  }, [accountId, connectionId, query, enabled, scope, setValue])
  useEffect(() => {
    offset.current = 0; extraPages.current = false; lock.current = false; setHasMore(false); setError('')
    if (enabled) void load()
    return () => { sequence.current++ }
  }, [enabled, load])
  return { rows: value?.items ?? [], total: value?.summary?.total ?? null, loaded: !accountId || !connectionId || !enabled || hasValue || Boolean(error), error, busy, loading: Boolean(accountId && connectionId && enabled && !hasValue && !error), hasMore,
    reload: () => load(false, true), more: () => load(true) }
}
export function storeEmailKey(row: Pick<AccountEmailInboxItem, 'accountId' | 'connectionId' | 'threadId'>) {
  return JSON.stringify([row.accountId, row.connectionId, row.threadId])
}
