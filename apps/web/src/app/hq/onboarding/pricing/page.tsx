'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import ListState from '@/components/shared/list-state'
import { api } from '@/lib/api'
import type { MusuboOnboardingPricingState } from '@/lib/api/features/musubo-onboarding-pricing'
import PricingQuoteFlow from '@/v8/onboarding/pricing-quote-flow'
import MusuboBillingLoadState from '@/v8/hq/musubo-billing-load-state'

export default function MusuboOnboardingPricingPage() {
  const router = useRouter()
  const [state, setState] = useState<MusuboOnboardingPricingState | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [loading, setLoading] = useState(true)
  const [retryCount, setRetryCount] = useState(0)
  useEffect(() => {
    let disposed = false
    setLoading(true)
    setLoadError(null)
    void api.musuboOnboardingPricing.get().then((result) => {
      if (disposed) return
      if (!result.success) { setLoadError(new Error(result.error)); return }
      if (result.data.quoteId) {
        router.replace(`/hq/onboarding/quotes?id=${encodeURIComponent(result.data.quoteId)}`)
        return
      }
      setState(result.data)
    }).catch((caught: unknown) => { if (!disposed) setLoadError(caught) })
      .finally(() => { if (!disposed) setLoading(false) })
    return () => { disposed = true }
  }, [router, retryCount])
  const retryLoad = useCallback(() => {
    setRetryCount((count) => count + 1)
  }, [])
  if (loading && !state) return <ListState kind="loading" title="利用料金を読み込んでいます" />
  if (loadError || !state) return <MusuboBillingLoadState screen="onboarding-pricing" error={loadError} onRetry={retryLoad} />
  return <PricingQuoteFlow condition={state.condition} initialSelection={state.selection ?? undefined}
    onContinue={async (selection) => {
      const result = await api.musuboOnboardingPricing.accept(selection)
      if (!result.success) throw new Error(result.error)
      router.push(result.data.next)
    }} />
}
