'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'

/** G7 §2-3：比較には稼働中の既存プールだけを使う。失敗を0件に変えない。 */
export function useStorePools() {
  const [pools, setPools] = useState<Array<{ id: string; name: string }>>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const generation = useRef(0)
  const load = useCallback(async () => {
    const current = ++generation.current
    setStatus('loading')
    try {
      const result = await api.pools.list({ suppressFeatureDisabledEvent: true })
      if (!result.success) throw new Error('pools_unavailable')
      if (current !== generation.current) return
      setPools(result.data.filter(pool => pool.isActive))
      setStatus('ready')
    } catch (error) {
      if (current !== generation.current) return
      if (typeof error === 'object' && error !== null && 'status' in error && error.status === 403 && 'code' in error && error.code === 'FEATURE_DISABLED') {
        setPools([])
        setStatus('ready')
      } else setStatus('error')
    }
  }, [])
  useEffect(() => {
    void load()
    return () => { generation.current += 1 }
  }, [load])
  return { pools, status, load }
}

const EXPORT_LOCK_REASONS = {
  impersonation: '代理ログイン中はCSVを書き出せません。',
  forbidden: 'この画面を見る権限がありません。',
}

export function comparisonExportLock(error: unknown, impersonating: boolean): string | undefined {
  if (impersonating) return EXPORT_LOCK_REASONS.impersonation
  return typeof error === 'object' && error !== null && 'status' in error && error.status === 403 ? EXPORT_LOCK_REASONS.forbidden : undefined
}
