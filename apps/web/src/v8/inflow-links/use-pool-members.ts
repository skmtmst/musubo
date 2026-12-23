'use client'

import { useEffect, useState } from 'react'
import type { TrafficPool } from '@line-crm/shared'
import { api } from '@/lib/api'
import { emptyValue } from '@/components/shared/empty-value'
import { entityOptionMetadata, type EntitySelectOption } from '@/components/shared/entity-select'

/**
 * 追加先のアカウントグループの候補。名前の横に所属するアカウントの名前を添える。
 * 所属が読めなかった時は「未所属」と言わない。
 */
export function usePoolOptions(pools: TrafficPool[], known?: Record<string, string[]>): EntitySelectOption[] {
  const [members, setMembers] = useState<Record<string, string[]>>(known ?? {})
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(known || pools.length === 0 ? 'ready' : 'loading')
  useEffect(() => {
    if (known) { setMembers(known); setStatus('ready'); return }
    if (pools.length === 0) { setStatus('ready'); return }
    let cancelled = false
    setStatus('loading')
    void api.pools.listAccounts(pools.map((pool) => pool.id), { suppressFeatureDisabledEvent: true })
      .catch(() => ({ success: false as const }))
      .then((result) => {
        if (cancelled) return
        if (!result.success) { setStatus('error'); return }
        setMembers(Object.fromEntries(result.data.map(({ poolId, accounts }) => [
          poolId,
          accounts.filter((account) => account.isActive).map((account) => account.accountName ?? emptyValue('unknown')),
        ])))
        setStatus('ready')
      })
    return () => { cancelled = true }
  }, [pools, known])
  return pools.map((pool) => {
    const names = members[pool.id] ?? []
    const memberText = status === 'loading' ? '（所属を確認中）' : status === 'error' ? '（所属を確認できませんでした）'
      : names.length === 0 ? '（アカウント未所属）' : `— ${names.join(', ')}`
    return { ...entityOptionMetadata(pool), value: pool.id, label: `${pool.name}${pool.slug === 'main' ? '（既定）' : ''} ${memberText}` }
  })
}
