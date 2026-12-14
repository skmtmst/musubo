'use client'
import { useCallback, useEffect, useState } from 'react'
import type { AccountEmailConnection } from '@line-crm/shared'
import { api } from '@/lib/api'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { useListSnapshot } from '@/lib/use-list-snapshot'
import { withRequestTimeout } from '@/lib/request-timeout'

export function useStoreEmailConnection(accountId: string | null, enabled = true) {
  const { value: connection, setValue, hasValue } = useListSnapshot<AccountEmailConnection | null>(`${accountId ?? ''}:${enabled}`, null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(value => value + 1), [])
  useEffect(() => {
    setError('')
    if (!accountId || !enabled) return
    let live = true
    invalidateApiReads(`/api/account-email/${encodeURIComponent(accountId)}/connection`)
    void withRequestTimeout(api.accountEmail.connection(accountId)).then(result => {
      if (!live) return
      if (!result.success || !result.data) throw new Error('Connection failed')
      setValue(result.data)
    }).catch(() => { if (live) setError('店のメールの接続状態を読み込めませんでした。') })
    return () => { live = false }
  }, [accountId, enabled, attempt, setValue])
  const canReceive = !error && Boolean(connection?.connectionId) && (connection?.status === 'connected' || connection?.status === 'pending' && Boolean(connection.checkedAt))
  return { connection, canReceive, error, loading: Boolean(accountId && enabled && !hasValue && !error), retry }
}
