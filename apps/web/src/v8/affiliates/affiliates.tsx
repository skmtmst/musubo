'use client'

/*
 * ★V8 成果とアフィリエイトの入口（/affiliates）。?tab= で6つのタブを切り替える。
 * 受け付ける指定は今の画面と同じ（BEHAVIOR.md「受け付ける URL と指定」）。
 *
 * コンバージョン（成果地点）も同じ外枠のタブとして開く。
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import ListState from '@/components/shared/list-state'
import { useAccount } from '@/contexts/account-context'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { useNarrowViewport } from '@/lib/use-narrow-viewport'
import { listAllConversionApprovals } from './display'
import { AFFILIATE_TABS, AffiliateShell, type AffiliateTabCounts, type AffiliateTabKey } from './frame'
import AffiliatorsTab from './affiliators'
import OffersTab from './offers'
import ApprovalsTab from './approvals'
import PaymentTab from './payment'
import ReportTab from './report'
import { ConversionListV8 } from '@/v8/conversions'

/* タブ名を括弧で足さず、画面名だけを共通タイトルとして表示する。 */
const PAGE_TITLE = '成果とアフィリエイト'

function AffiliatesInner({ pendingWrites }: { pendingWrites: Set<string> }) {
  const params = useSearchParams()
  const rawTab = params.get('tab')?.split('/')[0]
  const tab: AffiliateTabKey = AFFILIATE_TABS.some((item) => item.key === rawTab) ? (rawTab as AffiliateTabKey) : 'affiliates'
  const focusAffiliateId = params.get('affiliate')

  usePageTitle(PAGE_TITLE)
  usePageCrumbs([{ label: 'ホーム', href: '/' }])

  const role = useStaffRole()
  /* ：変える操作は出さない。CSV・検索・絞り込み・明細を見るは使える。 */
  const readonly = !canManageRole(role)
  const narrow = useNarrowViewport()
  const { selectedAccountId, accounts } = useAccount()
  const selectedAccountName = useMemo(
    () => accounts?.find((item) => item.id === selectedAccountId)?.name ?? null,
    [accounts, selectedAccountId],
  )

  /*
   * タブ名の横に出す件数（アフィリエイター・案件・成果承認）。開いていないタブの件数も先に取得し、
   * 開いているタブ側で再取得したときは最新件数で上書きする。
   */
  const [counts, setCounts] = useState<AffiliateTabCounts>({})
  const setCount = useCallback((key: AffiliateTabKey, text: string | null) => {
    setCounts((current) => {
      const next = text ?? undefined
      if (current[key] === next) return current
      return { ...current, [key]: next }
    })
  }, [])

  useEffect(() => {
    let cancelled = false
    setCounts({})
    if (!selectedAccountId) return
    void Promise.allSettled([
      api.affiliates.list(selectedAccountId),
      api.affiliateOffers.list(),
      listAllConversionApprovals('pending', 0, { accountId: selectedAccountId }),
    ]).then(([affiliates, offers, pending]) => {
      if (cancelled) return
      if (affiliates.status === 'fulfilled' && affiliates.value.success && Array.isArray(affiliates.value.data)) {
        setCount('affiliates', formatNumber(affiliates.value.data.length))
      }
      if (offers.status === 'fulfilled' && offers.value.success && Array.isArray(offers.value.data)) {
        setCount('offers', formatNumber(offers.value.data.length))
      }
      if (pending.status === 'fulfilled') setCount('approvals', formatNumber(pending.value.items.length))
    })
    return () => { cancelled = true }
  }, [selectedAccountId, setCount])

  const shell = useMemo(
    () => ({ tab, readonly, rolePending: role === null, narrow, accountId: selectedAccountId, accountName: selectedAccountName, counts, setCount, focusAffiliateId }),
    [tab, readonly, role, narrow, selectedAccountId, selectedAccountName, counts, setCount, focusAffiliateId],
  )

  if (!selectedAccountId) return <ListState kind="empty" title="LINE公式アカウントを選んでください" description="画面上部で選ぶと、このアカウントの成果を確認できます。" />

  return (
    <AffiliateShell.Provider value={shell}>
      {tab === 'affiliates' ? <AffiliatorsTab key={tab} /> : null}
      {tab === 'offers' ? <OffersTab key={tab} /> : null}
      {tab === 'approvals' ? <ApprovalsTab key={tab} /> : null}
      {tab === 'payment' ? <PaymentTab key={tab} /> : null}
      {tab === 'report' ? <ReportTab key={tab} /> : null}
      {tab === 'points' ? <ConversionListV8 key={tab} accountId={selectedAccountId} pendingWrites={pendingWrites} embedded /> : null}
    </AffiliateShell.Provider>
  )
}

export default function AffiliatesV8() {
  const pendingWrites = useRef(new Set<string>())
  return (
    <Suspense fallback={<ListState kind="loading" title="成果とアフィリエイトを読み込んでいます" />}>
      <AffiliatesInner pendingWrites={pendingWrites.current} />
    </Suspense>
  )
}
