'use client'

import { useEffect } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useAccount } from '@/contexts/account-context'
import PagePending from '@/components/templates/page-pending'
import { api } from '@/lib/api'
import { savedLineRegistrationAccount } from '@/lib/line-account-entry'
import { decideRootLanding, musuboOnboardingResumePath } from '@/lib/hq-navigation'
import { routePendingForPath } from '@/lib/route-pending'
import { useIsStoreDevice } from '@/lib/store-device-identity'

export default function RootLandingGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const storeDevice = useIsStoreDevice()
  const { accounts, selectedAccountId, setSelectedAccountId, loading, error, refreshing, refreshAccounts } = useAccount()
  // 一覧の取得に失敗したのに店舗数0として扱うと、統括へ飛ばされて
  // 「アカウントが1件も無い」ように見える（Issue #978）。
  const loadFailed = pathname === '/' && Boolean(error) && !loading && accounts.length === 0
  const decision = pathname === '/' && !loadFailed
    ? decideRootLanding(loading, selectedAccountId, accounts.map((account) => account.id))
    : { action: 'show-dashboard' as const }
  const saved = pathname === '/' && !loading && !selectedAccountId ? savedLineRegistrationAccount() : null
  const decisionAccountId = saved && accounts.some(account => account.id === saved) ? saved
    : decision.action === 'select-account' ? decision.accountId : null
  const needsOnboardingLookup = decision.action === 'go-hq' && accounts.length === 0

  useEffect(() => {
    if (decisionAccountId) {
      setSelectedAccountId(decisionAccountId)
    } else if (storeDevice && pathname === '/' && !loading && !loadFailed && selectedAccountId) {
      router.replace('/restaurant-test/reservations')
    } else if (decision.action === 'go-hq' && !needsOnboardingLookup) {
      router.replace('/hq')
    }
  }, [decision.action, decisionAccountId, loadFailed, loading, needsOnboardingLookup, pathname, router, selectedAccountId, setSelectedAccountId, storeDevice])

  useEffect(() => {
    if (!needsOnboardingLookup) return
    let cancelled = false
    void api.musuboOnboardingPricing.get().then((response) => {
      if (cancelled) return
      router.replace(response.success ? musuboOnboardingResumePath(response.data) ?? '/hq' : '/hq')
    }).catch(() => { if (!cancelled) router.replace('/hq') })
    return () => { cancelled = true }
  }, [needsOnboardingLookup, router])

  if (loadFailed) {
    return (
      <PagePending
        stage="root"
        failed
        errorTitle="アカウント一覧を読み込めませんでした"
        description="通信状況を確認して、もう一度お試しください。"
        onRetry={() => { void refreshAccounts() }}
        retrying={refreshing}
      />
    )
  }

  if (decision.action !== 'show-dashboard' || (storeDevice && pathname === '/')) {
    // 送り先が決まった後は、送り先の型で待つ。
    const next = storeDevice && selectedAccountId ? '/restaurant-test/reservations' : decision.action === 'go-hq' && !needsOnboardingLookup ? '/hq' : null
    return <PagePending stage="root" {...(next ? routePendingForPath(next) : {})} />
  }

  return <>{children}</>
}
