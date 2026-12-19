'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import ListState from '@/components/shared/list-state'
import { api } from '@/lib/api'
import { forgetStaffIdentity, staffIdentityGeneration } from '@/lib/staff-identity-state'
import { useStaffIdentityLoad } from '@/lib/staff-role'
import { isPricingConditionReady } from '@/v8/onboarding/pricing-condition-ready'
import { notifySaved } from '@/components/shared/toast'
import { registrationStorageKey } from '@/v8/account-new/registration-storage'
import type { PricingSelection } from '@/v8/onboarding/pricing'
import type { MusuboOnboardingPricingState } from '@/lib/api/features/musubo-onboarding-pricing'
import PricingQuoteFlow from '@/v8/onboarding/pricing-quote-flow'
import PricingLoadFailure from '@/v8/onboarding/pricing-load-failure'

const pricingDraftKey = 'musubo-onboarding-pricing-draft'

function readSelection(key: string | null): PricingSelection | undefined {
  if (!key) return undefined
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return undefined
    const draft: Partial<PricingSelection> | null = JSON.parse(raw)
    if (!draft || (draft.interval !== 'month' && draft.interval !== 'year')) return undefined
    const { lineCount, googleBusinessCount, instagramCount, friendCountExcludingBlocked } = draft
    const count = (number: unknown, min: number, max: number): number is number =>
      typeof number === 'number' && Number.isInteger(number) && number >= min && number <= max
    if (!count(lineCount, 1, 11) || !count(googleBusinessCount, 0, 11) || !count(instagramCount, 0, 11)
      || (friendCountExcludingBlocked !== null && !count(friendCountExcludingBlocked, 0, 999999999))) return undefined
    return { lineCount, googleBusinessCount, instagramCount, friendCountExcludingBlocked, interval: draft.interval }
  } catch { return undefined }
}

export default function MusuboOnboardingPricingPage() {
  const router = useRouter()
  const { identity, failed: identityFailed, retry: retryIdentity } = useStaffIdentityLoad()
  const generation = staffIdentityGeneration()
  const scope = identity?.id && identity.tenantId ? `${generation}:${identity.tenantId}:${identity.id}` : null
  const [loaded, setLoaded] = useState<{ scope: string; data: MusuboOnboardingPricingState } | null>(null)
  const [failure, setFailure] = useState<{ scope: string; error: unknown } | null>(null)
  const error = failure?.scope === scope ? failure.error : null
  const [loading, setLoading] = useState(true)
  const [reloadCount, setReloadCount] = useState(0)
  useEffect(() => {
    if (!scope) return
    let disposed = false
    setLoading(true)
    setFailure(null)
    // お見積もりへ移る間は読み込み中のままにする（移り終わるまでに失敗の1枚を出さない）。
    let redirecting = false
    void api.musuboOnboardingPricing.get().then((result) => {
      if (disposed || generation !== staffIdentityGeneration()) return
      if (!result.success) { setFailure({ scope, error: new Error(result.error) }); return }
      if (result.data.quoteId) {
        redirecting = true
        router.replace(`/hq/onboarding/quotes?id=${encodeURIComponent(result.data.quoteId)}`)
        return
      }
      if (!isPricingConditionReady(result.data.condition)) throw new Error('Pricing condition unavailable')
      setLoaded({ scope, data: result.data })
    }).catch((caught: unknown) => { if (!disposed && generation === staffIdentityGeneration()) setFailure({ scope, error: caught }) })
      .finally(() => { if (!disposed && generation === staffIdentityGeneration() && !redirecting) setLoading(false) })
    return () => { disposed = true }
  }, [router, reloadCount, scope, generation])
  const retryLoad = () => { setFailure(null); setLoading(true); setReloadCount(count => count + 1) }
  const state = loaded?.scope === scope ? loaded.data : null
  if (identityFailed || (identity && !scope)) return <PricingLoadFailure error={null} onRetry={() => {
    forgetStaffIdentity()
    retryIdentity()
  }} />
  if (!scope || loading || (!state && !error)) return <ListState kind="loading" title="利用料金を読み込んでいます" />
  if (error || !state) return <PricingLoadFailure error={error} onRetry={retryLoad} />
  const key = registrationStorageKey(pricingDraftKey, identity)
  return <PricingQuoteFlow key={key} condition={state.condition} initialSelection={readSelection(key) ?? state.selection ?? undefined}
    onSaveAndClose={selection => {
      if (!key) throw new Error('pricing draft identity unavailable')
      localStorage.setItem(key, JSON.stringify(selection))
      notifySaved()
      router.push('/hq/onboarding/line?resume=pricing')
    }}
    onContinue={async (selection) => {
      const result = await api.musuboOnboardingPricing.accept(selection)
      if (!result.success) throw new Error(result.error)
      try { if (key) localStorage.removeItem(key) } catch { /* 契約条件は保存済み。 */ }
      router.push(result.data.next)
    }} />
}
