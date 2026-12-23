'use client'

import { Suspense, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import ListState from '@/components/shared/list-state'
import { api } from '@/lib/api'
import CardRegistration from '@/v8/onboarding/card-registration'
import PricingLoadFailure from '@/v8/onboarding/pricing-load-failure'
import QuoteLoadFailure from '@/v8/onboarding/quote-load-failure'

/**
 * 同じ画面のまま見積もり（quote）が替わったら作り直し、前の見積もりのカード登録・失敗を残さない。
 * setup・session_id はカード登録の戻りの合図で、今までどおり中で読む（作り直しの鍵にしない）。
 */
function CardRegistrationEntry() {
  const quoteId = useSearchParams().get('quote')
  return <CardRegistrationReturn key={quoteId ?? ''} />
}

function CardRegistrationReturn() {
  const router = useRouter()
  const setup = useSearchParams().get('setup')
  const sessionId = useSearchParams().get('session_id')
  const quoteId = useSearchParams().get('quote')
  const [entry, setEntry] = useState<'checking' | 'ready' | 'error'>('checking')
  const [failure, setFailure] = useState<unknown>(null)
  const [reloadCount, setReloadCount] = useState(0)
  useEffect(() => {
    let disposed = false
    const check = async () => {
      try {
        if (quoteId) {
          const response = await api.individualQuotes.customer.get(quoteId)
          if (!response.success) throw new Error(response.error)
          if (!response.data.cardRegistrationAvailable) {
            router.replace(`/hq/onboarding/quotes?id=${encodeURIComponent(quoteId)}`)
            return
          }
        } else {
          const response = await api.musuboOnboardingPricing.get()
          if (!response.success) throw new Error(response.error)
          if (response.data.quoteId) {
            router.replace(`/hq/onboarding/quotes?id=${encodeURIComponent(response.data.quoteId)}`)
            return
          }
          if (!response.data.consentedAt) {
            router.replace('/hq/onboarding/pricing')
            return
          }
        }
        if (!disposed) setEntry('ready')
      } catch (caught) { if (!disposed) { setFailure(caught); setEntry('error') } }
    }
    void check()
    return () => { disposed = true }
  }, [quoteId, router, reloadCount])
  const retry = () => { setFailure(null); setEntry('checking'); setReloadCount(count => count + 1) }
  if (entry === 'checking') return <ListState kind="loading" title="料金の確認状況を読み込んでいます" />
  // 見積もりから来た時は見積もりの、そうでない時は利用条件の理由で言い分ける。
  if (entry === 'error') return quoteId
    ? <QuoteLoadFailure error={failure} onRetry={retry} title="料金の確認状況を表示できませんでした" />
    : <PricingLoadFailure error={failure} onRetry={retry} title="料金の確認状況を表示できませんでした" />
  return <CardRegistration returnState={setup === 'success' || setup === 'cancel' ? setup : null}
    sessionId={sessionId} quoteId={quoteId} onContinue={() => router.replace('/accounts/new')}
    onBackToPricing={() => router.replace(quoteId
      ? `/hq/onboarding/quotes?id=${encodeURIComponent(quoteId)}`
      : '/hq/onboarding/pricing')} />
}

/** Hosted card setup returns here; a verified completion immediately opens LINE connection. */
export default function CardRegistrationPage() {
  return <Suspense fallback={<ListState kind="loading" title="カード登録状況を確認しています" />}>
    <CardRegistrationEntry />
  </Suspense>
}
