'use client'

import { Suspense, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import type { MusuboIndividualQuote } from '@line-crm/shared'
import PagePending from '@/components/templates/page-pending'
import { api } from '@/lib/api'
import IndividualQuoteReview from '@/v8/onboarding/individual-quote-review'
import QuoteLoadFailure, { QuoteLinkMissing } from '@/v8/onboarding/quote-load-failure'

type View = { quote: MusuboIndividualQuote; now: string }

/** 同じ画面のままお見積もりが替わったら作り直し、前のお見積もりの操作・失敗を残さない。 */
function IndividualQuoteReviewEntry() {
  const id = useSearchParams().get('id')
  return <IndividualQuoteReviewContent key={id ?? ''} />
}

/** The mailed link opens the current server-backed quote, never embedded mail content. */
function IndividualQuoteReviewContent() {
  const id = useSearchParams().get('id')
  const router = useRouter()
  const [view, setView] = useState<View | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [failure, setFailure] = useState<unknown>(null)
  const [reloadCount, setReloadCount] = useState(0)

  useEffect(() => {
    let disposed = false
    const load = async () => {
      if (!id) return
      try {
        const response = await api.individualQuotes.customer.get(id)
        if (!response.success) throw new Error(response.error)
        if (!disposed) { setView({ quote: response.data.quote, now: new Date().toISOString() }); setState('ready') }
      } catch (caught) { if (!disposed) { setFailure(caught); setState('error') } }
    }
    void load()
    return () => { disposed = true }
  }, [id, reloadCount])

  if (!id) return <QuoteLinkMissing />
  if (state === 'loading') return <PagePending title="お見積もり" loadingTitle="お見積もりを確認しています" />
  if (state === 'error' || !view) return <QuoteLoadFailure error={failure} title="お見積もりを表示できませんでした"
    onRetry={() => { setFailure(null); setState('loading'); setReloadCount(count => count + 1) }} />

  return <IndividualQuoteReview quote={view.quote} now={view.now}
    onAccept={async (id) => {
      const result = await api.individualQuotes.customer.accept(id)
      if (!result.success || !result.data.accepted) throw new Error('quote_not_accepted')
      setView({ quote: result.data.quote, now: new Date().toISOString() })
    }}
    onResumeCardRegistration={(id) => router.push(`/hq/onboarding/card?quote=${encodeURIComponent(id)}`)}
    onRequestReissue={async (id) => {
      const result = await api.hqSupport.create({ kind: 'billing', purpose: 'individual_quote',
        subject: `個別見積もり ${id} の再発行依頼`,
        body: `個別見積もり ${id} の期限が切れました。料金を確認し、再発行をお願いします。` })
      if (!result.success) throw new Error('reissue_request_failed')
      router.push('/hq/support')
    }}
    onOpenLatestQuote={() => {
      void api.individualQuotes.customer.latest().then((result) => {
        if (result.success) router.push(`/hq/onboarding/quotes?id=${encodeURIComponent(result.data.quoteId)}`)
      })
    }} />
}

export default function IndividualQuoteReviewPage() {
  return <Suspense fallback={<PagePending title="お見積もり" loadingTitle="お見積もりを確認しています" />}>
    <IndividualQuoteReviewEntry />
  </Suspense>
}
