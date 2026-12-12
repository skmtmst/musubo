'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import type { MusuboLineResumptionState } from '@/lib/api/features/musubo-line-resumption'
import type { LineResumeCompleteView } from '@/lib/musubo-line-resumption-types'
import ListState from '@/components/shared/list-state'
import Button from '@/components/shared/button'
import TextLink from '@/components/shared/text-link'
import Notice from '@/components/shared/notice'
import { PageHeading } from '@/components/templates/page-frame'
import StepUpPrompt, { isStepUpRequired, type StepUpRequest } from '@/components/step-up-prompt'
import { LineResumptionComplete, LineResumptionConnectionRecovery, LineResumptionPaymentRecovery,
  LineResumptionHandover, LineResumptionReview } from './line-resumption'
import MusuboBillingLoadState from './musubo-billing-load-state'

const reviewPath = '/hq/billing/resume'
const cardPath = '/hq/billing/resume/card'
const completePath = '/hq/billing/resume/complete'

export function MusuboLineResumptionReviewPage() {
  const router = useRouter()
  const [state, setState] = useState<MusuboLineResumptionState | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [recoveryId, setRecoveryId] = useState<string | null | undefined>(undefined)
  const load = useCallback(async () => {
    const result = await api.musuboLineResumption.get()
    if (!result.success) throw new Error(result.error)
    setState(result.data)
    setLoadError(null)
  }, [])
  const runLoad = useCallback(() => {
    setLoading(true)
    setLoadError(null)
    void load().catch((caught: unknown) => {
      if (caught instanceof ApiError && caught.code === 'MUSUBO_RESUMPTION_LINE_RECONNECT') {
        const data = caught.data as { previousLineAccountId?: unknown } | null
        setRecoveryId(typeof data?.previousLineAccountId === 'string' ? data.previousLineAccountId : null)
      } else setLoadError(caught)
    }).finally(() => setLoading(false))
  }, [load])
  useEffect(() => { runLoad() }, [runLoad])
  if (recoveryId !== undefined) return <LineResumptionConnectionRecovery lineAccountId={recoveryId}
    onBack={() => router.push('/hq/billing')} />
  if (loading && !state) return <ListState kind="loading" title="再開時の料金を確認しています" />
  if (!state) return <MusuboBillingLoadState screen="resume" error={loadError} onRetry={runLoad} />
  const accept = async () => {
    const result = await api.musuboLineResumption.accept()
    if (!result.success) { await load(); throw new Error(result.error) }
    router.push(cardPath)
  }
  const payOutstanding = async () => {
    const result = await api.hqBilling.invoices()
    if (!result.success) throw new Error(result.error)
    const invoice = result.data.find((item) =>
      (item.status === 'open' || item.status === 'uncollectible') && item.hostedUrl)
    if (!invoice?.hostedUrl) throw new Error('請求書を確認できませんでした')
    window.location.assign(invoice.hostedUrl)
  }
  return <LineResumptionReview view={state.review} onContinue={accept}
    onPayOutstanding={payOutstanding} onBack={() => router.push('/hq/billing')} />
}

export function MusuboLineResumptionCardPage() {
  const router = useRouter()
  const [state, setState] = useState<MusuboLineResumptionState | null>(null)
  const [cardReady, setCardReady] = useState<boolean | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [error, setError] = useState('')
  const [stepUp, setStepUp] = useState<StepUpRequest | null>(null)
  const load = useCallback(async () => {
    let resume: Awaited<ReturnType<typeof api.musuboLineResumption.get>>
    try { resume = await api.musuboLineResumption.get() }
    catch (caught) {
      if (caught instanceof ApiError && caught.code === 'MUSUBO_RESUMPTION_LINE_RECONNECT') {
        router.push(reviewPath); return
      }
      throw caught
    }
    const card = await api.hqBilling.cardStatus()
    if (!resume.success) {
      const complete = await api.musuboLineResumption.complete()
      if (complete.success) { router.push(completePath); return }
      throw new Error('再開の状態を確認できませんでした')
    }
    if (!card.success) throw new Error('カードの状態を確認できませんでした')
    setState(resume.data); setCardReady(card.data.registered); setLoadError(null)
  }, [router])
  const runLoad = useCallback(() => {
    setLoading(true)
    setLoadError(null)
    void load().catch((caught: unknown) => setLoadError(caught)).finally(() => setLoading(false))
  }, [load])
  useEffect(() => { runLoad() }, [runLoad])
  if (loading && (!state || cardReady === null)) return <ListState kind="loading" title="カードと再開条件を確認しています" />
  if (!state || cardReady === null) return <MusuboBillingLoadState screen="resume-card" error={loadError} onRetry={runLoad} />
  if (!state.consented) return <ListState kind="error" title="料金の確認が必要です"
    description="再開時の料金が変わったか、未払いが発生しました。料金を読み直してください。"
    action={<TextLink href={reviewPath}>料金を確認する</TextLink>} />
  const updateCard = async () => {
    const result = await api.hqBilling.cardSetup(undefined, true)
    if (!result.success) throw new Error(result.error)
    window.location.assign(result.data.url)
  }
  if (state.reconciliationPending && state.payment) return <LineResumptionPaymentRecovery
    hostedInvoiceUrl={state.payment.hostedInvoiceUrl}
    expired={state.payment.kind === 'payment_expired'}
    onCardUpdate={updateCard} onRecheck={load} />
  if (state.reconciliationPending) return <div role="status">
    <PageHeading title="お支払いとLINE接続を確認しています"
      subtitle="再開の結果を確認中です。重複したお支払いは行わず、結果が確定すると利用を再開します。" />
    <Button type="button" variant="secondary" onClick={() => void load()}>状態を再確認する</Button>
  </div>
  const primary = async (token?: string) => {
    if (!cardReady) {
      const result = await api.hqBilling.cardSetup(undefined, true)
      if (!result.success) throw new Error(result.error)
      window.location.assign(result.data.url)
      return
    }
    try {
      const result = await api.musuboLineResumption.connect(token)
      if (!result.success) throw new Error(result.error)
      if (result.data.active) router.push(completePath)
      else await load()
    } catch (caught) {
      if (!token && isStepUpRequired(caught)) {
        setStepUp({ purpose: 'line_account.connect', action: 'LINEの利用を再開する',
          retry: async (grant) => { await primary(grant) } })
        return
      }
      await load().catch(() => undefined)
      throw caught
    }
  }
  return <>
    {error && <Notice tone="danger" role="alert">{error}</Notice>}
    <LineResumptionHandover phase={cardReady ? 'ready' : 'card_required'}
      onPrimary={() => primary()} onBack={() => router.push(reviewPath)} />
    {stepUp && <StepUpPrompt request={stepUp} onDone={() => setStepUp(null)}
      onClose={() => setStepUp(null)} />}
  </>
}

export function MusuboLineResumptionCompletePage() {
  const router = useRouter()
  const [view, setView] = useState<LineResumeCompleteView | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [retryCount, setRetryCount] = useState(0)
  useEffect(() => {
    let disposed = false
    setLoading(true)
    setLoadError(null)
    void api.musuboLineResumption.complete().then((result) => {
      if (disposed) return
      if (!result.success) throw new Error(result.error)
      setView(result.data)
    }).catch((caught: unknown) => {
      if (!disposed) setLoadError(caught)
    }).finally(() => {
      if (!disposed) setLoading(false)
    })
    return () => { disposed = true }
  }, [retryCount])
  const retryLoad = useCallback(() => {
    setRetryCount((count) => count + 1)
  }, [])
  if (loading && !view) return <ListState kind="loading" title="利用再開の結果を確認しています" />
  if (!view) return <MusuboBillingLoadState screen="resume-complete" error={loadError} onRetry={retryLoad} />
  return <LineResumptionComplete view={view} onAccounts={() => router.push('/accounts')} />
}
