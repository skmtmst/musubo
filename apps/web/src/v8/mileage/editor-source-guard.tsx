'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { useAccount } from '@/contexts/account-context'
import { api } from '@/lib/api'
import ListState from '@/components/shared/list-state'
import TargetMissing from '@/components/shared/target-missing'
import PageLoadFrame from '@/components/templates/page-load-frame'

export default function EditorSourceGuard({ title, children }: { title?: string; children: ReactNode }) {
  const { selectedAccountId, loading } = useAccount()
  const [source, setSource] = useState<{ account: string; value: 'ec' | 'musubo' | 'error' } | null>(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!selectedAccountId) return
    let active = true
    const account = selectedAccountId
    void api.mileage.friendsV6({ accountId: account, limit: 1, offset: 0 }).then((result) => {
      const value = result.success ? result.data?.balanceSource : null
      if (active) setSource({ account, value: value === 'ec' || value === 'musubo' ? value : 'error' })
    }).catch(() => { if (active) setSource({ account, value: 'error' }) })
    return () => { active = false }
  }, [selectedAccountId, retry])
  const frame = (state: ReactNode) => (title ? <PageLoadFrame title={title}>{state}</PageLoadFrame> : state)
  if (!loading && !selectedAccountId) return frame(<ListState kind="empty" title="LINEアカウントを選択してください" />)
  if (!selectedAccountId || source?.account !== selectedAccountId) return frame(<ListState kind="loading" title="マイルの管理元を確認しています" />)
  if (source.value === 'error') {
    return (
      <TargetMissing
        kind="error"
        pageHeading
        title="マイルの管理元を読み込めませんでした"
        description="通信が切れたか、サーバが応えませんでした。しばらくしてから、もう一度読み込んでください。"
        onRetry={() => setRetry((n) => n + 1)}
      />
    )
  }
  if (source.value === 'ec') return frame(<ListState kind="empty" title="マイルはECで管理しています" description="決めごとや使い道は一覧から確認できます。" />)
  return children
}
