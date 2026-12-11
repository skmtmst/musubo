'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import PagePending from '@/components/templates/page-pending'
import { useListLocation } from '@/components/shared/list-url-state'
import { useAccount } from '@/contexts/account-context'
import { storeSelectionHref } from '@/lib/hq-navigation'
import { decideStoreRoute, isAccountIndependentRoute, returnAccountTarget } from '@/lib/store-route-guard'
import LineAccountEntryGate from './line-account-entry-gate'

export default function StoreSelectionGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const { loading, selectedAccountId, accounts, error, refreshing, refreshAccounts, setSelectedAccountId } = useAccount()
  const location = useListLocation()
  const decision = decideStoreRoute(pathname, loading, selectedAccountId)
  // 「店舗を選ぶ」から戻る先（元の通知編集など）を持ち越す。
  // クエリは window からしか取れないのでマウント後に組み立てる（NEXT-07）。
  const [selectHref, setSelectHref] = useState('/hq')
  useEffect(() => {
    setSelectHref(storeSelectionHref(`${window.location.pathname}${window.location.search}`))
  }, [pathname])

  if (decision === 'show') {
    if (!selectedAccountId || isAccountIndependentRoute(pathname)) return <>{children}</>
    return <LineAccountEntryGate key={selectedAccountId} accountId={selectedAccountId}>{children}</LineAccountEntryGate>
  }

  if (decision === 'wait') {
    return <PagePending stage="store" />
  }

  if (decision === 'block-unselected') {
    // 一覧の取得失敗は「店舗が選ばれていません」とは別の事故。
    // 失敗を伝えて読み直せるようにする（Issue #978）。
    if (error && accounts.length === 0) {
      return (
        <ListState
          kind="error"
          title="アカウント一覧を読み込めませんでした"
          description="通信状況を確認して、もう一度お試しください。"
          onRetry={() => { void refreshAccounts() }}
          retrying={refreshing}
        />
      )
    }
    // 一覧から開いた詳細（戻り先を持つURL）は、元の一覧のアカウントを名指しし、選ぶと同じ画面をそのまま開く。
    // 統括の一覧を通らないので、統括を開けない人も正しい詳細へ進める。名指しできないときは今までどおり統括へ。
    const target = returnAccountTarget(location, accounts)
    const targetName = target ? target.displayName || target.name : ''
    return (
      <section data-design="Empty" className="rounded-card border border-hairline bg-canvas px-6 py-16 text-center shadow-card-surface">
        <h1 className="text-xl font-bold text-ink">LINE公式アカウントを選んでください</h1>
        <p className="mt-2 text-sm text-ink-secondary">{target
          ? `「${targetName}」の画面です。選ぶと、この画面をそのまま開きます。ほかのLINE公式アカウントは上のバーで選べます。`
          : 'この画面はLINE公式アカウントごとのデータを扱います。統括のアカウント一覧から選んでください。'}</p>
        {target ? (
          <div className="mt-6"><Button variant="primary" onClick={() => setSelectedAccountId(target.id)}>{`「${targetName}」を選ぶ`}</Button></div>
        ) : (
          <Button href={selectHref} variant="primary" className="mt-6">LINE公式アカウントを選択する</Button>
        )}
      </section>
    )
  }

  return <>{children}</>
}
